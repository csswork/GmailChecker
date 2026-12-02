import { readInbox } from "./inbox.js";
import { scanList } from "./changes.js";
import { showUnread, unreadLabel } from "./badge.js";
import { isInboxUrl, readWatchedInbox } from "./tabs.js";
import { readFeed, scanFeed } from "./feed.js";
import { playNotificationSound } from "./notification-sound.js";
import { pageReads, unreadDisplay } from "./unread-display.js";

import { connectMailbox, syncMailbox } from "./sync.js";
import { serviceOrigin } from "./service-origin.js";
import { beginConnection, exchangeConnection, finishDisconnect, getAccess, configurePush } from "./api-connection.js";
import { gmailApi, scanApi } from "./api-inbox.js";

const local = chrome.storage.local;
const session = chrome.storage.session;
const ALARM = "check-pinned-inbox";
const gmail = "https://mail.google.com/mail/";
const popup = chrome.runtime.getURL("popup.html");
const pageWakeups = new Map();
let tail = Promise.resolve();
let displayTail = Promise.resolve();

function run(task, recordError = true) {
  const result = tail.then(task);
  tail = result.catch(async error => { if (recordError) await local.set({ issue: error.message }); });
  return result;
}

function runDisplay(task) {
  const result = displayTail.then(task);
  displayTail = result.catch(() => {});
  return result;
}
async function timer(minutes = 1) {
  const alarm = await chrome.alarms.get(ALARM);
  if (!alarm || (alarm.periodInMinutes && alarm.periodInMinutes !== minutes)) {
    await chrome.alarms.create(ALARM, { periodInMinutes: minutes });
  }
}
async function inspect(tab, email = null) {
  if (tab.discarded || tab.frozen) throw Error("固定标签页已休眠，点击该标签页即可恢复。");
  if (!tab.url?.startsWith(gmail)) throw Error("请在目标 Gmail 账号的收件箱标签页中打开扩展。");
  const [frame] = await chrome.scripting.executeScript({
    target: { tabId: tab.id }, func: readInbox, args: [email]
  });
  return frame?.result || { issue: "收件箱尚未加载完成。" };
}

async function target(watch) {
  const { tabId } = await session.get("tabId");
  if (tabId != null) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (tab) return tab;
    await session.remove("tabId");
  }
  // Chrome may assign a new tab ID when it restores pinned tabs on startup.
  const pinned = await chrome.tabs.query({ pinned: true, url: gmail + "*" });
  const candidates = pinned.filter(tab => new URL(tab.url).pathname === watch.path);
  if (candidates.length === 1) return candidates[0]; // inspect() verifies the actual account.
  throw Error("找不到固定收件箱。请在目标 Gmail 收件箱中点击「绑定此页」。");
}

async function deliver(pending) {
  if (await chrome.notifications.getPermissionLevel() !== "granted") {
    throw Error("请允许 Chrome 通知。待发提醒会在下一次检查时重试。");
  }
  const isNew = !Object.hasOwn(await chrome.notifications.getAll(), pending.id);
  if (isNew) {
    await chrome.notifications.create(pending.id, {
      type: "basic", iconUrl: "icons/mail-128.png", title: pending.title, message: pending.message, silent: true
    });
  }
  await local.remove("pending");
  if (isNew) await playNotificationSound().catch(() => {});
}

async function saveCheck({ next, arrivals }) {
  const update = { watch: next, issue: "" };
  if (arrivals.length) {
    const senders = [...new Set(arrivals)];
    update.pending = {
      id: "inbox-" + crypto.randomUUID(),
      title: arrivals.length === 1 ? "Gmail 收件箱有新来信" : arrivals.length + " 项收件箱更新",
      message: senders.slice(0, 3).join("、") + (senders.length > 3 ? " 等" : "")
    };
  }
  // Save the notification and its deduplication state in the same write.
  await local.set(update);
  if (update.pending) await deliver(update.pending);
}

function preview(email, entries = [], count) {
  return { email, entries: entries.slice(0, 20), count: count || String(entries.length) };
}

function pagePreview(snapshot) {
  return preview(snapshot.email, snapshot.preview, unreadLabel(snapshot.counter));
}

async function publishFeedDisplay(email, feed, reads, requestedAt) {
  const display = unreadDisplay(feed, reads, Date.now(), requestedAt);
  const state = { liveReads: { email, reads: display.reads } };
  if (display.snapshot) {
    const { entries, count } = display.snapshot;
    state.unreadPreview = preview(email, entries, count);
    await showUnread({ sidebar: count }, "主要收件箱");
  }
  if (requestedAt !== undefined) state.unreadFeed = { email, ...feed };
  await session.set(state);
}

function applyPageReads(message) {
  if (!message.readIds?.length && !message.unreadIds?.length) return;
  void runDisplay(async () => {
    const { watch } = await local.get("watch");
    if (watch?.mode !== "feed" || watch.email !== message.email) return;
    const { liveReads, unreadFeed } = await session.get(["liveReads", "unreadFeed"]);
    const reads = pageReads(liveReads?.email === watch.email ? liveReads.reads : {}, message, Date.now());
    await publishFeedDisplay(watch.email, unreadFeed?.email === watch.email ? unreadFeed : undefined, reads);
  }).catch(() => {});
}

async function checkFeed(watch, pending, fromPage = false) {
  const started = Date.now();
  let snapshot;
  try {
    snapshot = await readFeed(watch);
  } catch (error) {
    if (watch.mode === "feed") {
      await runDisplay(() => Promise.all([showUnread(), session.remove(["unreadPreview", "unreadFeed"])]));
    }
    throw error;
  }
  await timer();
  await runDisplay(async () => {
    const { liveReads } = await session.get("liveReads");
    await publishFeedDisplay(watch.email, snapshot, liveReads?.email === watch.email ? liveReads.reads : {}, started);
  });
  if (pending && watch.feedScope === "primary") await deliver(pending);
  else if (pending) await local.remove("pending");
  await saveCheck(scanFeed(watch, snapshot, started, fromPage));
}

async function checkApi(state) {
  const { apiBinding, watch, pending, apiActivating, needsAuth, pushReady, pushRetry } = state;
  await timer(pushReady ? 5 : 1);
  if (needsAuth) throw Error("授权已失效，请重新连接 Gmail。");
  if (!apiBinding) throw Error("缺少邮箱连接，请重新连接 Gmail。");
  const previous = watch?.mode === "api" && watch.email === apiBinding.email ? watch : null;
  const { unreadPreview } = await session.get("unreadPreview");
  const api = gmailApi(force => getAccess(apiBinding, force));
  const { next, snapshot, arrivals } = await scanApi(api, previous, apiBinding.email, unreadPreview, !state.mailbox);
  if (pending) await deliver(pending);
  await runDisplay(async () => {
    await session.remove(["tabId", "sourceId", "unreadFeed", "liveReads"]);
    await session.set({ unreadPreview: snapshot });
    await showUnread({ sidebar: snapshot.count }, "主要收件箱");
  });
  await saveCheck({ next, arrivals });
  if (state.mailbox) {
    if (state.mailbox.email !== apiBinding.email) throw Error("收件箱提醒的邮箱与授权不一致。");
    await syncMailbox(state.mailbox, api.inboxArrivals, mailbox => local.set({ mailbox }),
      (id, notification) => deliver({ id, ...notification }));
  }
  if (apiActivating) await local.remove("apiActivating");
  const enabled = await configurePush(apiBinding, pushReady, pushRetry);
  await timer(enabled ? 5 : 1);
}

async function check(pageEmail, manual = false) {
  const state = await local.get(["watch", "pending", "apiBinding", "apiActivating", "needsAuth", "pushReady", "pushRetry", "disconnectKey", "apiRetry", "mailbox"]);
  const { watch, pending } = state;
  if (state.disconnectKey) {
    await finishDisconnect(state.disconnectKey);
    if (!watch) {
      await local.remove("issue");
      await chrome.alarms.clear(ALARM);
    }
  }
  if (pageEmail && watch?.email !== pageEmail) return;
  if (state.apiActivating || watch?.mode === "api") {
    const migrating = watch && watch.mode !== "api";
    if (!manual && state.apiRetry?.after > Date.now()) {
      if (migrating) await checkWeb(watch, pending, pageEmail);
      return;
    }
    try {
      await checkApi(state);
      if (state.apiRetry) await local.remove("apiRetry");
    } catch (error) {
      if (error.status === 429 || error.status >= 500 ||
          ["TimeoutError", "TypeError"].includes(error.name)) {
        const delay = Math.min((state.apiRetry?.delay || 30000) * 2, 900000);
        await local.set({ apiRetry: { after: Date.now() + delay, delay } });
      }
      // An unsuccessful first API snapshot must not suspend an existing website watch.
      if (migrating && (await local.get("watch")).watch?.mode !== "api") {
        await checkWeb(watch, pending, pageEmail);
      }
      throw error;
    }
    return;
  }
  return checkWeb(watch, pending, pageEmail);
}

async function checkWeb(watch, pending, pageEmail) {
  if (!watch) return Promise.all([showUnread(), session.remove("unreadPreview")]);
  await timer();
  if (watch.mode === "feed") {
    return checkFeed(watch, pending, Boolean(pageEmail));
  }
  let tab, reading;
  try {
    tab = await target(watch);
    reading = await readWatchedInbox(tab, watch.email, inspect);
  } catch (error) {
    await Promise.all([showUnread(), session.remove("unreadPreview")]);
    throw error;
  }
  const { snapshot, sourceId } = reading;
  await session.set({ tabId: tab.id, sourceId });
  await showUnread(snapshot.counter);
  if (snapshot.issue) {
    await session.remove("unreadPreview");
    throw Error(snapshot.issue);
  }
  await session.set({ unreadPreview: pagePreview(snapshot) });
  if (pending) await deliver(pending);
  await saveCheck(scanList(watch, snapshot));
}

async function enableFeed() {
  const { watch, pending } = await local.get(["watch", "pending"]);
  let account = watch;
  // When enabling from the inbox, refresh the account slot in case Gmail
  // renumbered it. Existing users can also enable with all Gmail tabs closed.
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (isInboxUrl(tab?.url)) {
    const snapshot = await inspect(tab, watch?.email);
    if (!snapshot.issue) account = { ...watch, email: snapshot.email, path: snapshot.path };
    else if (!account) throw Error(snapshot.issue);
  }
  if (!account) throw Error("请先打开目标账号的 Gmail 收件箱并开启提醒。");
  await checkFeed(account, pending);
  await session.remove(["tabId", "sourceId"]);
}

async function connect() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab) throw Error("请先打开目标 Gmail 收件箱。");
  const { watch, pending } = await local.get(["watch", "pending"]);
  const snapshot = await inspect(tab, watch?.email);
  if (snapshot.issue) throw Error(snapshot.issue);
  if (pending && watch) await deliver(pending);
  const { next } = scanList(null, snapshot);
  await chrome.tabs.update(tab.id, { pinned: true });
  await timer();
  await local.set({ watch: next, issue: "" });
  await runDisplay(async () => {
    await session.remove(["liveReads", "unreadFeed"]);
    await session.set({ tabId: tab.id, sourceId: tab.id, unreadPreview: pagePreview(snapshot) });
    await showUnread(snapshot.counter);
  });
}

async function toggleInboxArrivals() {
  await check(undefined, true);
  const { watch, mailbox } = await local.get(["watch", "mailbox"]);
  if (watch?.mode !== "api") throw Error("请先连接 Gmail。");
  if (mailbox) await local.remove("mailbox");
  else await local.set({ mailbox: connectMailbox({ emailAddress: watch.email, historyId: watch.cursor }) });
}

async function stop() {
  const { apiBinding, connectFlow, disconnectKey } = await local.get(["apiBinding", "connectFlow", "disconnectKey"]);
  const key = apiBinding?.key || connectFlow?.key || disconnectKey;
  if (key) {
    await timer();
    await local.set({ disconnectKey: key, watch: null, pending: null, apiBinding: null, apiActivating: false });
  }
  await local.remove(["watch", "issue", "pending", "mailbox", "apiBinding", "connectFlow", "apiActivating", "needsAuth", "pushReady", "pushRetry", "apiRetry"]);
  await session.remove("apiAccess");
  await runDisplay(async () => {
    await showUnread();
    await session.remove(["tabId", "sourceId", "unreadPreview", "unreadFeed", "liveReads"]);
  });
  for (const id of Object.keys(await chrome.notifications.getAll())) await chrome.notifications.clear(id);
  if (key) await finishDisconnect(key);
  await chrome.alarms.clear(ALARM);
}

function wake() { void run(check).catch(() => {}); }

function wakeFromPage(email) {
  if (pageWakeups.has(email)) return;
  pageWakeups.set(email, setTimeout(() => {
    void run(async () => {
      pageWakeups.delete(email);
      await check(email);
    }).catch(() => {});
  }, 500));
}

chrome.runtime.onStartup.addListener(wake);
chrome.runtime.onInstalled.addListener(async () => {
  wake();
  // The declared script is auto-injected on navigation. Restore it in Gmail
  // tabs that were already open when the extension was updated or reloaded.
  const tabs = await chrome.tabs.query({ url: gmail + "*" });
  await Promise.allSettled(tabs.filter(tab => !tab.discarded && !tab.frozen).map(tab =>
    chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["gmail-live.js"] })
  ));
});
chrome.alarms.onAlarm.addListener(({ name }) => { if (name === ALARM) wake(); });
chrome.tabs.onUpdated.addListener(async (id, change, tab) => {
  if (change.status !== "complete" && !change.url && !change.discarded && change.title === undefined) return;
  const { tabId, sourceId } = await session.get(["tabId", "sourceId"]);
  if (id === tabId || id === sourceId ||
      (tabId != null && (change.status === "complete" || change.url) && isInboxUrl(tab.url))) wake();
});
chrome.tabs.onRemoved.addListener((id, info) => {
  void run(async () => {
    const { tabId, sourceId } = await session.get(["tabId", "sourceId"]);
    if (id !== tabId) {
      if (id === sourceId) await check();
      return;
    }
    await session.remove(["tabId", "sourceId", "unreadPreview"]);
    await showUnread();
    if (!info.isWindowClosing) await local.set({ issue: "固定标签页已关闭。请打开目标收件箱，再点击「绑定此页」。" });
  }).catch(() => {});
});
chrome.notifications.onClicked.addListener(id => {
  void run(async () => {
    const { watch } = await local.get("watch");
    if (!watch || !(id.startsWith("inbox-") || id.startsWith("gmail:" + watch.email + ":"))) return;
    const url = gmail + "?authuser=" + encodeURIComponent(watch.email) + "#inbox";
    await chrome.tabs.create({ url });
    await chrome.notifications.clear(id);
  }).catch(() => {});
});

void local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
chrome.runtime.onMessageExternal.addListener((message, sender, reply) => {
  if (sender.url?.split("?")[0] !== serviceOrigin + "/oauth/callback" || sender.frameId !== 0 ||
      message?.action !== "oauth-finish" || typeof message.ticket !== "string") return;
  run(async () => {
    await exchangeConnection(message);
    await timer();
    try { await check(undefined, true); }
    catch (error) { await local.set({ issue: error.message }); throw error; }
  }, false).then(() => reply({ ok: true }), error => reply({ ok: false, error: error.message }));
  return true;
});
self.addEventListener("online", () => {
  void run(async () => {
    await local.remove("apiRetry");
    await check();
  }).catch(() => {});
});
let pushCheck;
self.addEventListener("push", event => {
  // One additional sync handles events that arrive while an older sync is running.
  if (!pushCheck) pushCheck = run(async () => {
    pushCheck = undefined;
    const { watch } = await local.get("watch");
    if (watch?.mode === "api") await check();
  });
  event.waitUntil(pushCheck.catch(() => {}));
});
self.addEventListener("pushsubscriptionchange", event => event.waitUntil(run(async () => {
  await local.remove(["pushRetry", "pushReady"]);
  await check();
})));

const actions = new Map([["connect", connect], ["enable-feed", enableFeed], ["check", () => check(undefined, true)], ["stop", stop]]);
actions.set("authorize", beginConnection);
actions.set("toggle-inbox-arrivals", toggleInboxArrivals);
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.action === "gmail-changed" && sender.id === chrome.runtime.id &&
      sender.frameId === 0 && sender.tab && sender.url?.startsWith(gmail) &&
      typeof message.email === "string" && message.email) {
    applyPageReads(message);
    wakeFromPage(message.email);
    return;
  }
  const action = actions.get(message?.action);
  if (sender.url !== popup || !action) return;
  run(async () => {
    if (message.action === "connect" || message.action === "enable-feed") {
      const { apiBinding } = await local.get("apiBinding");
      if (apiBinding) throw Error("请先断开独立授权连接。");
    }
    return action();
  }, !["enable-feed", "authorize"].includes(message.action)).then(() => reply({ ok: true }), error => reply({ ok: false, error: error.message }));
  return true;
});
