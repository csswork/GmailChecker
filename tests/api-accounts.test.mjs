import test from "node:test";
import assert from "node:assert/strict";
import { accessKey, accountKey, previewKey, readApiAccounts, migrateApiState } from "../extension-web/api-accounts.js";

function storage(values) {
  return {
    async get(keys) { return Object.fromEntries([keys].flat().filter(key => Object.hasOwn(values, key)).map(key => [key, values[key]])); },
    async set(update) { Object.assign(values, update); },
    async remove(keys) { for (const key of [keys].flat()) delete values[key]; }
  };
}

test("upgrading an older installation preserves its connection, cursor and notification scope", async t => {
  const email = "old@example.test", key = "legacy-installation";
  const watch = { email, mode: "api", cursor: "21" };
  const mailbox = { email, cursor: "20", recent: ["recent"] };
  const pending = { id: "inbox-old" };
  const unreadPreview = { email, cursor: "21", count: "3" };
  const apiAccess = { key, token: "test" };
  const local = { apiBinding: { email, key }, watch, mailbox, pending, issue: "retry", pushReady: true };
  const session = { unreadPreview, apiAccess };
  globalThis.chrome = { storage: { local: storage(local), session: storage(session) } };
  t.after(() => { delete globalThis.chrome; });

  await migrateApiState();
  await migrateApiState();
  const accounts = await readApiAccounts();
  assert.equal(accounts.length, 1);
  assert.deepEqual(accounts[0], { email, key, watch, mailbox, pending, issue: "retry", pushReady: true,
    pushRetry: undefined, retry: undefined, needsAuth: undefined });
  assert.equal(local.legacyNotificationEmail, email);
  assert.equal(local.watch, undefined);
  assert.equal(local.apiBinding, undefined);
  assert.equal(local[accountKey(email)], accounts[0]);
  assert.deepEqual(session[previewKey(email)], unreadPreview);
  assert.deepEqual(session[accessKey(email)], apiAccess);
});
