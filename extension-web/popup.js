import { isInboxUrl } from "./tabs.js";
import { previewKey, readApiAccounts } from "./api-accounts.js";

const $ = id => document.getElementById(id);
let busy = false;
let action;
let openUrl;
let revision = 0;
let renderedMessages;
let renderedAccounts;
let selectedEmail;
let canModify = false;
let openedMail;
let mailBusy = false;
let senders = [];
let composingEmail = null;
let renderedSenders;

function showIssue(message) {
  $("issue").textContent = message || "";
  $("issue").hidden = !message;
}

function formatTime(time) {
  const date = new Date(time);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
  }
  return date.toLocaleDateString("zh-CN", {
    year: date.getFullYear() === now.getFullYear() ? undefined : "numeric",
    month: "short", day: "numeric"
  });
}

function renderMessages(watch, preview, issue, inboxUrl, detailsAvailable) {
  $("inbox").hidden = !watch || Boolean(openedMail) || composingEmail !== null;
  const current = preview?.email === watch?.email ? preview : null;
  const signature = JSON.stringify([current, issue, inboxUrl, detailsAvailable]);
  if (signature === renderedMessages) return;
  renderedMessages = signature;

  const hasCount = /^\d+\+?$/.test(current?.count);
  $("unread-count").hidden = !hasCount;
  $("unread-count").textContent = hasCount ? current.count : "";

  const focusedId = $("messages").contains(document.activeElement) ? document.activeElement.dataset.messageId : "";
  const scrollTop = $("messages").scrollTop;
  const items = document.createDocumentFragment();
  for (const entry of current?.entries || []) {
    const item = $("message-template").content.cloneNode(true);
    const link = item.querySelector("a");
    link.href = inboxUrl;
    link.dataset.messageId = entry.id;
    if (detailsAvailable) {
      link.title = "查看邮件正文";
      link.onclick = event => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        void openMail(watch.email, entry.id, inboxUrl);
      };
    }
    const sender = item.querySelector(".sender");
    sender.textContent = entry.sender?.replace(/ <[^<>\s]+>$/, "") || "未知发件人";
    sender.title = entry.sender || "";
    item.querySelector(".subject").textContent = entry.subject || "（无主题）";
    const summary = item.querySelector(".summary");
    summary.textContent = entry.summary || "";
    summary.hidden = !entry.summary;
    const time = item.querySelector("time");
    if (Number.isFinite(entry.time)) {
      time.dateTime = new Date(entry.time).toISOString();
      time.textContent = formatTime(entry.time);
    } else {
      time.hidden = true;
    }
    items.append(item);
  }
  const hasMessages = items.childElementCount > 0;
  $("messages").replaceChildren(items);
  $("messages").hidden = !hasMessages;
  $("messages").scrollTop = scrollTop;
  if (focusedId && hasMessages) {
    [...$("messages").querySelectorAll("a")].find(link => link.dataset.messageId === focusedId)?.focus({ preventScroll: true });
  }
  $("empty").hidden = hasMessages;
  $("empty").textContent = issue ? "未读列表暂不可用"
    : !current ? "正在获取未读邮件…"
    : parseInt(current.count, 10) > 0 ? "暂无可在此预览的邮件" : "没有未读邮件";
}

async function render() {
  const current = ++revision;
  const [local, session, accounts, [tab]] = await Promise.all([
    chrome.storage.local.get(["watch", "issue", "activeApiAccount"]),
    chrome.storage.session.get(["hasUnread", "tabId", "sourceId", "unreadPreview"]),
    readApiAccounts(),
    chrome.tabs.query({ active: true, lastFocusedWindow: true })
  ]);
  const account = accounts.find(item => item.email === local.activeApiAccount) || accounts[0];
  const snapshotKey = account && previewKey(account.email);
  const apiPreview = account && (await chrome.storage.session.get(snapshotKey))[snapshotKey];
  const showingWebsite = !account || (!account.watch && account.email === local.watch?.email);
  const unreadPreview = apiPreview || (showingWebsite ? session.unreadPreview : null);
  if (current !== revision) return;

  selectedEmail = account?.email;
  canModify = Boolean(account?.canModify && !account.needsAuth);
  senders = accounts.filter(item => item.canModify && !item.needsAuth).map(item => item.email);
  if (openedMail && openedMail.email !== selectedEmail) openedMail = null;
  const watch = account ? account.watch || { email: account.email, mode: "api" } : local.watch;
  const issue = account ? account.issue : local.issue;
  const { hasUnread, tabId, sourceId } = session;
  const { needsAuth, pushReady, mailbox } = account || {};
  const apiActivating = Boolean(account && !account.watch);
  const picker = $("accounts");
  picker.hidden = accounts.length < 2;
  if (accounts.length > 1) {
    const signature = JSON.stringify(accounts.map(item => item.email));
    if (signature !== renderedAccounts) {
      picker.replaceChildren(...accounts.map(item => {
        const option = document.createElement("option");
        option.value = item.email;
        option.textContent = item.email;
        return option;
      }));
      renderedAccounts = signature;
    }
    picker.value = selectedEmail;
    picker.disabled = busy || mailBusy;
  }
  $("mail-icon").src = hasUnread ? "icons/mail-128.png" : "icons/idle-128.png";
  const onInbox = isInboxUrl(tab?.url);
  const feed = watch?.mode === "feed";
  openUrl = "https://mail.google.com/mail/" + (watch ? "?authuser=" + encodeURIComponent(watch.email) : "") + "#inbox";
  const api = watch?.mode === "api";
  action = needsAuth || (!watch && !apiActivating) ? "authorize" : "check";
  const pageStatus = sourceId != null && sourceId !== tabId ? "同账号收件箱" : "固定标签页提醒";
  const monitoring = api ? (pushReady ? "已连接 · 推送提醒" : "已连接 · 定时检查") : feed ? "后台提醒已开启" : pageStatus;
  const checked = watch?.lastCheck ? " · 更新于 " + formatTime(watch.lastCheck) : "";
  $("scope").textContent = feed || api ? "主要收件箱" : "收件箱";
  $("status-text").textContent = (issue ? "提醒待恢复" : apiActivating ? "正在连接 Gmail" : monitoring) + checked;
  $("status").className = issue ? "attention" : "connected";
  $("account").hidden = accounts.length > 1;
  $("account").textContent = watch?.email || "";
  $("account").title = watch?.email || "";
  $("setup").hidden = Boolean(watch) || composingEmail !== null;
  $("setup").textContent = "连接 Gmail 后，退出网页版也能查看未读邮件。";
  renderMessages(watch, unreadPreview, issue, openUrl, Boolean(apiPreview && account && !needsAuth));
  $("primary").textContent = busy ? "处理中…" : { authorize: needsAuth ? "重新连接 Gmail" : "连接 Gmail", check: "立即检查", "enable-feed": "开启后台提醒", open: "打开 Gmail" }[action];
  const offerFeed = watch && !feed && !api;
  $("alternate").hidden = api || apiActivating || (!offerFeed && !onInbox);
  $("alternate").textContent = offerFeed ? "切换到无标签页提醒" : "使用固定标签页提醒";
  $("alternate").dataset.action = offerFeed ? "enable-feed" : "connect";
  $("stop").hidden = !watch && !apiActivating;
  $("stop").textContent = api || apiActivating ? "断开 Gmail" : "停止提醒";
  $("connection").hidden = !watch && !apiActivating;
  $("rebind").hidden = api || apiActivating || !(watch && issue);
  $("rebind").textContent = onInbox ? "绑定此页" : "打开收件箱";
  $("rebind").dataset.action = onInbox ? (feed ? "enable-feed" : "connect") : "open";
  $("authorize").hidden = !watch || (!api && action === "authorize");
  $("authorize").textContent = api ? "添加 Gmail 账号" : "连接 Gmail（退出网页后继续提醒）";
  $("upgrade").hidden = !account || account.canModify || apiActivating;
  $("web-feed").hidden = Boolean(watch || apiActivating);
  $("web-feed").dataset.action = onInbox ? "enable-feed" : "open";
  $("web-feed").textContent = onInbox ? "开启网页登录提醒" : "打开 Gmail 使用网页登录提醒";
  $("arrival-scope").hidden = !api;
  $("arrival-scope").textContent = mailbox ? "仅提醒主要收件箱未读新信" : "提醒全部收件箱新信（含已读）";
  $("controls").hidden = $("authorize").hidden && $("upgrade").hidden && $("alternate").hidden && $("rebind").hidden && $("web-feed").hidden && $("arrival-scope").hidden;
  showIssue(composingEmail === null ? issue : "");
  for (const button of document.querySelectorAll("button")) button.disabled = busy || mailBusy;
  renderMailControls();
  renderCompose();
}
async function act(command, email) {
  if (busy || mailBusy) return;
  busy = true;
  let error;
  try {
    await render();
    if (command === "open") await chrome.tabs.create({ url: openUrl });
    else {
      const reply = await chrome.runtime.sendMessage({ action: command, email });
      if (!reply?.ok) error = reply?.error || "后台未响应，请重试。";
    }
  } catch (e) { error = e.message; }
  busy = false;
  await render();
  if (error) showIssue(error);
}
function plainHtml(html) {
  // Template contents are inert. Render only their text, including no remote images or styles.
  const template = document.createElement("template");
  template.innerHTML = html;
  const content = template.content;
  for (const node of content.querySelectorAll("script,style,template,iframe,object,noscript,svg,[hidden]")) node.remove();
  for (const line of content.querySelectorAll("br,p,div,li,blockquote,tr,h1,h2,h3,h4,hr")) line.after("\n");
  return content.textContent.trim();
}

function renderMailControls() {
  $("mail-detail").hidden = !openedMail || composingEmail !== null;
  if (!openedMail) return;
  const detail = openedMail.detail;
  $("mail-read").hidden = !canModify || !detail?.unread;
  $("mail-star").hidden = !canModify || !detail;
  $("mail-star").textContent = detail?.starred ? "取消星标" : "加星标";
  $("mail-star").setAttribute("aria-pressed", String(Boolean(detail?.starred)));
  $("reply-form").hidden = !canModify || !detail?.replyTo;
  $("reply-recipient").textContent = detail?.replyTo ? openedMail.email + " → " + detail.replyTo : "";
}

function mailStatus(message) {
  $("mail-status").textContent = message;
  $("mail-status").hidden = !message;
}

async function mailRequest(action, mail, fields) {
  const sending = action === "send-mail" || action === "send-reply";
  const unavailable = sending ? "未能确认发送结果。请先检查 Gmail 的「已发送邮件」，再决定是否重试。"
    : "后台未响应，请稍后重试。";
  const result = await chrome.runtime.sendMessage({ action, email: mail.email, id: mail.id, ...fields }).catch(() => null);
  if (!result?.ok) throw Error(result?.error || unavailable);
  return result.data;
}

function renderCompose() {
  const composing = composingEmail !== null;
  $("compose").hidden = !composing;
  $("compose-open").hidden = composing || !senders.length;
  $("primary").hidden = composing;
  $("popup-footer").hidden = composing;
  if (!composing) return;

  const hasSender = senders.includes(composingEmail);
  const choices = hasSender ? senders : [composingEmail, ...senders];
  const signature = JSON.stringify([choices, hasSender ? "" : composingEmail]);
  const from = $("compose-from");
  if (signature !== renderedSenders) {
    from.replaceChildren(...choices.map(email => {
      const option = document.createElement("option");
      option.value = email;
      option.disabled = !senders.includes(email);
      option.textContent = email ? email + (option.disabled ? "（需要授权）" : "") : "选择发件账号";
      return option;
    }));
    renderedSenders = signature;
  }
  from.value = composingEmail;
  $("compose-fields").disabled = busy || mailBusy;
  $("compose-send").disabled = busy || mailBusy || !hasSender;
}

function composeStatus(message) {
  $("compose-status").textContent = message;
  $("compose-status").hidden = !message;
}

async function sendNewMail(event) {
  event.preventDefault();
  if (busy || mailBusy || !senders.includes(composingEmail)) return;
  const email = composingEmail;
  const to = $("compose-to").value;
  const subject = $("compose-subject").value;
  const text = $("compose-text").value;
  mailBusy = true;
  composeStatus("正在发送…");
  renderCompose();
  $("compose-back").disabled = true;
  try {
    await mailRequest("send-mail", { email }, { to, subject, text });
    $("compose-form").reset();
    composeStatus("邮件已发送。");
  } catch (error) {
    composeStatus(error.message);
  } finally {
    mailBusy = false;
    await render();
  }
}

async function openMail(email, id, inboxUrl) {
  if (busy || mailBusy) return;
  const mail = { email, id };
  openedMail = mail;
  $("mail-subject").textContent = "正在读取邮件…";
  $("mail-from").textContent = "";
  $("mail-body").textContent = "";
  $("mail-open").href = inboxUrl;
  $("reply-text").value = "";
  mailStatus("");
  await render();
  try {
    mail.detail = await mailRequest("message-detail", mail);
    if (openedMail !== mail) return;
    const { subject, from, body, html } = mail.detail;
    $("mail-subject").textContent = subject || "（无主题）";
    $("mail-from").textContent = from;
    $("mail-body").textContent = (html ? plainHtml(body) : body) || "暂无可显示的正文。";
    renderMailControls();
    $("mail-back").focus();
  } catch (error) {
    if (openedMail !== mail) return;
    $("mail-subject").textContent = "暂时无法读取邮件";
    mailStatus(error.message);
  }
}

async function changeMail(action, fields) {
  const mail = openedMail;
  if (!mail?.detail || !canModify || busy || mailBusy) return;
  mailBusy = true;
  mailStatus("处理中…");
  await render();
  try {
    const data = await mailRequest(action, mail, fields);
    if (openedMail !== mail) return;
    if (action === "send-reply") {
      $("reply-text").value = "";
      mailStatus("回复已发送。");
    } else {
      Object.assign(mail.detail, data);
      mailStatus(action === "mark-read" ? "已标记为已读。" : data.starred ? "已加星标。" : "已取消星标。");
    }
  } catch (error) {
    if (openedMail === mail) mailStatus(error.message);
  } finally {
    mailBusy = false;
    await render();
  }
}

$("mail-back").onclick = () => {
  const id = openedMail?.id;
  openedMail = null;
  void render().then(() => [...$("messages").querySelectorAll("a")]
    .find(link => link.dataset.messageId === id)?.focus());
};
$("mail-read").onclick = () => changeMail("mark-read");
$("mail-star").onclick = () => changeMail("set-star", { starred: !openedMail.detail.starred });
$("reply-form").onsubmit = event => {
  event.preventDefault();
  const recipient = openedMail?.detail?.replyTo;
  const text = $("reply-text").value;
  if (recipient && text.trim()) void changeMail("send-reply", { recipient, text });
};
$("compose-open").onclick = async () => {
  if (busy || mailBusy || !senders.length) return;
  composingEmail = senders.includes(selectedEmail) ? selectedEmail : "";
  $("compose-form").reset();
  composeStatus("");
  await render();
  $(composingEmail ? "compose-to" : "compose-from").focus();
};
$("compose-back").onclick = async () => {
  if (mailBusy) return;
  composingEmail = null;
  await render();
  const target = $("compose-open").hidden ? $("primary") : $("compose-open");
  target.focus();
};
$("compose-from").onchange = event => {
  composingEmail = event.target.value;
  renderCompose();
};
$("compose-form").onsubmit = sendNewMail;
$("upgrade").onclick = () => act("authorize-modify", selectedEmail);
$("web-feed").onclick = () => act($("web-feed").dataset.action);
$("arrival-scope").onclick = () => act("toggle-inbox-arrivals", selectedEmail);
$("authorize").onclick = () => act("authorize");
$("primary").onclick = () => act(action, selectedEmail);
$("alternate").onclick = () => act($("alternate").dataset.action);
$("rebind").onclick = () => act($("rebind").dataset.action);
$("stop").onclick = () => act("stop", selectedEmail);
$("accounts").onchange = event => chrome.storage.local.set({ activeApiAccount: event.target.value });
chrome.storage.onChanged.addListener((changes, area) => {
  const keys = Object.keys(changes);
  if (area === "local" && (changes.watch || changes.issue || changes.apiAccounts || changes.activeApiAccount ||
      keys.some(key => key.startsWith("apiAccount:"))) ||
      area === "session" && (changes.hasUnread || changes.tabId || changes.sourceId || changes.unreadPreview ||
      keys.some(key => key.startsWith("apiPreview:")))) void render();
});
void render();
