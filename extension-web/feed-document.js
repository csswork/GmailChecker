import { gmailEntryUrl } from "./feed.js";

// This extension document supplies DOMParser to the service worker.
function parse(xml, expectedEmail) {
  const root = new DOMParser().parseFromString(xml, "application/xml").documentElement;
  if (root.localName !== "feed" || root.namespaceURI !== "http://purl.org/atom/ns#") {
    throw Error("Gmail 没有返回收件箱订阅。请确认已登录，或使用固定标签页模式。");
  }
  const field = (node, name) => node.querySelector(":scope > " + name)?.textContent.trim() || "";
  const addresses = field(root, "title").toLowerCase().match(/[\w.!#$%&'*+/=?^_`{|}~-]+@[\w.-]+\.[\w-]+/g) || [];
  if (addresses.length !== 1 || addresses[0] !== expectedEmail) {
    throw Error("订阅账号与绑定邮箱不一致。请打开目标账号的收件箱，重新绑定。");
  }
  const count = field(root, "fullcount");
  if (!/^\d+$/.test(count)) throw Error("Gmail 订阅缺少未读数，请稍后重试。");
  const clean = (text, limit = 180) => text
    .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\s]+/g, " ")
    .trim()
    .slice(0, limit);
  const entries = [...root.querySelectorAll(":scope > entry")].map(entry => {
    const id = field(entry, "id");
    const time = Date.parse(field(entry, "issued"));
    if (!id || !Number.isFinite(time)) throw Error("Gmail 订阅的邮件记录不完整，请稍后重试。");
    const author = entry.querySelector(":scope > author");
    const name = author && clean(field(author, "name"));
    const address = author && clean(field(author, "email"));
    const sender = name && address && name !== address ? name + " <" + address + ">" : name || address;
    const link = entry.querySelector(':scope > link[rel="alternate"][href], :scope > link:not([rel])[href]');
    return {
      id, time, sender: sender || "未知发件人",
      subject: clean(field(entry, "title"), 240),
      summary: clean(field(entry, "summary"), 280),
      url: gmailEntryUrl(link?.getAttribute("href"), expectedEmail)
    };
  });
  return { count, entries };
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.action !== "parse-feed" || sender.id !== chrome.runtime.id || sender.tab) return;
  try { reply({ snapshot: parse(message.xml, message.email) }); }
  catch (error) { reply({ issue: error.message }); }
});
