// Presentation helpers shared by the popup and the side panel. No DOM access at import time.

export const $ = id => document.getElementById(id);

const DAY = 86400000;

function startOfDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

export function formatTime(time, now = new Date()) {
  const date = new Date(time);
  const diff = now - date;
  if (diff >= 0 && diff < 60000) return "刚刚";
  if (diff >= 0 && diff < 3600000) return Math.floor(diff / 60000) + " 分钟前";
  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
  }
  if (startOfDay(now) - startOfDay(date) === DAY) return "昨天";
  return date.toLocaleDateString("zh-CN", {
    year: date.getFullYear() === now.getFullYear() ? undefined : "numeric",
    month: "short", day: "numeric"
  });
}

export function fullTime(time) {
  return new Date(time).toLocaleString("zh-CN", {
    year: "numeric", month: "long", day: "numeric", weekday: "short", hour: "2-digit", minute: "2-digit"
  });
}

export function dayGroup(time, now = new Date()) {
  if (!Number.isFinite(time)) return "更早";
  const days = Math.round((startOfDay(now) - startOfDay(new Date(time))) / DAY);
  if (days <= 0) return "今天";
  if (days === 1) return "昨天";
  if (days < 7) return "本周";
  if (days < 31) return "本月";
  return "更早";
}

export function senderLabel(sender) {
  const value = (sender || "").trim();
  const name = value.replace(/\s*<[^<>\s]+>$/, "").replace(/^"(.*)"$/, "$1").trim();
  return name || value.replace(/^<|>$/g, "") || "未知发件人";
}

export function initial(label) {
  const char = [...(label || "").replace(/^[^\p{L}\p{N}]+/u, "")][0] || "?";
  return char.toUpperCase();
}

export function tone(seed) {
  let hash = 0;
  for (const char of seed || "") hash = (hash * 31 + char.codePointAt(0)) >>> 0;
  return "tone-" + (hash % 8);
}

export function setAvatar(element, sender) {
  const label = senderLabel(sender);
  element.textContent = initial(label);
  element.className = "avatar " + tone(label.toLowerCase());
}

export function plainHtml(html) {
  // Template contents are inert. Render only their text, including no remote images or styles.
  const template = document.createElement("template");
  template.innerHTML = html;
  const content = template.content;
  for (const node of content.querySelectorAll("script,style,template,iframe,object,noscript,svg,[hidden]")) node.remove();
  for (const line of content.querySelectorAll("br,p,div,li,blockquote,tr,h1,h2,h3,h4,hr")) line.after("\n");
  return content.textContent.replace(/\n{3,}/g, "\n\n").trim();
}

export async function mailRequest(action, mail, fields) {
  const sending = action === "send-mail" || action === "send-reply";
  const unavailable = sending ? "未能确认发送结果。请先检查 Gmail 的「已发送邮件」，再决定是否重试。"
    : "后台未响应，请稍后重试。";
  const result = await chrome.runtime.sendMessage({ action, email: mail.email, id: mail.id, ...fields }).catch(() => null);
  if (!result?.ok) throw Error(result?.error || unavailable);
  return result.data;
}

export function inboxUrl(email) {
  return "https://mail.google.com/mail/" + (email ? "?authuser=" + encodeURIComponent(email) : "") + "#inbox";
}
