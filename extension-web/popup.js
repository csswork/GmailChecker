import { isInboxUrl } from "./tabs.js";

const $ = id => document.getElementById(id);
let busy = false;
let action;
let openUrl;
let revision = 0;
let renderedMessages;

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

function renderMessages(watch, preview, issue, inboxUrl) {
  $("inbox").hidden = !watch;
  const current = preview?.email === watch?.email ? preview : null;
  const signature = JSON.stringify([current, issue]);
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
  const [{ watch, issue }, { hasUnread, tabId, sourceId, unreadPreview }, [tab]] = await Promise.all([
    chrome.storage.local.get(["watch", "issue"]),
    chrome.storage.session.get(["hasUnread", "tabId", "sourceId", "unreadPreview"]),
    chrome.tabs.query({ active: true, lastFocusedWindow: true })
  ]);
  if (current !== revision) return;
  $("mail-icon").src = hasUnread ? "icons/mail-128.png" : "icons/idle-128.png";
  const onInbox = isInboxUrl(tab?.url);
  const feed = watch?.mode === "feed";
  openUrl = "https://mail.google.com/mail/" + (watch ? "?authuser=" + encodeURIComponent(watch.email) : "") + "#inbox";
  action = watch ? "check" : onInbox ? "enable-feed" : "open";
  const pageStatus = sourceId != null && sourceId !== tabId ? "同账号收件箱" : "固定标签页提醒";
  const monitoring = feed ? "后台提醒已开启" : pageStatus;
  const checked = watch?.lastCheck ? " · 更新于 " + formatTime(watch.lastCheck) : "";
  $("scope").textContent = feed ? "主要收件箱" : "收件箱";
  $("connection").hidden = !watch;
  $("status-text").textContent = (issue ? "提醒待恢复" : monitoring) + checked;
  $("status").className = issue ? "attention" : "connected";
  $("account").textContent = watch?.email || "";
  $("account").title = watch?.email || "";
  $("setup").hidden = Boolean(watch);
  $("setup").textContent = onInbox
    ? "开启后台提醒后，可在这里查看主要收件箱的未读邮件。"
    : "打开已登录的 Gmail 收件箱，再回来开启提醒。";
  renderMessages(watch, unreadPreview, issue, openUrl);
  $("primary").textContent = busy ? "处理中…" : { check: "立即检查", "enable-feed": "开启后台提醒", open: "打开 Gmail" }[action];
  const offerFeed = watch && !feed;
  $("alternate").hidden = !offerFeed && !onInbox;
  $("alternate").textContent = offerFeed ? "切换到无标签页提醒" : "使用固定标签页提醒";
  $("alternate").dataset.action = offerFeed ? "enable-feed" : "connect";
  $("stop").hidden = !watch;
  $("rebind").hidden = !(watch && issue);
  $("rebind").textContent = onInbox ? "绑定此页" : "打开收件箱";
  $("rebind").dataset.action = onInbox ? (feed ? "enable-feed" : "connect") : "open";
  $("controls").hidden = $("alternate").hidden && $("rebind").hidden;
  showIssue(issue);
  for (const button of document.querySelectorAll("button")) button.disabled = busy;
}
async function act(command) {
  if (busy) return;
  busy = true;
  let error;
  try {
    await render();
    if (command === "open") await chrome.tabs.create({ url: openUrl });
    else {
      const reply = await chrome.runtime.sendMessage({ action: command });
      if (!reply?.ok) error = reply?.error || "后台未响应，请重试。";
    }
  } catch (e) { error = e.message; }
  busy = false;
  await render();
  if (error) showIssue(error);
}
$("primary").onclick = () => act(action);
$("alternate").onclick = () => act($("alternate").dataset.action);
$("rebind").onclick = () => act($("rebind").dataset.action);
$("stop").onclick = () => act("stop");
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && (changes.watch || changes.issue) ||
      area === "session" && (changes.hasUnread || changes.tabId || changes.sourceId || changes.unreadPreview)) void render();
});
void render();
