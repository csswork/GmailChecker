import test from "node:test";
import assert from "node:assert/strict";
import { scanList } from "../extension/changes.js";
import { readFileSync } from "node:fs";

const now = 1800000000000;
const row = (id, sender = id + "@example.org", count = 1) => ({ id, sender, count, latest: "", time: null });
const list = (rows, view = 0) => ({ email: "owner@example.org", path: "/mail/u/0/", view, rows });

test("the unpacked extension supports web reminders and the local OAuth callback", () => {
  const m = JSON.parse(readFileSync(new URL("../extension/manifest.json", import.meta.url)));
  assert.deepEqual(m.host_permissions, ["https://mail.google.com/*", "https://gmail.googleapis.com/*", "http://localhost/*"]);
  assert.deepEqual(m.externally_connectable.matches, ["http://localhost/*"]);
  assert.deepEqual([...m.permissions].sort(), ["alarms","notifications","offscreen","scripting","sidePanel","storage"]);
  assert.equal(m.oauth2, undefined);
  assert.equal(m.side_panel.default_path, "sidepanel.html");
  // A fixed public key keeps the same extension ID wherever the folder is loaded.
  assert.match(m.key, /^[A-Za-z0-9+/]{300,}={0,2}$/);
});

test("first scan is quiet, detects multiple new senders once, ignores read-state and sorting changes", () => {
  const a = row("a");
  const first = scanList(null, list([a]), now);
  assert.deepEqual(first.arrivals, []);
  const rows = [row("b"), row("c"), {...a, unread: true}];
  const second = scanList(first.next, list(rows), now + 60000);
  assert.deepEqual(second.arrivals, ["b@example.org","c@example.org"]);
  assert.deepEqual(scanList(second.next, list(rows.toReversed())).arrivals, []);
  assert.equal(JSON.stringify(second.next.seen).includes("@example.org"), false);
});

test("recognizes an existing conversation getting a reply but ignores its unchanged rerender", () => {
  const before = scanList(null, list([row("a")]), now);
  const rows = [row("a", "reply@example.org", 2)];
  const newer = scanList(before.next, list(rows), now + 60000);
  assert.deepEqual(newer.arrivals, ["reply@example.org"]);
  assert.deepEqual(scanList(newer.next, list(rows)).arrivals, []);
});

test("accepts first delivery into a confirmed empty inbox", () => {
  const { next } = scanList(null, list([]), now);
  assert.deepEqual(scanList(next, list([row("a")])).arrivals, ["a@example.org"]);
});

test("category changes, newly revealed old rows and old dated mail remain quiet", () => {
  const { next } = scanList(null, list([row("a")]), now);
  assert.deepEqual(scanList(next, list([row("b")], 2)).arrivals, []);
  assert.deepEqual(scanList(next, list([row("a"), row("older")])).arrivals, []);
  assert.deepEqual(scanList(next, list([{...row("old"), time: now - 3600000}, row("a")])).arrivals, []);
});

test("replacing an entire page only reports rows with a verifiably new timestamp", () => {
  const { next } = scanList(null, list([row("old")]), now);
  assert.deepEqual(scanList(next, list([row("uncertain"), {...row("fresh"), time: now + 60000}])).arrivals, ["fresh@example.org"]);
});

test("an account change resets the baseline", () => {
  const {next} = scanList(null, list([]), now);
  assert.deepEqual(scanList(next, {...list([row("a")]), email:"other@example.org"}).arrivals, []);
});
