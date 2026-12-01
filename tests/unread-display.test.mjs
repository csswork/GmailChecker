import test from "node:test";
import assert from "node:assert/strict";
import { pageReads, unreadDisplay } from "../extension-web/unread-display.js";

const id = "18f48ac275567e98";
const otherId = "18f48ac275567e99";
const entry = messageId => ({ url: "https://mail.google.com/mail?message_id=" + messageId });
const snapshot = { entries: [entry(id), entry(otherId)], count: "31" };

test("reading an exact message updates both the preview and the full count against a stale feed", () => {
  const reads = pageReads({}, { readIds: [id.toUpperCase(), id, "1234567890", "invalid"] }, 2000);
  const immediate = unreadDisplay(snapshot, reads, 2010);
  assert.deepEqual(immediate.snapshot.entries, [entry(otherId)]);
  assert.equal(immediate.snapshot.count, "30");
  assert.equal(unreadDisplay(snapshot, reads, 3200, 2100).snapshot.count, "30");
  assert.equal(unreadDisplay({ ...snapshot, entries: [entry(id), entry(id)] }, reads, 2100).snapshot.count, "30");
});

test("a request started before the read cannot confirm it, and an updated feed is not decremented twice", () => {
  const reads = pageReads({}, { readIds: [id] }, 2000);
  const caughtUp = { entries: [entry(otherId)], count: "30" };
  const concurrent = unreadDisplay(caughtUp, reads, 3000, 1000);
  assert.equal(concurrent.reads[id], 2000);
  assert.equal(concurrent.snapshot.count, "30");
  const settled = unreadDisplay(caughtUp, concurrent.reads, 3200, 3100);
  assert.deepEqual(settled.reads, {});
  assert.equal(settled.snapshot.count, "30");
});

test("marking a message unread again removes the local suppression, and old suppressions expire", () => {
  const reads = pageReads({}, { readIds: [id] }, 2000);
  const revoked = pageReads(reads, { unreadIds: [id] }, 2500);
  assert.deepEqual(unreadDisplay(snapshot, revoked, 3000).snapshot, snapshot);
  assert.deepEqual(unreadDisplay(snapshot, reads, 302000).snapshot, snapshot);
});
