import { senderName } from "./sync.js";

const encoder = new TextEncoder();
const utf8 = new TextDecoder();
const strictUtf8 = new TextDecoder("utf-8", { fatal: true });
const messageId = /^<[\x21-\x3b\x3d\x3f-\x7e]{1,500}>$/;
const mailbox = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~.-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;

export function header(part, name) {
  return part?.headers?.find(item => item.name.toLowerCase() === name)?.value || "";
}

function decodeBody(data, type) {
  const bytes = Uint8Array.from(atob(data.replaceAll("-", "+").replaceAll("_", "/")), code => code.charCodeAt(0));
  const charset = type.match(/\bcharset\s*=\s*"?([^;"\s]+)/i)?.[1];
  let declared;
  if (charset) {
    try { declared = new TextDecoder(charset); }
    catch { /* Fall back when the sender's charset label is unknown. */ }
  }
  // NUL and escape sequences can also be valid UTF-8, so keep these legacy encodings when marked.
  if ((declared?.encoding.startsWith("utf-16") && bytes.includes(0)) ||
      (declared?.encoding === "iso-2022-jp" && bytes.includes(0x1b))) return declared.decode(bytes);

  // Gmail's parsed body can contain UTF-8 bytes while Content-Type retains the sender's charset.
  try { return strictUtf8.decode(bytes); }
  catch { return (declared || utf8).decode(bytes); }
}

function findBodies(part, bodies) {
  if (!part || part.filename || /^attachment\b/i.test(header(part, "content-disposition"))) return;
  if (part.mimeType === "text/plain" || part.mimeType === "text/html") bodies.push(part);
  for (const child of part.parts || []) findBodies(child, bodies);
}

function replyAddress(part) {
  const value = (header(part, "reply-to") || header(part, "from")).trim();
  if (/[\r\n]/.test(value)) return "";
  const angle = value.match(/^(.*?)<([^<>]+)>$/);
  if (angle && /[<>,;@]/.test(angle[1].replace(/"(?:[^"\\]|\\.)*"/g, ""))) return "";
  const address = (angle ? angle[2] : value).trim();
  return mailbox.test(address) ? address : "";
}

function canReply(message) {
  return Boolean(message.threadId && messageId.test(header(message.payload, "message-id")));
}

export async function mailDetail(api, id) {
  const message = await api.detail(id);
  const labels = new Set(message.labelIds);
  const bodies = [];
  findBodies(message.payload, bodies);
  for (const mimeType of ["text/plain", "text/html"]) {
    const matches = bodies.filter(part => part.mimeType === mimeType);
    const chunks = [];
    for (const { body, headers } of matches) {
      if (!body) continue;
      const data = body.data || (body.attachmentId && (await api.attachment(id, body.attachmentId)).data);
      if (data) chunks.push(decodeBody(data, header({ headers }, "content-type")));
    }
    const body = chunks.join("\n\n").trim();
    if (body) return { ...mailSummary(message, id, labels), body, html: mimeType === "text/html" };
  }
  return { ...mailSummary(message, id, labels), body: "", html: false };
}

function mailSummary(message, id, labels) {
  return {
    id, subject: header(message.payload, "subject"),
    from: senderName(header(message.payload, "from")),
    replyTo: canReply(message) ? replyAddress(message.payload) : "",
    starred: labels.has("STARRED"), unread: labels.has("UNREAD")
  };
}

function base64(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}

function subjectHeader(subject, preserveEncodedWords) {
  const plain = subject.replace(/[\r\n\u0000-\u001f\u007f]+/g, " ").trim();
  if (/^[\x20-\x7e]{0,75}$/.test(plain) && (preserveEncodedWords || !plain.includes("=?"))) return plain;
  if (preserveEncodedWords && /^(?:=\?[^\s]+\?=\s*)+$/.test(plain) && plain.split(/\s+/).every(word => word.length <= 75)) {
    return plain.split(/\s+/).join("\r\n ");
  }
  const words = [];
  let bytes = [];
  for (const char of plain) {
    const encoded = encoder.encode(char);
    if (bytes.length + encoded.length > 42) {
      words.push("=?UTF-8?B?" + base64(Uint8Array.from(bytes)) + "?=");
      bytes = [];
    }
    bytes.push(...encoded);
  }
  if (bytes.length) words.push("=?UTF-8?B?" + base64(Uint8Array.from(bytes)) + "?=");
  return words.join("\r\n ");
}

function encodeMessage(headers, text) {
  const body = base64(encoder.encode(text.replace(/\r\n|[\r\n]/g, "\r\n"))).match(/.{1,76}/g).join("\r\n");
  const mime = [
    ...headers, "MIME-Version: 1.0", "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64",
    "", body, ""
  ].join("\r\n");
  return base64(encoder.encode(mime)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export function newMessage(email, to, subject, text) {
  if (!mailbox.test(email)) throw Error("发件账号无效。");
  if (typeof to !== "string" || to.length > 4000 || /[\r\n]/.test(to)) throw Error("收件人地址无效。");
  const recipients = to.split(",").map(value => value.trim());
  for (const address of recipients) {
    const [name, domain = ""] = address.split("@");
    if (!mailbox.test(address) || address.length > 254 || name.length > 64 ||
        name.startsWith(".") || name.endsWith(".") || name.includes("..") ||
        domain.split(".").some(label => label.length > 63 || label.startsWith("-") || label.endsWith("-"))) {
      throw Error("请输入有效的收件人地址，多个地址用英文逗号分隔。");
    }
  }
  if (typeof subject !== "string" || !subject.trim() || subject.length > 500 || /[\x00-\x1f\x7f]/.test(subject)) {
    throw Error("请输入有效的邮件主题，最多 500 字符。");
  }
  if (typeof text !== "string" || !text.trim() || text.length > 20000) {
    throw Error("请填写邮件正文，最多 20,000 字符。");
  }
  const headers = [
    "From: " + email, "To: " + recipients.join(",\r\n "), "Subject: " + subjectHeader(subject, false),
    "Date: " + new Date().toUTCString().replace(/GMT$/, "+0000")
  ];
  return { raw: encodeMessage(headers, text) };
}

export function replyMessage(email, original, expectedRecipient, text) {
  if (typeof text !== "string" || !text.trim() || text.length > 20000) {
    throw Error("请填写回复正文，最多 20,000 字符。");
  }
  const recipient = replyAddress(original.payload);
  if (!canReply(original) || !recipient || !mailbox.test(email) || recipient !== expectedRecipient) {
    throw Error("无法核对回复地址或邮件会话。请在 Gmail 网页中回复。");
  }
  const parent = header(original.payload, "message-id");
  const references = (header(original.payload, "references").match(/<[^<>\s]+>/g) || [])
    .filter(id => id !== parent && id.length < 200 && messageId.test(id)).slice(-15);
  const headers = [
    "From: " + email, "To: " + recipient, "Subject: " + subjectHeader(header(original.payload, "subject"), true),
    "In-Reply-To: " + parent, "References: " + [...references, parent].join("\r\n "),
  ];
  return { raw: encodeMessage(headers, text), threadId: original.threadId };
}
