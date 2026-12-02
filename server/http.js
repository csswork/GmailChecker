import { createServer } from "node:http";
import { fail } from "./google.js";

const finishScript = `history.replaceState(null, "", "/oauth/callback");
const { extension, challenge, ticket } = document.body.dataset;
const status = document.querySelector("p");
try {
  const reply = await chrome.runtime.sendMessage(extension, { action: "oauth-finish", challenge, ticket });
  status.textContent = reply?.ok ? "Gmail 已连接，可以关闭此页。" :
    (reply?.error || "连接未完成，请在扩展里重试。");
} catch {
  status.textContent = "未能连接扩展，请在发起连接的 Chrome 个人资料中重试。";
}`;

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
    res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    try {
      const url = new URL(req.url, config.origin);
      if (req.method === "GET") {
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
            res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
            return res.end("授权未完成，可关闭此页并在扩展中重试。");
          }
          const { ticket, challenge } = broker.callback(flow, url.searchParams.get("state"), url.searchParams.get("code"));
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
          return res.end(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>GmailChecker</title><body data-extension="${config.extensionId}" data-challenge="${challenge}" data-ticket="${ticket}"><p>正在连接 Gmail…</p><script type="module" src="/oauth/finish.js"></script></body></html>`);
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
