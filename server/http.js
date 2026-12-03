import { createServer } from "node:http";
import { fail } from "./google.js";
import { publicPage, publicPageStyle } from "./public-pages.js";

const finishScript = `history.replaceState(null, "", "/oauth/callback");
const { extension, challenge, ticket } = document.body.dataset;
const show = (state, title, text) => {
  document.body.dataset.state = state;
  document.querySelector("h1").textContent = title;
  document.querySelector("[role=status]").textContent = text;
};
try {
  const reply = await chrome.runtime.sendMessage(extension, { action: "oauth-finish", challenge, ticket });
  if (reply?.ok) show("success", "Gmail 已连接", "此页即将自动关闭。");
  else show("error", "连接未完成", reply?.error || "请在扩展里重试。");
} catch {
  show("error", "未能连接扩展", "请在发起连接的 Chrome 个人资料中重试。");
}`;

const pageStyle = `:root {
  color-scheme: light dark;
  --canvas: #f5f3f1; --surface: #fff; --text: #1f1b1a; --muted: #645c59; --faint: #978d89; --line: #e9e3df;
  --ok: #188038; --ok-soft: #e6f4ea; --error: #b3261e; --error-soft: #fdecea; --pending: #d93025;
  font: 14px/1.55 system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif;
}
@media (prefers-color-scheme: dark) {
  :root { --canvas: #141211; --surface: #1e1b1a; --text: #f3eeec; --muted: #bdb3af; --faint: #8c8380; --line: #322d2c;
    --ok: #6dd58c; --ok-soft: #1d3324; --error: #ff9086; --error-soft: #3a2220; --pending: #f2665a; }
}
* { box-sizing: border-box; }
body {
  margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px;
  background: radial-gradient(1200px 500px at 50% -10%, rgb(217 48 37 / .08), transparent 70%), var(--canvas);
  color: var(--text); -webkit-font-smoothing: antialiased;
}
.card {
  width: min(100%, 380px); padding: 36px 32px 28px; border: 1px solid var(--line); border-radius: 20px;
  background: var(--surface); text-align: center;
  box-shadow: 0 1px 3px rgb(40 24 20 / .06), 0 18px 40px -18px rgb(40 24 20 / .25);
  animation: rise .35s cubic-bezier(.2, .7, .2, 1);
}
.mark { position: relative; width: 72px; height: 72px; margin: 0 auto 18px; }
.mark svg { width: 72px; height: 72px; display: block; }
.badge {
  position: absolute; right: -6px; bottom: -6px; width: 30px; height: 30px; border-radius: 50%;
  display: grid; place-items: center; background: var(--surface); box-shadow: 0 0 0 3px var(--surface);
  font: 700 15px/1 system-ui, sans-serif;
}
[data-state=pending] .badge::before {
  content: ""; width: 20px; height: 20px; border-radius: 50%;
  border: 2.5px solid var(--line); border-top-color: var(--pending); animation: spin .8s linear infinite;
}
[data-state=success] .badge { background: var(--ok-soft); color: var(--ok); }
[data-state=success] .badge::before { content: "✓"; }
[data-state=error] .badge { background: var(--error-soft); color: var(--error); }
[data-state=error] .badge::before { content: "!"; }
h1 { margin: 0 0 6px; font-size: 20px; font-weight: 750; letter-spacing: -.01em; }
[data-state=error] h1 { color: var(--error); }
p { margin: 0; color: var(--muted); overflow-wrap: anywhere; }
.hint { margin-top: 22px; padding-top: 16px; border-top: 1px solid var(--line); color: var(--faint); font-size: 12px; }
@keyframes spin { to { transform: rotate(360deg); } }
@keyframes rise { from { opacity: 0; transform: translateY(6px); } }
@media (prefers-reduced-motion: reduce) { * { animation: none !important; } }
`;

const envelope = '<svg viewBox="0 0 72 72" aria-hidden="true"><rect x="4" y="12" width="64" height="48" rx="10" fill="#e8453c"/>' +
  '<path d="M4 22l32 20 32-20" fill="none" stroke="#fff" stroke-width="5" stroke-linejoin="round"/></svg>';
const escapeHtml = text => String(text).replace(/[&<>"']/g, char => "&#" + char.charCodeAt(0) + ";");

// Status page for the OAuth callback. Styles come from a same-origin file because the CSP forbids inline styles.
function statusPage(state, title, text, data = {}) {
  const attributes = Object.entries(data).map(([key, value]) => " data-" + key + '="' + escapeHtml(value) + '"').join("");
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1"><title>GmailChecker · 连接 Gmail</title>' +
    '<link rel="stylesheet" href="/oauth/page.css"></head>' +
    '<body data-state="' + state + '"' + attributes + '><main class="card"><div class="mark">' + envelope +
    '<span class="badge" aria-hidden="true"></span></div><h1>' + escapeHtml(title) + '</h1>' +
    '<p role="status">' + escapeHtml(text) + '</p><p class="hint">GmailChecker · Gmail 收件提醒</p></main>' +
    (state === "pending" ? '<script type="module" src="/oauth/finish.js"></script>' : "") + "</body></html>";
}

async function jsonBody(req) {
  if (req.headers["content-type"]?.split(";")[0] !== "application/json") throw fail(415, "需要 JSON。");
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 32768) throw fail(413, "请求过大。");
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString()); }
  catch { throw fail(400, "JSON 无效。"); }
}

export function createHttp(config, broker) {
  const cookie = config.origin.startsWith("https:") ? "__Host-gmail-flow" : "gmail-flow";
  const flags = "; Path=/; HttpOnly; SameSite=Lax" + (cookie.startsWith("__Host-") ? "; Secure" : "");
  return createServer(async (req, res) => {
    const bearer = req.headers.authorization?.match(/^Bearer (\S+)$/)?.[1];
    const reply = (code, data) => {
      res.writeHead(code, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(data));
    };
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    try {
      const url = new URL(req.url, config.origin);
      if (req.method === "GET") {
        const about = publicPage(url.pathname, { acceptLanguage: req.headers["accept-language"], lang: url.searchParams.get("lang") });
        if (about) {
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Content-Language": about.lang === "zh" ? "zh-CN" : "en", Vary: "Accept-Language" });
          return res.end(about.html);
        }
        if (url.pathname === "/about.css") {
          res.writeHead(200, { "Content-Type": "text/css; charset=utf-8" });
          return res.end(publicPageStyle);
        }
        if (url.pathname === "/oauth/start") {
          const flow = broker.start(url.searchParams.get("challenge"), url.searchParams.get("access") === "modify");
          res.writeHead(302, { Location: flow.location, "Set-Cookie": cookie + "=" + flow.cookie + "; Max-Age=600" + flags });
          return res.end();
        }
        if (url.pathname === "/oauth/callback") {
          const cookies = (req.headers.cookie || "").split(/;\s*/);
          const flow = cookies.find(value => value.startsWith(cookie + "="))?.slice(cookie.length + 1);
          res.setHeader("Set-Cookie", cookie + "=; Max-Age=0" + flags);
          if (url.searchParams.has("error")) {
            res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
            return res.end(statusPage("error", "授权未完成", "可以关闭此页，然后在扩展中重试。"));
          }
          let issued;
          try {
            issued = broker.callback(flow, url.searchParams.get("state"), url.searchParams.get("code"));
          } catch (error) {
            res.writeHead(error.status || 503, { "Content-Type": "text/html; charset=utf-8" });
            return res.end(statusPage("error", "连接未完成", error.status ? error.message : "服务暂不可用，请稍后在扩展中重试。"));
          }
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
          return res.end(statusPage("pending", "正在连接 Gmail", "正在把授权交给扩展…",
            { extension: config.extensionId, challenge: issued.challenge, ticket: issued.ticket }));
        }
        if (url.pathname === "/oauth/page.css") {
          res.writeHead(200, { "Content-Type": "text/css; charset=utf-8" });
          return res.end(pageStyle);
        }
        if (url.pathname === "/oauth/finish.js") {
          res.writeHead(200, { "Content-Type": "text/javascript" });
          return res.end(finishScript);
        }
        if (url.pathname === "/settings") return reply(200, { pushKey: config.vapidPublic || null, mailActions: true });
      }
      if (req.method === "POST") {
        if (url.pathname === "/pubsub") {
          await broker.push(bearer, await jsonBody(req));
          return reply(200, {});
        }
        if (req.headers.origin && req.headers.origin !== "chrome-extension://" + config.extensionId) throw fail(403, "来源无效。");
        const body = await jsonBody(req);
        if (url.pathname === "/exchange") return reply(200, await broker.exchange(body, bearer));
        if (url.pathname === "/token") return reply(200, await broker.access(bearer));
        if (url.pathname === "/subscribe") return reply(200, await broker.subscribe(bearer, body));
        if (url.pathname === "/disconnect") { await broker.disconnect(bearer); return reply(200, {}); }
      }
      reply(404, { error: "资源不存在。" });
    } catch (error) {
      reply(error.status || 503, { error: error.status ? error.message : "服务暂不可用，请稍后重试。" });
    }
  });
}
