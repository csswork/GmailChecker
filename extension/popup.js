import { isInboxUrl } from "./tabs.js";
import { previewKey, readApiAccounts } from "./api-accounts.js";
import { CATEGORIES, normalizeCategories, scopeName } from "./categories.js";
import { $, formatTime, fullTime, inboxUrl, mailRequest, plainHtml, senderLabel, setAvatar } from "./ui-common.js";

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
let settingsOpen = false;
let knownAccounts;
let windowId;
let pendingCategories = null;

void chrome.windows?.getCurrent?.().then(win => { windowId = win.id; }, () => {});

function showIssue(message) {
  $("issue").textContent = message || "";
  $("issue-box").hidden = !message;
}

function renderMessages(watch, preview, issue, inboxLink, detailsAvailable) {
  const current = preview?.email === watch?.email ? preview : null;
  const signature = JSON.stringify([current, issue, inboxLink, detailsAvailable]);
  if (signature === renderedMessages) return;
  renderedMessages = signature;

  const hasCount = /^\d+\+?$/.test(current?.count);
  $("unread-count").textContent = hasCount ? current.count : "–";
  $("overview").className = "overview" + (hasCount && current.count !== "0" ? " has-unread" : "");

  const focusedId = $("messages").contains(document.activeElement) ? document.activeElement.dataset.messageId : "";
  const scrollTop = $("messages").scrollTop;
  const items = document.createDocumentFragment();
  for (const entry of current?.entries || []) {
    const item = $("message-template").content.cloneNode(true);
    const link = item.querySelector("a");
    link.href = inboxLink;
    link.dataset.messageId = entry.id;
    if (detailsAvailable) {
      link.title = "查看邮件正文";
      link.onclick = event => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        void openMail(watch.email, entry.id, inboxLink, entry);
      };
    }
    setAvatar(item.querySelector(".avatar"), entry.sender);
    const sender = item.querySelector(".sender");
    sender.textContent = senderLabel(entry.sender);
    sender.title = entry.sender || "";
    item.querySelector(".subject").textContent = entry.subject || "（无主题）";
    const summary = item.querySelector(".summary-text");
    summary.textContent = entry.summary || "";
    summary.hidden = !entry.summary;
    const time = item.querySelector("time");
    if (Number.isFinite(entry.time)) {
      time.dateTime = new Date(entry.time).toISOString();
      time.textContent = formatTime(entry.time);
      time.title = fullTime(entry.time);
    } else {
      time.hidden = true;
    }
    items.append(item);
  }
  const hasMessages = items.childElementCount > 0;
  $("messages").replaceChildren(items);
  $("messages").hidden = !hasMessages;
  $("list-label").hidden = !hasMessages;
  $("messages").scrollTop = scrollTop;
  if (focusedId && hasMessages) {
    [...$("messages").querySelectorAll("a")].find(link => link.dataset.messageId === focusedId)?.focus({ preventScroll: true });
  }
  $("empty").hidden = hasMessages;
  const unreadLeft = parseInt(current?.count, 10) > 0;
  $("empty-title").textContent = issue ? "未读列表暂不可用"
    : !current ? "正在获取未读邮件…"
    : unreadLeft ? "暂无可在此预览的邮件" : "全部读完了";
  $("empty-text").textContent = issue ? "恢复提醒后会自动刷新。"
    : !current ? "" : unreadLeft ? "在 Gmail 中可以查看全部未读邮件。" : "收件箱里没有未读邮件，享受片刻清净。";
}

function show(id, visible) {
  $(id).hidden = !visible;
  return visible;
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

  // A newly added account becomes the active one; return to its inbox.
  if (knownAccounts !== undefined && accounts.length > knownAccounts) settingsOpen = false;
  knownAccounts = accounts.length;

  selectedEmail = account?.email;
  canModify = Boolean(account?.canModify && !account.needsAuth);
  senders = accounts.filter(item => item.canModify && !item.needsAuth).map(item => item.email);
  if (openedMail && openedMail.email !== selectedEmail) openedMail = null;
  const watch = account ? account.watch || { email: account.email, mode: "api" } : local.watch;
  const issue = account ? account.issue : local.issue;
  const { hasUnread, tabId, sourceId } = session;
  const { needsAuth, pushReady, mailbox } = account || {};
  const apiActivating = Boolean(account && !account.watch);
  const connected = Boolean(watch) || apiActivating;
  const composing = composingEmail !== null;
  if (!connected) settingsOpen = false;
  if (settingsOpen || composing) openedMail = null;

  const picker = $("accounts");
  show("accounts-wrap", accounts.length > 1);
  if (accounts.length > 1) {
    const signature = JSON.stringify(accounts.map(item => item.email));
    if (signature !== renderedAccounts) {
      picker.replaceChildren(...accounts.map(item => {
        const option = document.createElement("option");
        option.value = item.email;
        option.textContent = item.email + (item.needsAuth ? "（需重新连接）" : "");
        return option;
      }));
      renderedAccounts = signature;
    }
    picker.value = selectedEmail;
    picker.disabled = busy || mailBusy;
  }
  show("account", accounts.length < 2 && Boolean(watch?.email));
  $("account").textContent = watch?.email || "";
  $("account").title = watch?.email || "";
  $("mail-icon").src = hasUnread ? "icons/mail-128.png" : "icons/idle-128.png";

  const onInbox = isInboxUrl(tab?.url);
  const feed = watch?.mode === "feed";
  const api = watch?.mode === "api";
  openUrl = inboxUrl(watch?.email);
  action = needsAuth || (!watch && !apiActivating) ? "authorize" : "check";

  // Views: setup/reauthorize, inbox, reading, composing, settings.
  const onSetup = !composing && !settingsOpen && action === "authorize";
  show("setup", onSetup);
  show("inbox", connected && !needsAuth && !openedMail && !composing && !settingsOpen);
  show("settings", settingsOpen && !composing);
  $("setup-title").textContent = needsAuth ? "需要重新连接" : "连接你的 Gmail";
  $("setup-text").textContent = needsAuth
    ? (watch?.email || "此账号") + " 的授权已失效。重新连接后会继续检查新邮件。"
    : "连接后，即使关闭 Gmail 网页，也能及时收到新邮件提醒。";
  show("setup-points", !needsAuth);
  $("primary").textContent = busy ? "处理中…" : needsAuth ? "重新连接 Gmail" : "连接 Gmail";
  show("primary", action === "authorize");
  show("web-feed", !connected);
  $("web-feed").dataset.action = onInbox ? "enable-feed" : "open";
  $("web-feed").textContent = onInbox ? "开启网页登录提醒" : "打开 Gmail 使用网页登录提醒";

  // Header actions.
  show("refresh", action === "check" && !composing);
  $("refresh").className = "icon-btn" + (busy ? " busy" : "");
  show("open-panel", !composing);
  show("settings-open", connected && !composing && !settingsOpen);

  // Inbox overview.
  const pageStatus = sourceId != null && sourceId !== tabId ? "同账号收件箱" : "固定标签页提醒";
  const monitoring = api ? (pushReady ? "推送提醒" : "定时检查") : feed ? "后台提醒" : pageStatus;
  const checked = watch?.lastCheck ? " · " + formatTime(watch.lastCheck) + "更新" : "";
  const scope = api || apiActivating ? scopeName(account?.categories) : feed ? "主要收件箱" : "收件箱";
  $("scope").textContent = scope;
  $("status-text").textContent = (issue ? "提醒待恢复" : apiActivating ? "正在连接 Gmail" : monitoring) + checked;
  $("status").className = "status" + (issue ? " attention" : "");
  $("status").title = $("status-text").textContent;
  renderMessages(watch, unreadPreview, issue, openUrl, Boolean(apiPreview && account && !needsAuth));
  show("tip", Boolean(watch) && !api && !apiActivating);

  // Issue banner and recovery action.
  show("rebind", !api && !apiActivating && Boolean(watch && issue));
  $("rebind").textContent = onInbox ? "绑定此页" : "打开收件箱";
  $("rebind").dataset.action = onInbox ? (feed ? "enable-feed" : "connect") : "open";
  show("issue-actions", !$("rebind").hidden);

  // Settings.
  setAvatar($("settings-avatar"), watch?.email || "");
  $("settings-email").textContent = watch?.email || "";
  $("settings-mode").textContent = api || apiActivating
    ? "Gmail 独立连接 · " + (pushReady ? "推送提醒" : "定时检查") + (account?.canModify ? " · 可回复和操作邮件" : " · 只读")
    : feed ? "网页登录提醒 · 无需保持标签页" : "固定标签页提醒";
  show("arrival-scope", api);
  $("arrival-scope").textContent = mailbox ? "仅提醒" + scope + "未读新信" : "提醒全部收件箱新信（含已读）";
  $("arrival-desc").textContent = mailbox ? "当前：所有进入收件箱的新信都会提醒，包括已读邮件。" : "当前：只提醒" + scope + "中的未读新信。";
  show("category-group", Boolean(account));
  if (account) renderCategories(account);
  const offerFeed = watch && !feed && !api;
  show("alternate", !api && !apiActivating && Boolean(offerFeed || onInbox));
  $("alternate").textContent = offerFeed ? "切换到无标签页提醒" : "使用固定标签页提醒";
  $("alternate").dataset.action = offerFeed ? "enable-feed" : "connect";
  $("alternate-desc").textContent = offerFeed ? "当前依赖固定的 Gmail 标签页，可改为后台读取，无需保持标签页。"
    : "当前在后台读取网页登录状态。也可以改为固定当前 Gmail 标签页。";
  show("upgrade", Boolean(account) && !account.canModify && !apiActivating);
  show("authorize", api);
  show("stop", connected);
  $("stop").textContent = api || apiActivating ? "断开 Gmail" : "停止提醒";
  $("stop-title").textContent = api || apiActivating ? "断开此账号" : "停止提醒";
  $("stop-desc").textContent = api || apiActivating
    ? "撤销 " + (watch?.email || "此账号") + " 的授权，其他账号不受影响。"
    : "停止检查新邮件并清除提醒状态。";
  for (const [row, button] of [["arrival-row", "arrival-scope"], ["alternate-row", "alternate"],
    ["upgrade-row", "upgrade"], ["authorize-row", "authorize"], ["stop-row", "stop"]]) show(row, !$(button).hidden);
  show("notify-group", !$("arrival-row").hidden || !$("alternate-row").hidden);

  showIssue(composing || (needsAuth && onSetup) ? "" : issue);
  for (const button of document.querySelectorAll("button")) button.disabled = busy || mailBusy;
  renderMailControls();
  renderCompose();
}

function renderCategories(account) {
  const box = $("categories");
  if (!box.childElementCount) {
    box.replaceChildren(...CATEGORIES.map(category => {
      const chip = document.createElement("label");
      chip.className = "chip";
      const input = document.createElement("input");
      input.type = "checkbox";
      input.value = category.id;
      input.setAttribute("aria-label", category.name);
      const text = document.createElement("span");
      text.textContent = category.name;
      chip.append(input, text);
      return chip;
    }));
  }
  // While a change is being saved, show the selection the user just made.
  const chosen = pendingCategories || normalizeCategories(account.categories);
  for (const input of box.querySelectorAll("input")) {
    input.checked = chosen.includes(input.value);
    input.disabled = busy || mailBusy;
  }
}

async function act(command, email, fields) {
  if (busy || mailBusy) return;
  busy = true;
  let error;
  try {
    await render();
    if (command === "open") await chrome.tabs.create({ url: openUrl });
    else {
      const reply = await chrome.runtime.sendMessage({ action: command, email, ...fields });
      if (!reply?.ok) error = reply?.error || "后台未响应，请重试。";
    }
  } catch (e) { error = e.message; }
  busy = false;
  await render();
  if (error) showIssue(error);
}

function renderMailControls() {
  $("mail-detail").hidden = !openedMail || composingEmail !== null || settingsOpen;
  if (!openedMail) return;
  const detail = openedMail.detail;
  $("mail-read").hidden = !canModify || !detail?.unread;
  $("mail-star").hidden = !canModify || !detail;
  const starLabel = detail?.starred ? "取消星标" : "加星标";
  $("mail-star").setAttribute("aria-label", starLabel);
  $("mail-star").title = starLabel;
  $("mail-star").setAttribute("aria-pressed", String(Boolean(detail?.starred)));
  $("mail-star-icon").setAttribute("href", "ui-icons.svg#" + (detail?.starred ? "star-fill" : "star"));
  $("reply-form").hidden = !canModify || !detail?.replyTo;
  $("reply-recipient").textContent = detail?.replyTo ? openedMail.email + " → " + detail.replyTo : "";
}

function mailStatus(message) {
  $("mail-status").textContent = message;
  $("mail-status").hidden = !message;
}

function renderCompose() {
  const composing = composingEmail !== null;
  $("compose").hidden = !composing;
  $("compose-open").hidden = composing || !senders.length;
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

function showSender(from) {
  const label = senderLabel(from);
  $("mail-from-name").textContent = from ? label : "";
  const address = from?.match(/<([^<>\s]+)>$/)?.[1] || (from !== label ? from : "");
  $("mail-from").textContent = address || "";
  if (from) setAvatar($("mail-avatar"), from);
  $("mail-sender").hidden = !from;
}

async function openMail(email, id, inboxLink, entry) {
  if (busy || mailBusy) return;
  const mail = { email, id };
  openedMail = mail;
  $("mail-subject").textContent = entry?.subject || "正在读取邮件…";
  showSender(entry?.sender || "");
  $("mail-body").textContent = "正在读取正文…";
  $("mail-open").href = inboxLink;
  $("reply-text").value = "";
  mailStatus("");
  await render();
  $("mail-back").focus();
  try {
    mail.detail = await mailRequest("message-detail", mail);
    if (openedMail !== mail) return;
    const { subject, from, body, html } = mail.detail;
    $("mail-subject").textContent = subject || "（无主题）";
    showSender(from);
    $("mail-body").textContent = (html ? plainHtml(body) : body) || "暂无可显示的正文。";
    renderMailControls();
    // Reading the message here counts as reading it, as in Gmail.
    if (mail.detail.unread && canModify) void markOpenedRead(mail);
  } catch (error) {
    if (openedMail !== mail) return;
    $("mail-subject").textContent = "暂时无法读取邮件";
    $("mail-body").textContent = "";
    mailStatus(error.message);
  }
}

async function markOpenedRead(mail) {
  try {
    Object.assign(mail.detail, await mailRequest("mark-read", mail));
    if (openedMail === mail) renderMailControls();
  } catch (error) {
    if (openedMail === mail) mailStatus("未能自动标为已读：" + error.message);
  }
}

async function changeMail(command, fields) {
  const mail = openedMail;
  if (!mail?.detail || !canModify || busy || mailBusy) return;
  mailBusy = true;
  mailStatus("处理中…");
  await render();
  try {
    const data = await mailRequest(command, mail, fields);
    if (openedMail !== mail) return;
    if (command === "send-reply") {
      $("reply-text").value = "";
      mailStatus("回复已发送。");
    } else {
      Object.assign(mail.detail, data);
      mailStatus(command === "mark-read" ? "已标记为已读。" : data.starred ? "已加星标。" : "已取消星标。");
    }
  } catch (error) {
    if (openedMail === mail) mailStatus(error.message);
  } finally {
    mailBusy = false;
    await render();
  }
}

function closeMail() {
  const id = openedMail?.id;
  openedMail = null;
  void render().then(() => [...$("messages").querySelectorAll("a")]
    .find(link => link.dataset.messageId === id)?.focus());
}

async function closeCompose() {
  if (mailBusy) return;
  composingEmail = null;
  await render();
  const target = $("compose-open").hidden ? $("refresh") : $("compose-open");
  target.focus();
}

async function setSettings(open) {
  settingsOpen = open;
  await render();
  $(open ? "settings-back" : "settings-open").focus();
}

$("mail-back").onclick = closeMail;
$("mail-read").onclick = () => changeMail("mark-read");
$("mail-star").onclick = () => changeMail("set-star", { starred: !openedMail.detail.starred });
$("reply-form").onsubmit = event => {
  event.preventDefault();
  const recipient = openedMail?.detail?.replyTo;
  const text = $("reply-text").value;
  if (recipient && text.trim()) void changeMail("send-reply", { recipient, text });
};
$("reply-text").onkeydown = event => {
  if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) $("reply-form").requestSubmit();
};
$("compose-open").onclick = async () => {
  if (busy || mailBusy || !senders.length) return;
  composingEmail = senders.includes(selectedEmail) ? selectedEmail : "";
  $("compose-form").reset();
  composeStatus("");
  await render();
  $(composingEmail ? "compose-to" : "compose-from").focus();
};
$("compose-back").onclick = closeCompose;
$("compose-from").onchange = event => {
  composingEmail = event.target.value;
  renderCompose();
};
$("compose-text").onkeydown = event => {
  if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) $("compose-form").requestSubmit();
};
$("compose-form").onsubmit = sendNewMail;
$("settings-open").onclick = () => setSettings(true);
$("settings-back").onclick = () => setSettings(false);
$("open-panel").onclick = () => {
  // Open synchronously so Chrome still treats this as a user gesture.
  const opening = windowId === undefined ? Promise.reject(Error("找不到当前窗口，请重试。"))
    : chrome.sidePanel.open({ windowId });
  opening.then(() => window.close(), error => showIssue(error.message || "无法打开侧边栏。"));
};
$("upgrade").onclick = () => act("authorize-modify", selectedEmail);
$("upgrade-api").onclick = () => act("authorize");
$("web-feed").onclick = () => act($("web-feed").dataset.action);
$("arrival-scope").onclick = () => act("toggle-inbox-arrivals", selectedEmail);
$("authorize").onclick = () => act("authorize");
$("primary").onclick = () => act(action, selectedEmail);
$("refresh").onclick = () => act("check", selectedEmail);
$("alternate").onclick = () => act($("alternate").dataset.action);
$("rebind").onclick = () => act($("rebind").dataset.action);
$("stop").onclick = () => act("stop", selectedEmail);
$("categories").onchange = event => {
  const categories = [...$("categories").querySelectorAll("input:checked")].map(input => input.value);
  if (!categories.length) {
    event.target.checked = true;
    showIssue("请至少选择一个收件箱分类。");
    return;
  }
  pendingCategories = categories;
  void act("set-categories", selectedEmail, { categories }).finally(() => {
    pendingCategories = null;
    return render();
  });
};
$("accounts").onchange = event => chrome.storage.local.set({ activeApiAccount: event.target.value });
document.addEventListener?.("keydown", event => {
  if (event.key !== "Escape" || event.defaultPrevented) return;
  if (openedMail) { event.preventDefault(); closeMail(); }
  else if (composingEmail !== null) { event.preventDefault(); void closeCompose(); }
  else if (settingsOpen) { event.preventDefault(); void setSettings(false); }
});
chrome.storage.onChanged.addListener((changes, area) => {
  const keys = Object.keys(changes);
  if (area === "local" && (changes.watch || changes.issue || changes.apiAccounts || changes.activeApiAccount ||
      keys.some(key => key.startsWith("apiAccount:"))) ||
      area === "session" && (changes.hasUnread || changes.tabId || changes.sourceId || changes.unreadPreview ||
      keys.some(key => key.startsWith("apiPreview:")))) void render();
});
void render();
