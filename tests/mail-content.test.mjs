import test from "node:test";
import assert from "node:assert/strict";
import { mailDetail, newMessage, replyMessage } from "../extension-web/mail-content.js";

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

test("mail detail prefers Gmail's UTF-8 bytes when the MIME header retains GB2312", async () => {
  const text = "收到。\n发件人：测试\n发送时间：2026年12月2日\n收件人：测试\n主题：项目进度";
  for (const mimeType of ["text/plain", "text/html"]) {
    const body = mimeType === "text/html" ? "<p>" + text + "</p>" : text;
    const payload = {
      mimeType, headers: [{ name: "Content-Type", value: mimeType + '; charset="gb2312"' }],
      body: { data: encode(body) }
    };
    const detail = await mailDetail({ detail: async () => ({ payload }) }, "abc");
    assert.equal(detail.body, body);
  }
});

test("mail detail still uses the declared charset for unconverted legacy text", async () => {
  for (const [charset, hex, text] of [
    ["gb18030", "b7a2bcfec8cb", "发件人"],
    ["utf-16le", "41002d4e", "A中"],
    ["iso-2022-jp", "1b2442467c4b5c386c1b2842", "日本語"]
  ]) {
    const payload = {
      mimeType: "text/plain", headers: [{ name: "Content-Type", value: "text/plain; charset=" + charset }],
      body: { data: encode(hex, "hex") }
    };
    const detail = await mailDetail({ detail: async () => ({ payload }) }, "abc");
    assert.equal(detail.body, text);
  }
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

test("new mail folds multiple recipients and encodes a fresh UTF-8 message", () => {
  const subject = "项目进度与后续安排".repeat(5);
  const sent = newMessage("me@example.test", "alice+work@example.test, bob@example.test", subject, "你好\r第二行");
  assert.deepEqual(Object.keys(sent), ["raw"]);
  const [headers, body] = Buffer.from(sent.raw, "base64url").toString().split("\r\n\r\n");
  assert.match(headers, /^From: me@example\.test\r\nTo: alice\+work@example\.test,\r\n bob@example\.test\r\n/);
  assert.doesNotMatch(headers, /In-Reply-To:|References:/);
  const words = [...headers.matchAll(/=\?UTF-8\?B\?([^?]+)\?=/g)];
  assert.ok(words.length > 1 && words.every(([word]) => word.length <= 75));
  assert.equal(words.map(([, value]) => Buffer.from(value, "base64").toString()).join(""), subject);
  assert.equal(Buffer.from(body, "base64").toString(), "你好\r\n第二行");
});

test("new mail rejects malformed recipients and injected headers", () => {
  const compose = (to, subject = "Subject", text = "Message") => newMessage("me@example.test", to, subject, text);
  for (const to of ["", "alice@example.test,", "alice..b@example.test", "alice@-example.test",
    "alice@example.test\r\nBcc: person@example.test"]) {
    assert.throws(() => compose(to), /收件人/);
  }
  assert.throws(() => compose("alice@example.test", "Subject\r\nBcc: person@example.test"), /主题/);
  assert.throws(() => compose("alice@example.test", "Subject", "  "), /正文/);
});
