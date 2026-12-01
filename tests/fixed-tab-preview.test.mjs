import test from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { readInbox } from "../extension-web/inbox.js";

const email = "owner@example.org";
const node = (props = {}) => ({ getClientRects: () => [{}], ...props });

function inboxRow({ id, unread = true, visible = true, subject = "", summary = "" }) {
  const contact = { getAttribute: field => ({ email: "sender@example.org", name: "Sender" })[field] };
  const senderCell = { querySelectorAll: () => [contact], querySelector: () => null };
  const children = {
    ".yW": senderCell,
    ".bog": { textContent: subject },
    ".y2": { textContent: summary }
  };
  return node({
    dataset: { legacyThreadId: id },
    getClientRects: () => visible ? [{}] : [],
    matches: selector => selector === ".zE" ? unread : true,
    querySelector: selector => children[selector] || null
  });
}

function readFromRows(rows, expectedEmail = email) {
  const main = node({
    getAttribute: () => null,
    querySelectorAll: selector => selector === "tr.zA" ? rows : []
  });
  return runInNewContext("(" + readInbox.toString() + ")(expectedEmail)", {
    expectedEmail,
    URL,
    location: new URL("https://mail.google.com/mail/u/2/#inbox"),
    navigator: { onLine: true },
    document: {
      title: "Inbox (3) - " + email + " - Gmail",
      querySelector: () => null,
      querySelectorAll: () => [main]
    },
    getComputedStyle: () => ({ visibility: "visible" })
  });
}

test("only visible unread Gmail threads with valid links enter the fixed-tab preview", () => {
  const id = "19cfaceb12345678";
  const result = readFromRows([
    inboxRow({ id, subject: "  Test <subject>  ", summary: " — Details\u202E" }),
    inboxRow({ id: "abcd", unread: false }),
    inboxRow({ id: "deadbeef", visible: false }),
    inboxRow({ id: "https://example.org" })
  ]);
  assert.equal(result.rows.length, 3);
  assert.equal(result.preview.length, 1);
  assert.deepEqual({ ...result.preview[0] }, {
    id,
    sender: "Sender <sender@example.org>",
    subject: "Test <subject>",
    summary: "Details",
    url: "https://mail.google.com/mail/?authuser=owner%40example.org#inbox/" + id,
    time: null
  });
  assert.equal(readFromRows([], "other@example.org").preview, undefined);
});

test("fixed-tab preview is limited without truncating the notification scan", () => {
  const rows = Array.from({ length: 22 }, (_, index) => inboxRow({ id: (index + 256).toString(16) }));
  const result = readFromRows(rows);
  assert.equal(result.rows.length, 22);
  assert.equal(result.preview.length, 20);
  assert.equal(result.preview[0].subject, "（无主题）");
});
