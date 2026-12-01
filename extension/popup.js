const $ = id => document.getElementById(id);
const configured = !chrome.runtime.getManifest().oauth2.client_id.startsWith("YOUR_CLIENT_ID");
let busy = false;
let primaryAction;

function showNote(id, message) {
  $(id).textContent = message || "";
  $(id).hidden = !message;
}
function localTime(time) {
  return new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "short" }).format(time);
}
async function render() {
  const { mailbox, issue } = await chrome.storage.local.get(["mailbox", "issue"]);
  $("status-text").textContent = mailbox
    ? (issue ? "检查遇到问题" : mailbox.batch ? "正在补查" : "已连接") : "尚未连接";
  $("status").className = mailbox ? (issue ? "attention" : "connected") : "";
  $("account").textContent = mailbox?.email || "Gmail 新邮件提醒";
  $("detail").textContent = mailbox
    ? "约每分钟检查一次 · 上次完成于 " + localTime(mailbox.lastCheck)
    : "连接后，新邮件到达收件箱时，桌面通知会显示发件人。";
  showNote("gap", mailbox?.lastGap && localTime(mailbox.lastGap) + " 已重建同步起点，部分离线来信可能遗漏。");
  showNote("issue", issue);
  primaryAction = mailbox ? "check" : configured ? "connect" : "setup";
  $("primary").textContent = busy ? "处理中…" : { check: "立即检查", connect: "连接 Gmail", setup: "配置 Gmail 连接" }[primaryAction];
  $("disconnect").hidden = !mailbox;
  $("reconnect").hidden = !(mailbox && issue);
  for (const button of document.querySelectorAll("button")) button.disabled = busy;
}
async function act(action) {
  if (busy) return;
  if (action === "setup") {
    await chrome.tabs.create({ url: chrome.runtime.getURL("setup.html") });
    return;
  }
  busy = true;
  await render();
  let failure;
  try {
    const response = await chrome.runtime.sendMessage({ action });
    if (!response?.ok) failure = response?.error || "后台未响应，请重试。";
  } catch (error) { failure = error.message; }
  busy = false;
  await render();
  if (failure) showNote("issue", failure);
}
$("primary").addEventListener("click", () => act(primaryAction));
$("reconnect").addEventListener("click", () => act("connect"));
$("disconnect").addEventListener("click", () => act("disconnect"));
chrome.storage.onChanged.addListener((_changes, area) => { if (area === "local") void render(); });
void render();
