import test from "node:test";
import assert from "node:assert/strict";
import { mailDetail, replyMessage } from "../extension-web/mail-content.js";

const encode = (text, encoding = "utf8") => Buffer.from(text, encoding).toString("base64url");
const headers = [
  { name: "Subject", value: "项目进度" },
  { name: "From", value: "Sender <sender@example.test>" },
  { name: "Reply-To", value: '"Doe, Jane" <reply@example.test>' },
  { name: "Message-ID", value: "<original@example.test>" },
  { name: "References", value: "<first@example.test>" }
];

test("mail detail prefers readable text and skips attachments", async () => {
  const payload = { headers, mimeType: "multipart/mixed", parts: [
    { mimeType: "text/plain", filename: "file.txt", body: { data: encode("attachment") } },
    { mimeType: "multipart/alternative", parts: [
      { mimeType: "text/html", body: { data: encode("<p>html alternative</p>") } },
      { mimeType: "text/plain", headers: [{name:"Content-Type",value:"text/plain; charset=iso-8859-1"}], body:{ attachmentId:"body" } }
    ] }
  ] };
  const api = {
    async detail() { return { threadId: "thread", labelIds: ["STARRED", "UNREAD"], payload }; },
    async attachment(id, attachmentId) {
      assert.equal(id, "abc");
      assert.equal(attachmentId, "body");
      return { data: encode("André", "latin1") };
    }
  };
  assert.deepEqual(await mailDetail(api, "abc"), {
    id: "abc", subject: "项目进度", from: "Sender <sender@example.test>",
    replyTo: "reply@example.test", body: "André", html: false, starred: true, unread: true
  });
});

test("reply encodes UTF-8 and keeps the original Gmail thread and verified recipient", () => {
  const original = { threadId: "thread", payload: { headers } };
  const sent = replyMessage("me@example.test", original, "reply@example.test", "你好\n第二行");
  assert.equal(sent.threadId, "thread");
  const mime = Buffer.from(sent.raw, "base64url").toString();
  assert.match(mime, /^From: me@example\.test\r\nTo: reply@example\.test\r\n/);
  assert.match(mime, /Subject: =\?UTF-8\?B\?/);
  assert.match(mime, /In-Reply-To: <original@example\.test>\r\nReferences: <first@example\.test>\r\n <original@example\.test>/);
  assert.equal(Buffer.from(mime.split("\r\n\r\n")[1], "base64").toString(), "你好\r\n第二行");
  assert.throws(() => replyMessage("me@example.test", original, "wrong@example.test", "Hello"), /无法核对/);
  const injected = { threadId: "thread", payload: { headers: headers.map(h => h.name === "Reply-To"
    ? { ...h, value: "reply@example.test\r\nBcc: other@example.test" } : h) } };
  assert.throws(() => replyMessage("me@example.test", injected, "reply@example.test", "Hello"), /无法核对/);
});
