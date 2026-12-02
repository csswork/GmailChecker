import test from "node:test";
import assert from "node:assert/strict";
import { scanApi, gmailApi } from "../extension/api-inbox.js";

const email = "owner@example.test";
function fixture() {
  return {
    profile: async () => ({ emailAddress: email, historyId: "25" }),
    history: async (_cursor, page) => page ? { history: [
      { id: "26", messagesAdded: [{ message: { id: "future" } }] }
    ] } : { history: [{ id: "23", messagesAdded: ["new","gone","new"].map(id => ({ message: { id } })) }], nextPageToken: "h2" },
    list: async page => page ? { messages: [{ id: "new" }, { id: "future" }] } :
      { messages: [{ id: "old" }, { id: "new" }], nextPageToken: "m2", resultSizeEstimate: 99 },
    message: async id => ({ id, payload: { headers: [{ name: "From", value: id }] } })
  };
}
test("first scan counts paged primary results by unique message ID and stays quiet", async () => {
  const { snapshot, arrivals } = await scanApi(fixture(), null, email);
  assert.equal(snapshot.count, "3");
  assert.deepEqual(arrivals, []);
});
test("an empty Gmail messages.list response displays zero unread messages", async t => {
  const fetch = t.mock.method(globalThis, "fetch", async url => {
    if (url.pathname.endsWith("/profile")) return Response.json({ emailAddress: email, historyId: "25" });
    assert.ok(url.pathname.endsWith("/messages"));
    return new Response(null, { status: 204 });
  });
  const { snapshot, arrivals } = await scanApi(gmailApi(async () => "token"), null, email);
  assert.deepEqual(snapshot, { email, cursor: "25", query: "in:inbox category:primary is:unread", count: "0", entries: [] });
  assert.deepEqual(arrivals, []);
  assert.equal(fetch.mock.callCount(), 2);
});
test("invalid Gmail JSON reports a retryable error for the endpoint", async t => {
  t.mock.method(globalThis, "fetch", async () => new Response("", { status: 200 }));
  await assert.rejects(gmailApi(async () => "token").profile(), { message: /Gmail 接口 profile/, status: 502 });
});
test("re-marked unread, removed and post-snapshot messages do not trigger a new-mail alert", async () => {
  const result = await scanApi(fixture(), { cursor: "20" }, email);
  assert.deepEqual(result.arrivals, ["new"]);
  assert.equal(result.next.cursor, "25");
});
test("history expiry rebuilds quietly, cache only reused for same mailbox and cursor", async () => {
  const api = fixture();
  api.history = async () => { throw Object.assign(Error(), { status: 404 }); };
  const { snapshot, next, arrivals } = await scanApi(api, { cursor: "1" }, email);
  assert.deepEqual(arrivals, []);
  api.list = () => assert.fail("already current");
  assert.equal((await scanApi(api, next, email, snapshot)).snapshot, snapshot);
  await assert.rejects(scanApi(api, next, "wrong@example.test"), /不一致/);
});
test("Gmail 401 refreshes once and preview requests exclude bodies and attachments", async t => {
  const attempts = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url.searchParams.get("fields"), "id,internalDate,snippet,payload/headers(name,value)");
    attempts.push(options.headers.Authorization);
    return new Response("{}", { status: attempts.length === 1 ? 401 : 200 });
  });
  await gmailApi(force => force ? "new" : "old").message("test");
  assert.deepEqual(attempts, ["Bearer old","Bearer new"]);
});
