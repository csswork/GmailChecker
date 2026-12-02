import test from "node:test";
import assert from "node:assert/strict";
import { connectMailbox, senderName, syncMailbox } from "../extension-web/sync.js";

const email = "owner@example.org";
const profile = { emailAddress: email, historyId: "90071992547409933" };
const start = () => connectMailbox(profile);
const event = (id, labelIds) => ({ message: { id, labelIds } });
const page = (historyId, entries, nextPageToken) => ({
  historyId, history: [{ messagesAdded: entries }], nextPageToken
});
const http = status => Object.assign(new Error("HTTP " + status), { status });
const mail = (sender, labelIds = ["INBOX"]) => ({ labelIds, payload: { headers: [{ name: "From", value: sender }] } });

function harness(api) {
  let state = start();
  const notices = [];
  const save = async next => { state = structuredClone(next); };
  const notify = async (id, options) => { notices.push({ id, ...options }); };
  return { get state() { return state; }, notices,
    poll: (deliver = notify, budget = 4) => syncMailbox(structuredClone(state), api, save, deliver, budget) };
}

test("first connection starts at the current profile and reconnection preserves progress only for that mailbox", () => {
  const state = start();
  assert.equal(state.cursor, profile.historyId);
  assert.deepEqual(state.recent, []);
  assert.strictEqual(connectMailbox({ ...profile, historyId: "later" }, state), state);
  assert.throws(() => connectMailbox({ ...profile, emailAddress: "other@example.org" }, state));
});

test("new inbox delivery groups senders and ignores read status, label changes and filtered mail", async () => {
  const lookedUp = [];
  const h = harness({
    history: async () => ({
      historyId: "101", history: [
        { messagesAdded: [event("read", ["INBOX"]), event("unknownLabels"), event("archived", ["IMPORTANT"]), event("missingLabelsArchived"), event("read")] },
        { labelsAdded: [{ message: { id: "old" }, labelIds: ["UNREAD"] }] }
      ]
    }),
    message: async (_, id) => {
      lookedUp.push(id);
      if (id === "read") return mail("林琳 <lin@example.org>", []); // Archived since arrival.
      return mail("second@example.org", id === "unknownLabels" ? ["INBOX"] : []);
    }
  });
  await h.poll();
  assert.deepEqual(lookedUp, ["read", "unknownLabels", "missingLabelsArchived"]);
  assert.equal(h.notices[0].title, "收到 2 封新邮件");
  assert.equal(h.notices[0].message, "林琳 <lin@example.org>、second@example.org");
  await h.poll();
  assert.equal(h.notices.length, 1);
});

test("paged backlog survives worker restarts and produces one notification", async () => {
  const h = harness({
    history: async (account, cursor, token) => {
      assert.equal(account, email);
      assert.equal(cursor, profile.historyId);
      return token ? page("220", [event("a"), event("b")]) : page("200", [event("a")], "next");
    },
    message: async (_, id) => mail(id + "@example.org")
  });
  await h.poll(undefined, 1);
  assert.equal(h.state.cursor, profile.historyId);
  assert.equal(h.state.batch.page, "next");
  assert.equal(h.notices.length, 0);
  await h.poll();
  assert.equal(h.state.cursor, "220");
  assert.equal(h.notices.length, 1);
  assert.deepEqual(h.state.recent, ["a", "b"]);
});

test("temporary failure keeps the cursor and deleted messages do not block delivery", async () => {
  let online = false;
  const h = harness({
    history: async () => page("300", [event("a"), event("deleted")]),
    message: async (_, id) => {
      if (!online) throw http(503);
      if (id === "deleted") throw http(404);
      return mail("a@example.org");
    }
  });
  await assert.rejects(h.poll(), { status: 503 });
  assert.equal(h.state.cursor, profile.historyId);
  online = true;
  await h.poll();
  assert.equal(h.notices[0].title, "收到一封新邮件");
  assert.equal(h.state.cursor, "300");
});

test("failed notification retries the saved batch under the same ID without fetching again", async () => {
  let requests = 0, attempted;
  const h = harness({
    history: async () => { requests++; return page("77", [event("letter")]); },
    message: async () => mail("a@example.org")
  });
  await assert.rejects(h.poll(async id => { attempted = id; throw Error("notifications disabled"); }));
  assert.equal(h.state.cursor, profile.historyId);
  await h.poll();
  assert.equal(requests, 1);
  assert.equal(h.notices[0].id, attempted);
  assert.equal(h.state.cursor, "77");
});

test("expired history issues a gap notice and starts again without replaying old inbox mail", async () => {
  const h = harness({
    history: async () => { throw http(404); },
    profile: async account => { assert.equal(account, email); return { ...profile, historyId: "800" }; }
  });
  await h.poll();
  assert.equal(h.notices.length, 1);
  assert.match(h.notices[0].message, /可能遗漏/);
  assert.equal(h.state.cursor, "800");
  assert.ok(h.state.lastGap);
});

test("expired pagination token replays uncommitted pages without duplicate alerts", async () => {
  let attempt = 0;
  const h = harness({
    history: async () => {
      attempt++;
      if (attempt === 1) return page("90", [event("a")], "bad");
      if (attempt === 2) throw http(400);
      return page("95", [event("a"), event("b")]);
    },
    message: async (_, id) => mail(id)
  });
  await h.poll();
  assert.equal(h.notices.length, 1);
  assert.deepEqual(h.state.recent, ["a","b"]);
});

test("encoded and bare senders are readable and missing From has a fallback", () => {
  assert.equal(senderName("=?UTF-8?B?5p6X?= =?UTF-8?B?55Cz?= <lin@example.org>"), "林琳 <lin@example.org>");
  assert.equal(senderName("=?iso-8859-1?Q?Andr=E9?= <a@example.org>"), "André <a@example.org>");
  assert.equal(senderName("<a@example.org>"), "a@example.org");
  assert.equal(senderName('"Last, First" <a@example.org>'), "Last, First <a@example.org>");
  assert.equal(senderName(), "未知发件人");
});
