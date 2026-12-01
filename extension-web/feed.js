const gmail = "https://mail.google.com";
const primaryFeed = "feed/atom/" + encodeURIComponent("^sq_ig_i_personal");

export function gmailEntryUrl(href, email) {
  if (!href) return "";
  let alternate;
  try {
    alternate = new URL(href, gmail);
  } catch {
    return "";
  }
  if (alternate.origin !== gmail || alternate.username || alternate.password ||
      !/^\/mail(?:\/u\/\d+)?\/?$/.test(alternate.pathname)) return "";
  for (const name of ["account_id", "authuser"]) {
    if (alternate.searchParams.getAll(name).some(account => account.toLowerCase() !== email)) return "";
  }
  const ids = alternate.searchParams.getAll("message_id");
  if (ids.length !== 1 || !/^[0-9a-f]{10,32}$/i.test(ids[0])) return "";

  // Use only the message ID and the verified account. Drop any unrelated
  // parameters supplied with the feed link.
  const detail = new URL("/mail", gmail);
  detail.search = new URLSearchParams({
    account_id: email, message_id: ids[0], view: "conv", extsrc: "atom"
  });
  return detail.href;
}

export async function readFeed({ email, path }) {
  // A numbered Gmail slot avoids redirects. Always verify the actual account
  // in the feed title, even when Gmail has reassigned this slot after login.
  const accountPath = /^\/mail\/u\/\d+\/$/.test(path) ? path : "/mail/";
  const url = new URL(accountPath + primaryFeed, gmail);
  if (accountPath === "/mail/") url.searchParams.set("authuser", email);
  let response;
  let xml;
  try {
    response = await fetch(url, {
      credentials: "include", cache: "no-store", redirect: "follow",
      signal: AbortSignal.timeout(15000)
    });
    if (response.ok && new URL(response.url).origin === gmail) xml = await response.text();
  } catch {
    throw Error("暂时无法连接 Gmail 订阅。请检查网络，并确认已在此 Chrome 中登录 Gmail。");
  }
  if ((response.ok && xml === undefined) || [401, 403].includes(response.status)) {
    throw Error("Gmail 未授权读取订阅。请确认 Chrome 已登录目标邮箱，再重试。账号不支持订阅时可使用固定标签页提醒。");
  }
  if (!response.ok) throw Error("Gmail 订阅暂不可用（HTTP " + response.status + "），请稍后重试。");
  const finalPath = decodeURIComponent(new URL(response.url).pathname).replace(/\/$/, "");
  if (!finalPath.endsWith("/" + decodeURIComponent(primaryFeed))) {
    throw Error("Gmail 没有返回「主要」分类订阅，请检查当前账号的收件箱分类设置。");
  }
  // All calls are serialized by the worker, including creating and closing this document.
  const documents = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
  if (!documents.length) {
    await chrome.offscreen.createDocument({
      url: "feed.html", reasons: ["DOM_PARSER"], justification: "在本机解析 Gmail 的未读收件箱订阅"
    });
  }
  try {
    const result = await chrome.runtime.sendMessage({ action: "parse-feed", email, xml });
    if (!result?.snapshot) throw Error(result?.issue || "暂时无法解析 Gmail 订阅。");
    return result.snapshot;
  } finally {
    await chrome.offscreen.closeDocument();
  }
}

export function scanFeed(watch, snapshot, checkedAt, fromPage = false) {
  const previous = watch.mode === "feed" && watch.feedScope === "primary" ? watch : null;
  const lastFullCheck = previous?.lastFullCheck ?? previous?.lastCheck;
  // The page may wake the extension before Gmail has published the change.
  // Keep the notification cutoff until the next regular or manual check.
  const cutoff = Math.floor(lastFullCheck / 1000) * 1000;
  const seen = new Set(previous?.seen || []);
  const arrivals = [];
  for (const entry of snapshot.entries) {
    // Old messages can re-enter the feed when marked unread. Gmail timestamps
    // have second precision, and the ID prevents repeats within the same second.
    if (previous && !seen.has(entry.id) && entry.time >= cutoff) {
      arrivals.push(entry.sender);
    }
    seen.delete(entry.id);
    seen.add(entry.id);
  }
  const next = {
    mode: "feed", feedScope: "primary", email: watch.email, path: watch.path,
    lastCheck: checkedAt, lastFullCheck: fromPage && previous ? lastFullCheck : checkedAt, seen: [...seen].slice(-512)
  };
  return { next, arrivals };
}
