import test from "node:test";
import assert from "node:assert/strict";
import { isInboxUrl, readWatchedInbox } from "../extension-web/tabs.js";
import { scanList } from "../extension-web/changes.js";

const email = "owner@example.org";
const folder = "https://mail.google.com/mail/u/0/";
const pinned = { id: 1, url: folder + "#inbox/thread-123" };
const offInbox = { needsInbox: true, issue: "Open inbox", counter: { sidebar: "1" } };
const tab = id => ({ id, url: folder + "#inbox" });
const row = id => ({ id, count: 1, latest: "", sender: id + "@example.org" });
const list = rows => ({ email, rows, path: "/mail/u/0/", view: 0 });
function availableTabs(t, tabs) {
  globalThis.chrome = { tabs: { query: async () => tabs } };
  t.after(() => { delete globalThis.chrome; });
}

test("only Gmail inbox list URLs qualify, including account aliases and query strings", () => {
  assert.ok(isInboxUrl(folder + "#inbox"));
  assert.ok(isInboxUrl("https://mail.google.com/mail/?authuser=owner%40example.org#inbox"));
  for (const url of [undefined, pinned.url, folder + "#search/test", folder + "#inbox/p2", "https://example.org/mail/#inbox"]) {
    assert.equal(isInboxUrl(url), false);
  }
});

test("reading a thread borrows a verified same-account list and continues the original scan", async t => {
  const inbox = tab(5);
  availableTabs(t, [pinned, { ...tab(2), discarded: true }, tab(3), tab(4), inbox]);
  const old = scanList(null, list([row("old")])).next;
  const inspected = [];
  const result = await readWatchedInbox(pinned, email, async (candidate, account) => {
    assert.equal(account, email);
    inspected.push(candidate.id);
    if (candidate === pinned) return offInbox;
    if (candidate.id === 3) throw Error("tab closed while reading");
    if (candidate.id === 4) return { issue: "different account" };
    return list([row("new"), row("old")]);
  });
  assert.deepEqual(inspected, [1, 3, 4, 5]);
  assert.equal(result.sourceId, inbox.id);
  const { next, arrivals } = scanList(old, result.snapshot);
  assert.deepEqual(arrivals, ["new@example.org"]);
  assert.deepEqual(scanList(next, result.snapshot).arrivals, []);
});

test("no eligible sibling preserves the verified sidebar count and the recovery message", async t => {
  availableTabs(t, [pinned, tab(2)]);
  assert.deepEqual(await readWatchedInbox(pinned, email, async candidate =>
    candidate === pinned ? offInbox : { email: "other@example.org", rows: [] }
  ), { snapshot: offInbox, sourceId: pinned.id });
});

test("a working pinned inbox or a changed account does not trigger an alternate lookup", async () => {
  for (const snapshot of [list([]), { issue: "different account" }]) {
    assert.deepEqual(await readWatchedInbox(pinned, email, async () => snapshot), { snapshot, sourceId: pinned.id });
  }
});
