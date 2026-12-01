import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { fail, scope } from "./google.js";

const random = () => randomBytes(32).toString("base64url");
const digest = text => createHash("sha256").update(text).digest("base64url");
const secretPattern = /^[\w-]{43}$/;
function secret(text) {
  if (typeof text !== "string" || !secretPattern.test(text)) throw fail(400, "无效的连接凭据。");
  return text;
}

export function createBroker(config, google, sendPush) {
  const db = new DatabaseSync(config.database);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS accounts(email TEXT PRIMARY KEY, refresh TEXT, renew INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS installs(id TEXT PRIMARY KEY, email TEXT REFERENCES accounts(email), subscription TEXT);
    CREATE INDEX IF NOT EXISTS bound_email ON installs(email);`);
  const sql = (query, ...params) => db.prepare(query).run(...params);
  const one = (query, ...params) => db.prepare(query).get(...params);
  const all = (query, ...params) => db.prepare(query).all(...params);
  const locks = new Map();
  async function serialize(email, operation) {
    const current = (locks.get(email) || Promise.resolve()).catch(() => {}).then(operation);
    locks.set(email, current);
    try { return await current; } finally { if (locks.get(email) === current) locks.delete(email); }
  }
  function seal(kind, value) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", config.key, iv);
    cipher.setAAD(Buffer.from(kind));
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64url");
  }
  function open(kind, value) {
    try {
      const raw = Buffer.from(value, "base64url");
      const cipher = createDecipheriv("aes-256-gcm", config.key, raw.subarray(0, 12));
      cipher.setAAD(Buffer.from(kind));
      cipher.setAuthTag(raw.subarray(12, 28));
      const data = JSON.parse(Buffer.concat([cipher.update(raw.subarray(28)), cipher.final()]));
      if (data.expires && data.expires <= Date.now()) throw Error();
      return data;
    } catch { throw fail(400, "连接请求已过期，请重新连接。"); }
  }
  function installation(bearer) {
    const id = digest(secret(bearer));
    const row = one("SELECT * FROM installs WHERE id=?", id);
    if (!row) throw fail(401, "连接已结束，请重新连接 Gmail。");
    return row;
  }
  async function refreshAccess(email) {
    const account = one("SELECT refresh FROM accounts WHERE email=?", email);
    if (!account?.refresh) throw fail(401, "请重新连接 Gmail。");
    try {
      const tokens = await google.refresh(open("refresh", account.refresh));
      if (tokens.refresh_token) sql("UPDATE accounts SET refresh=? WHERE email=?", seal("refresh", tokens.refresh_token), email);
      return tokens;
    } catch (error) {
      if (error.status === 401) sql("UPDATE accounts SET refresh=NULL WHERE email=?", email);
      throw error;
    }
  }
  function transaction(operation) {
    db.exec("BEGIN");
    try { operation(); db.exec("COMMIT"); } catch (error) { db.exec("ROLLBACK"); throw error; }
  }
  async function ensureWatch(email) {
    const account = one("SELECT renew FROM accounts WHERE email=?", email);
    if (!account || account.renew > Date.now()) return;
    const token = await refreshAccess(email);
    const { expiration } = await google.watch(token.access_token);
    const renew = Math.min(Date.now() + 86400000, Number(expiration) - 3600000);
    if (!Number.isFinite(renew) || renew <= Date.now()) throw fail(503, "Gmail 监听尚未就绪。");
    sql("UPDATE accounts SET renew=? WHERE email=?", renew, email);
  }
  return {
    start(challenge) {
      secret(challenge);
      const state = random(), verifier = random();
      const cookie = seal("flow", { state, verifier, challenge, expires: Date.now() + 600000 });
      return { cookie, location: google.authorize(state, digest(verifier)) };
    },
    callback(cookie, state, code) {
      const flow = open("flow", cookie);
      if (flow.state !== state || !code) throw fail(400, "授权已取消或请求无效。");
      return { challenge: flow.challenge, ticket: seal("ticket", { ...flow, code }) };
    },
    async exchange({ ticket, verifier, expectedEmail }, bearer) {
      const id = digest(secret(bearer));
      const flow = open("ticket", ticket);
      if (flow.challenge !== digest(secret(verifier))) throw fail(400, "本次授权来自另一个安装。");
      const tokens = await google.exchange(flow.code, flow.verifier);
      if (!tokens.scope?.split(" ").includes(scope)) throw fail(403, "请授予所需的 Gmail 只读权限。");
      const { emailAddress } = await google.profile(tokens.access_token);
      const email = emailAddress.toLowerCase();
      return serialize(email, () => {
        const previous = one("SELECT email FROM installs WHERE id=?", id);
        if ((previous && previous.email !== email) || (expectedEmail && expectedEmail.toLowerCase() !== email)) {
          throw fail(409, "请选择已绑定的邮箱。");
        }
        const refresh = tokens.refresh_token ? seal("refresh", tokens.refresh_token) :
          one("SELECT refresh FROM accounts WHERE email=?", email)?.refresh;
        if (!refresh) throw fail(401, "Google 没有授予离线访问，请重新连接。");
        transaction(() => {
          sql("INSERT INTO accounts(email,refresh) VALUES(?,?) ON CONFLICT(email) DO UPDATE SET refresh=excluded.refresh, renew=CASE WHEN accounts.refresh IS NULL THEN 0 ELSE accounts.renew END", email, refresh);
          sql("INSERT OR IGNORE INTO installs(id,email) VALUES(?,?)", id, email);
        });
        return { email };
      });
    },
    async access(bearer) {
      const { email } = installation(bearer);
      return serialize(email, async () => {
        installation(bearer);
        const token = await refreshAccess(email);
        return { accessToken: token.access_token, expiresIn: token.expires_in, email };
      });
    },
    async disconnect(bearer) {
      const id = digest(secret(bearer));
      const row = one("SELECT email FROM installs WHERE id=?", id);
      if (!row) return;
      await serialize(row.email, async () => {
        const { email } = row;
        if (!one("SELECT 1 FROM installs WHERE id=?", id)) return;
        const { n } = one("SELECT COUNT(*) AS n FROM installs WHERE email=?", email);
        if (n === 1) {
          const account = one("SELECT refresh FROM accounts WHERE email=?", email);
          if (account?.refresh) await google.revoke(open("refresh", account.refresh));
        }
        transaction(() => {
          sql("DELETE FROM installs WHERE id=?", id);
          sql("DELETE FROM accounts WHERE email=? AND NOT EXISTS(SELECT 1 FROM installs WHERE email=?)", email, email);
        });
      });
    },
    async subscribe(bearer, subscription) {
      const { id, email } = installation(bearer);
      if (!config.topic) return { enabled: false };
      if (!subscription || typeof subscription.endpoint !== "string" ||
          !/^https:\/\/fcm\.googleapis\.com\/(?:fcm\/send|wp)\/[\w:-]+$/.test(subscription.endpoint) ||
          !/^[\w-]{87}$/.test(subscription.keys?.p256dh) || !/^[\w-]{22}$/.test(subscription.keys?.auth)) {
        throw fail(400, "Chrome 推送订阅无效。");
      }
      return serialize(email, async () => {
        installation(bearer);
        await ensureWatch(email);
        sql("UPDATE installs SET subscription=? WHERE id=?", JSON.stringify({ endpoint: subscription.endpoint, keys: {
          p256dh: subscription.keys.p256dh, auth: subscription.keys.auth } }), id);
        return { enabled: true };
      });
    },
    async renew() {
      if (!config.topic) return;
      const rows = all("SELECT DISTINCT accounts.email FROM accounts JOIN installs USING(email) WHERE refresh IS NOT NULL AND subscription IS NOT NULL AND renew<=?", Date.now());
      for (const { email } of rows) {
        try { await serialize(email, () => ensureWatch(email)); }
        catch { console.warn("Gmail watch renewal deferred"); }
      }
    },
    async push(bearer, envelope) {
      if (!config.topic) throw fail(404, "推送未启用。");
      await google.verifyPush(bearer);
      if (envelope.subscription !== config.subscription) throw fail(403, "订阅不匹配。");
      let notice;
      try { notice = JSON.parse(Buffer.from(envelope.message.data, "base64").toString()); }
      catch { throw fail(400, "无效的 Pub/Sub 消息。"); }
      if (typeof notice.emailAddress !== "string" || !/^\d+$/.test(notice.historyId)) throw fail(400, "无效的邮箱通知。");
      const rows = all("SELECT id,subscription FROM installs WHERE email=? AND subscription IS NOT NULL", notice.emailAddress.toLowerCase());
      await Promise.all(rows.map(async row => {
        try { await sendPush(JSON.parse(row.subscription)); }
        catch (e) {
          if (![404, 410].includes(e.statusCode)) throw fail(503, "推送暂不可用。");
          sql("UPDATE installs SET subscription=NULL WHERE id=? AND subscription=?", row.id, row.subscription);
        }
      }));
    },
    close: () => db.close()
  };
}
