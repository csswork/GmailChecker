import { getToken, gmailClient } from "./gmail.js";
import { connectMailbox, syncMailbox } from "./sync.js";

const ALARM = "gmail-poll";
const store = chrome.storage.local;
const save = mailbox => store.set({ mailbox });
const read = async () => (await store.get("mailbox")).mailbox;
let tail = Promise.resolve();

function describe(error) {
  if (error.status === 401) return "授权已失效，请重新连接 Gmail。";
  if (error.status === 403) return "Gmail 拒绝访问。请检查 Gmail API、邮件头授权、账号和 API 配额。";
  if (error.status === 429) return "Gmail 暂时限制了请求频率，稍后会自动重试。";
  if (error.name === "TypeError" || error.name === "TimeoutError") return "暂时无法连接 Gmail，联网后会自动补查。";
  return error.message || "检查失败，稍后会自动重试。";
}

// All cursor, connection and alarm changes pass through the same worker queue.
function run(operation) {
  const task = tail.then(async () => {
    try {
      await operation();
      await store.remove("issue");
    } catch (error) {
      const message = describe(error);
      await store.set({ issue: message });
      throw new Error(message);
    }
  });
  tail = task.catch(() => {});
  return task;
}

async function ensureAlarm() {
  if (!await chrome.alarms.get(ALARM)) await chrome.alarms.create(ALARM, { periodInMinutes: 1 });
}

async function notify(id, text) {
  if (await chrome.notifications.getPermissionLevel() !== "granted") {
    throw new Error("Chrome 通知已关闭。请允许通知，待发提醒会在下次检查时重试。");
  }
  if (!Object.hasOwn(await chrome.notifications.getAll(), id)) {
    await chrome.notifications.create(id, {
      type: "basic", iconUrl: "icons/mail-128.png", ...text
    });
  }
}

async function check() {
  const state = await read();
  if (!state) return;
  await ensureAlarm();
  const token = await getToken(false);
  await syncMailbox(state, gmailClient(token), save, notify);
}

async function connect() {
  if (chrome.runtime.getManifest().oauth2.client_id.startsWith("YOUR_CLIENT_ID")) {
    throw new Error("请先按配置说明填写 Google OAuth 客户端 ID。");
  }
  const token = await getToken(true);
  const api = gmailClient(token);
  const profile = await api.profile("me");
  const previous = await read();
  const state = connectMailbox(profile, previous);
  await ensureAlarm();
  await save(state);
  if (previous) await syncMailbox(state, api, save, notify);
}

async function disconnect() {
  await store.remove("mailbox");
  await chrome.alarms.clear(ALARM);
  await chrome.identity.clearAllCachedAuthTokens();
  const ids = Object.keys(await chrome.notifications.getAll()).filter(id => id.startsWith("gmail:"));
  await Promise.all(ids.map(id => chrome.notifications.clear(id)));
}

function wake() {
  void run(check).catch(() => {});
}
chrome.runtime.onStartup.addListener(wake);
chrome.runtime.onInstalled.addListener(wake);
chrome.alarms.onAlarm.addListener(alarm => { if (alarm.name === ALARM) wake(); });
chrome.notifications.onClicked.addListener(async id => {
  const state = await read();
  if (state && id.startsWith("gmail:" + state.email + ":")) {
    const url = new URL("https://mail.google.com/mail/");
    url.searchParams.set("authuser", state.email);
    url.hash = "inbox";
    await chrome.tabs.create({ url: url.href });
    await chrome.notifications.clear(id);
  }
});

const commands = new Map([["connect", connect], ["check", check], ["disconnect", disconnect]]);
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  const operation = commands.get(message?.action);
  if (sender.url !== chrome.runtime.getURL("popup.html") || !operation) return;
  run(operation).then(() => reply({ ok: true }), error => reply({ ok: false, error: error.message }));
  return true;
});
