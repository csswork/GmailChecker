import test from "node:test";
import assert from "node:assert/strict";

test("a read message clears the badge while an older Gmail request is still pending", { timeout: 3000 }, async t => {
  const email = "owner@example.test";
  const messageId = "18f48ac275567e98";
  const watch = { email, path: "/mail/u/0/", mode: "feed", feedScope: "primary", lastCheck: Date.now(), seen: [] };
  const feed = { count: "1", entries: [{
    id: "fixture", time: 0, sender: "Fixture", url: "https://mail.google.com/mail?message_id=" + messageId
  }] };
  const popup = "chrome-extension://fixture/popup.html";
  const gmail = "https://mail.google.com/mail/u/0/#inbox/FMfcgzTesting";

  function storage(values = {}) {
    return {
      async setAccessLevel() {},
      async get(keys) {
        return Object.fromEntries([keys].flat().map(key => [key, values[key]]));
      },
      async set(update) { Object.assign(values, update); },
      async remove(keys) { for (const key of [keys].flat()) delete values[key]; }
    };
  }
  const event = { addListener() {} };
  const local = storage({ watch });
  const session = storage();
  let badge;
  let receive;
  globalThis.self = new EventTarget();
  t.after(() => { delete globalThis.self; });
  globalThis.chrome = {
    storage: { local, session },
    runtime: {
      id: "fixture", getURL: name => "chrome-extension://fixture/" + name,
      getManifest: () => ({ icons: {}, action: { default_icon: {} } }),
      onMessage: { addListener: listener => { receive = listener; } },
      onMessageExternal: event, onInstalled: event, onStartup: event, getContexts: async () => [],
      sendMessage: async () => ({ snapshot: feed })
    },
    offscreen: { createDocument: async () => {}, closeDocument: async () => {} },
    alarms: { get: async () => ({}), onAlarm: event },
    tabs: { onUpdated: event, onRemoved: event },
    notifications: { onClicked: event },
    action: {
      setIcon: async () => {}, setTitle: async () => {},
      setBadgeBackgroundColor: async () => {}, setBadgeTextColor: async () => {},
      setBadgeText: async ({ text }) => { badge = text; }
    }
  };
  t.after(() => { delete globalThis.chrome; });
  let stalled;
  let started;
  const inFlight = new Promise(resolve => { started = resolve; });
  let requests = 0;
  t.mock.method(globalThis, "fetch", async url => {
    if (++requests === 2) await new Promise(resolve => { stalled = resolve; started(); });
    return { ok: true, url: url.href, text: async () => "fixture" };
  });
  await import("../extension-web/background.js");
  const check = () => new Promise(resolve => receive({ action: "check" }, { url: popup }, resolve));
  assert.deepEqual(await check(), { ok: true });
  assert.equal(badge, "1");

  const checking = check();
  await inFlight;
  const sender = { id: "fixture", frameId: 0, tab: { id: 3 }, url: gmail };
  receive({ action: "gmail-changed", email, readIds: [messageId] }, sender, () => {});
  const timeout = Date.now() + 250;
  while ((await session.get("unreadPreview")).unreadPreview.count !== "0" && Date.now() < timeout) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  try {
    assert.equal(badge, "");
    assert.deepEqual((await session.get("unreadPreview")).unreadPreview.entries, []);
  } finally {
    stalled();
    await checking;
    // Skip the page's scheduled feed check when the worker fixture ends.
    await local.remove("watch");
  }
  assert.deepEqual(await checking, { ok: true });
  assert.equal(badge, "");
});
