import test from "node:test";
import assert from "node:assert/strict";
import { gmailApi, recentMessages, scanApi } from "../extension/api-inbox.js";
import { categoryClause, inboxQuery, isCategoryList, normalizeCategories, scopeName } from "../extension/categories.js";

function mailbox() {
  const box = {
    historyId: "100",
    labels: { a: ["INBOX", "UNREAD"], b: ["INBOX", "STARRED"], c: ["INBOX"] },
    history: [],
    calls: [],
    profile: async () => { box.calls.push("profile"); return { emailAddress: "owner@example.test", historyId: box.historyId }; },
    search: async (q, pageToken) => {
      box.calls.push("search " + q + (pageToken ? " @" + pageToken : ""));
      const ids = Object.keys(box.labels).filter(id => q.includes("is:unread") ? box.labels[id].includes("UNREAD") : true);
      return ids.length ? { messages: ids.map(id => ({ id })), ...(q.includes("paged") && { nextPageToken: "p2" }) } : {};
    },
    overview: async id => {
      box.calls.push("get " + id);
      if (!box.labels[id]) throw Object.assign(Error("missing"), { status: 404 });
      return { id, threadId: "t-" + id, internalDate: "1800000000000", snippet: "Hi " + id, labelIds: box.labels[id],
        payload: { headers: [{ name: "From", value: "Ann <ann@example.test>" }, { name: "Subject", value: "S " + id }] } };
    },
    changes: async cursor => {
      box.calls.push("history " + cursor);
      if (box.expired) throw Object.assign(Error("gone"), { status: 404 });
      return { history: box.history, historyId: box.historyId };
    }
  };
  return box;
}

function memoryStore() {
  const store = { saved: null, load: async () => store.saved && structuredClone(store.saved), save: async cache => { store.saved = structuredClone(cache); } };
  return store;
}

const view = page => page.entries.map(entry => [entry.id, entry.unread, entry.starred]);

test("recent mail pages read labels, skip deleted messages and sanitize search terms", async () => {
  const box = mailbox();
  box.labels.gone = ["INBOX"];
  const original = box.overview;
  box.overview = async id => id === "gone" ? Promise.reject(Object.assign(Error("missing"), { status: 404 })) : original(id);
  const page = await recentMessages(box, "inbox", " paged\nreport ", undefined);
  assert.deepEqual(box.calls.slice(0, 2), ["profile", "search in:inbox category:primary paged report"]);
  assert.equal(page.nextPageToken, "p2");
  assert.deepEqual(view(page), [["a", true, false], ["b", false, true], ["c", false, false]]);
  assert.deepEqual({ ...page.entries[0], unread: undefined, starred: undefined }, { id: "a", threadId: "t-a",
    sender: "Ann <ann@example.test>", subject: "S a", summary: "Hi a", time: 1800000000000, unread: undefined, starred: undefined });
  await assert.rejects(recentMessages(box, "spam", "", undefined), /分类无效/);
  await assert.rejects(recentMessages(box, "inbox", "x".repeat(201), undefined), /过长/);
  await assert.rejects(recentMessages(box, "inbox", "", "bad token"), /分页/);
});

test("an unchanged mailbox is served from the cache with one profile request", async () => {
  const box = mailbox();
  const store = memoryStore();
  await recentMessages(box, "inbox", "", undefined, store);
  await recentMessages(box, "unread", "", undefined, store);
  assert.deepEqual(box.calls, ["profile", "search in:inbox category:primary", "get a", "get b", "get c", "profile", "search in:inbox category:primary is:unread"]);
  box.calls = [];
  const again = await recentMessages(box, "inbox", "", undefined, store);
  await recentMessages(box, "unread", "", undefined, store);
  assert.deepEqual(box.calls, ["profile", "profile"]);
  assert.deepEqual(view(again), [["a", true, false], ["b", false, true], ["c", false, false]]);
});

test("mailbox changes apply label edits and deletions from history without refetching headers", async () => {
  const box = mailbox();
  const store = memoryStore();
  await recentMessages(box, "inbox", "", undefined, store);
  box.calls = [];
  box.historyId = "105";
  box.labels = { a: ["INBOX", "STARRED"], c: ["INBOX"], d: ["INBOX", "UNREAD"] };
  box.history = [
    { labelsRemoved: [{ message: { id: "a", labelIds: ["INBOX"] } }] },
    { labelsAdded: [{ message: { id: "a", labelIds: ["INBOX", "STARRED"] } }] },
    { messagesDeleted: [{ message: { id: "b" } }] },
    { messagesAdded: [{ message: { id: "d" } }] }
  ];
  const page = await recentMessages(box, "inbox", "", undefined, store);
  assert.deepEqual(box.calls, ["profile", "history 100", "search in:inbox category:primary", "get d"]);
  assert.deepEqual(view(page), [["a", false, true], ["c", false, false], ["d", true, false]]);
  assert.equal(store.saved.historyId, "105");
  assert.equal(store.saved.entries.b, undefined);
});

test("an expired history cursor rebuilds the cache, and partial progress survives a failure", async () => {
  const box = mailbox();
  const store = memoryStore();
  await recentMessages(box, "inbox", "", undefined, store);
  box.calls = [];
  box.historyId = "900";
  box.expired = true;
  const original = box.overview;
  box.overview = async id => id === "c" ? Promise.reject(Object.assign(Error("limited"), { status: 403 })) : original(id);
  await assert.rejects(recentMessages(box, "inbox", "", undefined, store), /limited/);
  assert.deepEqual(box.calls, ["profile", "history 100", "search in:inbox category:primary", "get a", "get b"]);
  assert.deepEqual(Object.keys(store.saved.entries).sort(), ["a", "b"]);
  assert.deepEqual(store.saved.lists, {});
  box.calls = [];
  box.overview = original;
  await recentMessages(box, "inbox", "", undefined, store);
  assert.deepEqual(box.calls, ["profile", "search in:inbox category:primary", "get c"]);
});

test("reads back off and retry when Gmail reports the per-user rate limit, writes do not", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  // Advance mocked backoff timers as soon as they are scheduled.
  const pump = setInterval(() => t.mock.timers.tick(5000), 1);
  t.after(() => clearInterval(pump));
  const limited = () => Response.json({ error: { errors: [{ reason: "userRateLimitExceeded" }] } }, { status: 403 });
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    if (calls < 3) return limited();
    return Response.json({ emailAddress: "owner@example.test", historyId: "1" });
  });
  const api = gmailApi(async () => "token");
  assert.deepEqual(await api.profile(), { emailAddress: "owner@example.test", historyId: "1" });
  assert.equal(calls, 3);

  calls = 0;
  globalThis.fetch.mock.mockImplementation(async () => { calls++; return limited(); });
  await assert.rejects(api.changeLabels("a", { removeLabelIds: ["UNREAD"] }), /HTTP 403 · userRateLimitExceeded/);
  assert.equal(calls, 1);
});

test("inbox categories default to Primary and build Gmail queries", () => {
  assert.deepEqual(normalizeCategories(undefined), ["primary"]);
  assert.deepEqual(normalizeCategories(["forums", "social", "bogus"]), ["social", "forums"]);
  assert.equal(categoryClause(undefined), "category:primary");
  assert.equal(categoryClause(["social", "primary"]), "{category:primary category:social}");
  assert.equal(categoryClause(["primary", "social", "promotions", "updates", "forums"]), "");
  assert.equal(inboxQuery(["updates"], "is:unread"), "in:inbox category:updates is:unread");
  assert.equal(inboxQuery(["primary", "social", "promotions", "updates", "forums"], "is:unread"), "in:inbox is:unread");
  assert.equal(scopeName(undefined), "主要收件箱");
  assert.equal(scopeName(["primary", "social"]), "主要、社交");
  assert.equal(isCategoryList(["primary"]), true);
  for (const value of [[], ["primary", "primary"], ["spam"], "primary"]) assert.equal(isCategoryList(value), false);
});

test("side panel scopes follow the account's categories, starred mail does not", async () => {
  const box = mailbox();
  for (const scope of ["inbox", "unread", "read", "starred"]) {
    await recentMessages(box, scope, "", undefined, null, ["primary", "updates"]);
  }
  assert.deepEqual(box.calls.filter(call => call.startsWith("search")), [
    "search in:inbox {category:primary category:updates}",
    "search in:inbox {category:primary category:updates} is:unread",
    "search in:inbox {category:primary category:updates} -is:unread",
    "search is:starred"
  ]);
});

test("changing categories recounts unread mail even when the mailbox is unchanged", async () => {
  const queries = [];
  const api = {
    profile: async () => ({ emailAddress: "owner@example.test", historyId: "7" }),
    list: async (_page, q) => { queries.push(q); return { messages: [{ id: "x" }] }; },
    message: async id => ({ id, internalDate: "1", payload: { headers: [] } })
  };
  const first = await scanApi(api, null, "owner@example.test");
  const same = await scanApi(api, first.next, "owner@example.test", first.snapshot);
  const changed = await scanApi(api, first.next, "owner@example.test", first.snapshot, true, ["primary", "social"]);
  assert.equal(same.snapshot, first.snapshot);
  assert.equal(changed.snapshot.query, "in:inbox {category:primary category:social} is:unread");
  assert.deepEqual(queries, ["in:inbox category:primary is:unread", "in:inbox {category:primary category:social} is:unread"]);
});
