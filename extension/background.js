import { readInbox } from "./inbox.js";
import { scanList } from "./changes.js";
import { showUnread, unreadLabel } from "./badge.js";
import { isInboxUrl, readWatchedInbox } from "./tabs.js";
import { readFeed, scanFeed } from "./feed.js";
import { playNotificationSound } from "./notification-sound.js";
import { pageReads, unreadDisplay } from "./unread-display.js";

import { connectMailbox, syncMailbox } from "./sync.js";
import { serviceOrigin } from "./service-origin.js";
import { isCategoryList, scopeName } from "./categories.js";
import { beginConnection, exchangeConnection, finishDisconnect, getAccess, configurePush } from "./api-connection.js";
import { gmailApi, recentMessages, scanApi } from "./api-inbox.js";
import { mailDetail, newMessage, replyMessage } from "./mail-content.js";
import { accessKey, accountKey, previewKey, readApiAccounts, recentKey, migrateApiState } from "./api-accounts.js";

const local = chrome.storage.local;
const session = chrome.storage.session;
const ALARM = "check-pinned-inbox";
const gmail = "https://mail.google.com/mail/";
const popup = chrome.runtime.getURL("popup.html");
const sidePanel = chrome.runtime.getURL("sidepanel.html");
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
  if (isNew) await playNotificationSound().catch(() => {});
}

async function deliverWeb(pending) {
  await deliver(pending);
  await local.remove("pending");
}

function newMailNotification(id, arrivals, email) {
  if (!arrivals.length) return null;
  const senders = [...new Set(arrivals)];
  const title = arrivals.length === 1 ? "Gmail 收件箱有新来信" : arrivals.length + " 项收件箱更新";
  return {
    id, title: email ? title + " · " + email : title,
    message: senders.slice(0, 3).join("、") + (senders.length > 3 ? " 等" : "")
  };
}

async function saveCheck({ next, arrivals }) {
  const pending = newMailNotification("inbox-" + crypto.randomUUID(), arrivals);
  const update = { watch: next, issue: "" };
  if (pending) update.pending = pending;
  // Save the notification and its deduplication state in the same write.
  await local.set(update);
  if (pending) await deliverWeb(pending);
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
  if (pending && watch.feedScope === "primary") await deliverWeb(pending);
  else if (pending) await local.remove("pending");
  await saveCheck(scanFeed(watch, snapshot, started, fromPage));
}

async function publishAccountBadge(accounts) {
  const keys = accounts.filter(account => !account.needsAuth).map(account => previewKey(account.email));
  const previews = Object.values(await session.get(keys)).filter(snapshot => snapshot && /^\d+$/.test(snapshot.count));
  const total = previews.reduce((count, snapshot) => count + Number(snapshot.count), 0);
  await showUnread(previews.length ? { sidebar: String(total) } : null,
    accounts.length > 1 ? "全部账号" : scopeName(accounts[0]?.categories));
}

async function checkAccount(account, manual) {
  if (account.needsAuth) {
    if (manual) throw Error("授权已失效，请重新连接 Gmail。");
    return;
  }
  if (!manual && account.retry?.after > Date.now()) return;

  const { email } = account;
  const key = accountKey(email);
  const snapshotKey = previewKey(email);
  const save = async updates => {
    account = { ...account, ...updates };
    await local.set({ [key]: account });
  };
  const api = gmailApi(force => getAccess(account, force));
  try {
    const { [snapshotKey]: cached } = await session.get(snapshotKey);
    const { next, snapshot, arrivals } = await scanApi(api, account.watch, email, cached, !account.mailbox, account.categories);
    if (account.pending) {
      await deliver(account.pending);
      await save({ pending: null });
    }
    await session.set({ [snapshotKey]: snapshot });
    const pending = newMailNotification("gmail:" + email + ":" + crypto.randomUUID(), arrivals, email);
    await save({ watch: next, issue: "", retry: null, pending });
    if (pending) {
      await deliver(pending);
      await save({ pending: null });
    }
    if (account.mailbox) {
      await syncMailbox(account.mailbox, api.inboxArrivals, mailbox => save({ mailbox }),
        (id, notification) => deliver({ id, ...notification, title: notification.title + " · " + email }));
    }
    await save(await configurePush(account, account.pushReady, account.pushRetry));
  } catch (error) {
    if (error.status === 401) {
      await session.remove([snapshotKey, accessKey(email), recentKey(email)]);
      await save({ needsAuth: true, issue: "授权已失效，请重新连接 Gmail。" });
    } else {
      const updates = { issue: error.message };
      if (error.status === 429 || error.status >= 500 || ["TimeoutError", "TypeError"].includes(error.name)) {
        const delay = Math.min((account.retry?.delay || 30000) * 2, 900000);
        updates.retry = { after: Date.now() + delay, delay };
      }
      await save(updates);
    }
    throw error;
  }
}

async function retryDisconnects() {
  const { apiDisconnects = [] } = await local.get("apiDisconnects");
  if (!apiDisconnects.length) return true;
  const results = await Promise.allSettled(apiDisconnects.map(finishDisconnect));
  const remaining = apiDisconnects.filter((_, index) => results[index].status === "rejected");
  await local.set({ apiDisconnects: remaining });
  return remaining.length === 0;
}

async function check(pageEmail, manual = false) {
  await migrateApiState();
  const accounts = await readApiAccounts();
  const { watch, pending, apiDisconnects = [] } = await local.get(["watch", "pending", "apiDisconnects"]);
  if (apiDisconnects.length) await timer();
  const cleanup = retryDisconnects();
  if (!accounts.length) {
    const cleaned = await cleanup;
    if (!watch && cleaned && apiDisconnects.length) await chrome.alarms.clear(ALARM);
    if (pageEmail && watch?.email !== pageEmail) return;
    return checkWeb(watch, pending, pageEmail);
  }
  await timer(accounts.every(account => account.pushReady || account.needsAuth) ? 5 : 1);
  const targets = pageEmail ? accounts.filter(account => account.email === pageEmail) : accounts;
  const results = await Promise.allSettled(targets.map(account => checkAccount(account, manual)));
  const updated = await readApiAccounts();
  const promoted = updated.find(account => account.email === watch?.email && account.watch);
  if (promoted) {
    await runDisplay(async () => {
      await local.set({ legacyNotificationEmail: promoted.email });
      if (pending) {
        await deliverWeb(pending).catch(async error => {
          if (!promoted.pending) await local.set({
            [accountKey(promoted.email)]: { ...promoted, pending, issue: error.message }
          });
        });
      }
      await local.remove(["watch", "pending", "issue"]);
      await session.remove(["tabId", "sourceId", "unreadFeed", "liveReads", "unreadPreview"]);
    });
  } else if (watch && (!pageEmail || pageEmail === watch.email)) {
    await checkWeb(watch, pending, pageEmail).catch(error => local.set({ issue: error.message }));
  }
  if (updated.some(account => account.watch) || !watch) await publishAccountBadge(updated);
  await timer(updated.every(account => account.pushReady || account.needsAuth) ? 5 : 1);
  await cleanup;
  const failed = results.find(result => result.status === "rejected");
  if (manual && failed) throw failed.reason;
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
  if (pending) await deliverWeb(pending);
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
  if (pending && watch) await deliverWeb(pending);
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

async function toggleInboxArrivals(email) {
  await check(email, true);
  const key = accountKey(email);
  const { [key]: account } = await local.get(key);
  if (!account?.watch) throw Error("请先连接 Gmail。");
  const mailbox = account.mailbox ? null : connectMailbox({ emailAddress: email, historyId: account.watch.cursor });
  await local.set({ [key]: { ...account, mailbox } });
}

async function stopApi(email) {
  const accounts = await readApiAccounts();
  const account = accounts.find(item => item.email === email);
  if (!account) throw Error("找不到要断开的邮箱。");
  const { apiDisconnects = [], connectFlow, legacyNotificationEmail } = await local.get([
    "apiDisconnects", "connectFlow", "legacyNotificationEmail"
  ]);
  const remaining = accounts.filter(item => item.email !== email);
  await timer();
  await local.set({
    apiAccounts: remaining.map(item => item.email),
    apiDisconnects: [...apiDisconnects, account.key],
    [accountKey(email)]: null
  });
  if (connectFlow?.key === account.key) await local.remove("connectFlow");
  await local.remove(accountKey(email));
  await session.remove([accessKey(email), previewKey(email), recentKey(email)]);
  await publishAccountBadge(remaining);
  const notifications = await chrome.notifications.getAll();
  for (const id of Object.keys(notifications)) {
    if (id.startsWith("gmail:" + email + ":") || (id.startsWith("inbox-") && legacyNotificationEmail === email)) {
      await chrome.notifications.clear(id);
    }
  }
  if (legacyNotificationEmail === email) await local.remove("legacyNotificationEmail");
  await check();
}

async function stop() {
  await local.remove(["watch", "issue", "pending", "connectFlow"]);
  await runDisplay(async () => {
    await showUnread();
    await session.remove(["tabId", "sourceId", "unreadPreview", "unreadFeed", "liveReads"]);
  });
  for (const id of Object.keys(await chrome.notifications.getAll())) {
    if (id.startsWith("inbox-")) await chrome.notifications.clear(id);
  }
  const { apiDisconnects = [] } = await local.get("apiDisconnects");
  if (!apiDisconnects.length) await chrome.alarms.clear(ALARM);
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
    await migrateApiState();
    const accounts = await readApiAccounts();
    const { watch, legacyNotificationEmail } = await local.get(["watch", "legacyNotificationEmail"]);
    const match = accounts.find(item => id.startsWith("gmail:" + item.email + ":"));
    const legacyEmail = watch?.email || accounts.find(item => item.email === legacyNotificationEmail)?.email;
    const email = match?.email || (id.startsWith("inbox-") ? legacyEmail : null);
    if (!email) return;
    const url = gmail + "?authuser=" + encodeURIComponent(email) + "#inbox";
    await chrome.tabs.create({ url });
    await chrome.notifications.clear(id);
  }, false).catch(() => {});
});

void local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
chrome.runtime.onMessageExternal.addListener((message, sender, reply) => {
  if (sender.url?.split("?")[0] !== serviceOrigin + "/oauth/callback" || sender.frameId !== 0 ||
      message?.action !== "oauth-finish" || typeof message.ticket !== "string") return;
  run(async () => {
    await migrateApiState();
    const email = await exchangeConnection(message);
    await local.set({ activeApiAccount: email });
    await check(email, true);
  }, false).then(() => {
    reply({ ok: true });
    // The page cannot close a tab it navigated into; close it once the success message has been shown.
    if (sender.tab?.id != null) setTimeout(() => chrome.tabs.remove(sender.tab.id).catch(() => {}), 1500);
  }, error => reply({ ok: false, error: error.message }));
  return true;
});
async function resetAccountChecks(fields) {
  await migrateApiState();
  const accounts = await readApiAccounts();
  await local.set(Object.fromEntries(accounts.map(account =>
    [accountKey(account.email), { ...account, ...fields }])));
  await check();
}

self.addEventListener("online", () => {
  void run(() => resetAccountChecks({ retry: null })).catch(() => {});
});
let pushCheck;
self.addEventListener("push", event => {
  // One additional sync handles events that arrive while an older sync is running.
  if (!pushCheck) pushCheck = run(async () => {
    pushCheck = undefined;
    await migrateApiState();
    if ((await readApiAccounts()).length) await check();
  });
  event.waitUntil(pushCheck.catch(() => {}));
});
self.addEventListener("pushsubscriptionchange", event =>
  event.waitUntil(run(() => resetAccountChecks({ pushRetry: null, pushReady: false }))));

async function operateOnMail(email, message) {
  const composing = message.action === "send-mail";
  if (!email || (!composing && (typeof message.id !== "string" || !/^[\w-]{1,128}$/.test(message.id)))) {
    throw Error("邮件或邮箱无效。");
  }
  const key = accountKey(email);
  const { [key]: account } = await local.get(key);
  if (account?.email !== email || account.needsAuth) throw Error("请先连接或重新授权这个 Gmail 账号。");
  const readOnly = message.action === "message-detail";
  if (!readOnly && !account.canModify) throw Error("请先为这个账号启用邮件操作。");

  const api = gmailApi(force => getAccess(account, force));
  try {
    if (readOnly) return await mailDetail(api, message.id);
    if (composing || message.action === "send-reply") {
      const outgoing = composing ? newMessage(email, message.to, message.subject, message.text)
        : replyMessage(email, await api.detail(message.id), message.recipient, message.text);
      try {
        const sent = await api.send(outgoing);
        if (!sent?.id) throw Error();
      } catch (error) {
        if (error.status >= 400 && error.status < 500 && error.status !== 408) throw error;
        throw Error("未能确认发送结果。请先检查 Gmail 的「已发送邮件」，再决定是否重试。");
      }
      return;
    }
    const markRead = message.action === "mark-read";
    const label = markRead ? "UNREAD" : "STARRED";
    if (!markRead && typeof message.starred !== "boolean") throw Error("星标状态无效。");
    const add = !markRead && message.starred;
    const updated = await api.changeLabels(message.id, add ? { addLabelIds: [label] } : { removeLabelIds: [label] });
    const labels = new Set(updated.labelIds);
    if (markRead) void run(() => check(email, true), false).catch(() => {});
    return { unread: labels.has("UNREAD"), starred: labels.has("STARRED") };
  } catch (error) {
    if (error.status === 401) {
      await session.remove([previewKey(email), accessKey(email), recentKey(email)]);
      await local.set({ [key]: { ...account, needsAuth: true, issue: "授权已失效，请重新连接 Gmail。" } });
      await publishAccountBadge(await readApiAccounts());
    } else if (error.scopeDenied && !readOnly) {
      await local.set({ [key]: { ...account, canModify: false } });
      throw Error("Gmail 拒绝了邮件操作。请重新启用这个账号的邮件操作权限。");
    }
    throw error;
  }
}

async function listRecent(email, message) {
  const key = accountKey(email || "");
  const { [key]: account } = await local.get(key);
  if (!email || account?.email !== email || account.needsAuth) throw Error("请先连接或重新授权这个 Gmail 账号。");
  const api = gmailApi(force => getAccess(account, force));
  const cacheKey = recentKey(email);
  try {
    // Headers and snippets are cached in memory-only session storage, bound to this authorization.
    return await recentMessages(api, message.scope, message.query ?? "", message.pageToken ?? undefined, {
      load: async () => {
        const { [cacheKey]: cached } = await session.get(cacheKey);
        return cached?.key === account.key ? cached : null;
      },
      save: cache => session.set({ [cacheKey]: { ...cache, key: account.key } })
    }, account.categories);
  } catch (error) {
    if (error.status === 401) {
      await session.remove([previewKey(email), accessKey(email), cacheKey]);
      await local.set({ [key]: { ...account, needsAuth: true, issue: "授权已失效，请重新连接 Gmail。" } });
      await publishAccountBadge(await readApiAccounts());
    }
    throw error;
  }
}

async function setCategories(email, message) {
  if (!isCategoryList(message.categories)) throw Error("请至少选择一个收件箱分类。");
  const key = accountKey(email || "");
  const { [key]: account } = await local.get(key);
  if (!email || account?.email !== email) throw Error("找不到这个 Gmail 账号。");
  await local.set({ [key]: { ...account, categories: message.categories } });
  // Recount unread mail for the new selection right away.
  if (!account.needsAuth) await check(email, true);
}

const actions = new Map([
  ["connect", connect], ["enable-feed", enableFeed], ["check", email => check(email, true)],
  ["stop", email => email ? stopApi(email) : stop()], ["authorize", email => beginConnection(email)],
  ["toggle-inbox-arrivals", toggleInboxArrivals], ["authorize-modify", email => beginConnection(email, true)],
  ["message-detail", operateOnMail], ["mark-read", operateOnMail], ["set-star", operateOnMail],
  ["send-reply", operateOnMail], ["send-mail", operateOnMail], ["recent-messages", listRecent], ["set-categories", setCategories]
]);
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.action === "gmail-changed" && sender.id === chrome.runtime.id &&
      sender.frameId === 0 && sender.tab && sender.url?.startsWith(gmail) &&
      typeof message.email === "string" && message.email) {
    applyPageReads(message);
    wakeFromPage(message.email);
    return;
  }
  const action = actions.get(message?.action);
  if ((sender.url !== popup && sender.url !== sidePanel) || !action) return;
  run(async () => {
    await migrateApiState();
    if (["connect", "enable-feed"].includes(message.action) && (await readApiAccounts()).length) {
      throw Error("请先断开 Gmail 独立授权。");
    }
    const email = typeof message.email === "string" ? message.email : undefined;
    return action(email, message);
  }, !message.email && !["enable-feed", "authorize"].includes(message.action)).then(data => reply(data === undefined ? { ok: true } : { ok: true, data }),
    error => reply({ ok: false, error: error.message }));
  return true;
});
