import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { fail, modifyScope, scope } from "./google.js";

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
    CREATE TABLE IF NOT EXISTS installs(id TEXT PRIMARY KEY, email TEXT REFERENCES accounts(email), subscription TEXT, modify_refresh TEXT);
    CREATE INDEX IF NOT EXISTS bound_email ON installs(email);`);
  if (!db.prepare("PRAGMA table_info(installs)").all().some(column => column.name === "modify_refresh")) {
    db.exec("ALTER TABLE installs ADD COLUMN modify_refresh TEXT");
  }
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
  function savedGrant(install) {
    if (install.modify_refresh !== null) {
      return { encrypted: install.modify_refresh, kind: "modify-refresh:" + install.id, canModify: true };
    }
    const { refresh } = one("SELECT refresh FROM accounts WHERE email=?", install.email);
    return { encrypted: refresh, kind: "refresh", canModify: false };
  }
  async function refreshAccess(install) {
    const grant = savedGrant(install);
    if (!grant.encrypted) throw fail(401, "请重新连接 Gmail。");
    function saveRefresh(encrypted) {
      if (grant.canModify) sql("UPDATE installs SET modify_refresh=? WHERE id=?", encrypted ?? "", install.id);
      else sql("UPDATE accounts SET refresh=? WHERE email=?", encrypted, install.email);
    }
    try {
      const tokens = await google.refresh(open(grant.kind, grant.encrypted));
      if (tokens.refresh_token) saveRefresh(seal(grant.kind, tokens.refresh_token));
      return tokens;
    } catch (error) {
      if (error.status === 401) saveRefresh(null);
      throw error;
    }
  }
  function transaction(operation) {
    db.exec("BEGIN");
    try { operation(); db.exec("COMMIT"); } catch (error) { db.exec("ROLLBACK"); throw error; }
  }
  async function ensureWatch(install) {
    const { email } = install;
    const account = one("SELECT renew FROM accounts WHERE email=?", email);
    if (!account || account.renew > Date.now()) return;
    const token = await refreshAccess(install);
    const { expiration } = await google.watch(token.access_token);
    const renew = Math.min(Date.now() + 86400000, Number(expiration) - 3600000);
    if (!Number.isFinite(renew) || renew <= Date.now()) throw fail(503, "Gmail 监听尚未就绪。");
    sql("UPDATE accounts SET renew=? WHERE email=?", renew, email);
  }
  return {
    start(challenge, canModify = false) {
      secret(challenge);
      const state = random(), verifier = random();
      const cookie = seal("flow", { state, verifier, challenge, canModify, expires: Date.now() + 600000 });
      return { cookie, location: google.authorize(state, digest(verifier), canModify) };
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
      const granted = tokens.scope?.split(" ") || [];
      const canModify = flow.canModify === true;
      if (canModify ? !granted.includes(modifyScope) : !granted.includes(scope) || granted.includes(modifyScope)) {
        throw fail(403, canModify ? "请授予 Gmail 修改和发送权限。" : "请授予所需的 Gmail 只读权限。");
      }
      const { emailAddress } = await google.profile(tokens.access_token);
      const email = emailAddress.toLowerCase();
      return serialize(email, () => {
        const previous = one("SELECT * FROM installs WHERE id=?", id);
        if ((previous && previous.email !== email) || (expectedEmail && expectedEmail.toLowerCase() !== email)) {
          throw fail(409, "请选择已绑定的邮箱。");
        }
        const kind = canModify ? "modify-refresh:" + id : "refresh";
        const existing = canModify ? previous?.modify_refresh : one("SELECT refresh FROM accounts WHERE email=?", email)?.refresh;
        const refresh = tokens.refresh_token ? seal(kind, tokens.refresh_token) : existing;
        if (!refresh) throw fail(401, "Google 没有授予离线访问，请重新连接。");
        transaction(() => {
          sql("INSERT OR IGNORE INTO accounts(email) VALUES(?)", email);
          if (!canModify) {
            sql("UPDATE accounts SET refresh=?, renew=CASE WHEN refresh IS NULL THEN 0 ELSE renew END WHERE email=?", refresh, email);
          } else if (previous?.modify_refresh === "") {
            sql("UPDATE accounts SET renew=0 WHERE email=?", email);
          }
          sql("INSERT INTO installs(id,email,modify_refresh) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET modify_refresh=excluded.modify_refresh",
            id, email, canModify ? refresh : null);
        });
        return { email, canModify };
      });
    },
    async access(bearer) {
      const { email } = installation(bearer);
      return serialize(email, async () => {
        const install = installation(bearer);
        const token = await refreshAccess(install);
        return { accessToken: token.access_token, expiresIn: token.expires_in, email,
          canModify: install.modify_refresh !== null };
      });
    },
    async disconnect(bearer) {
      const id = digest(secret(bearer));
      const row = one("SELECT email FROM installs WHERE id=?", id);
      if (!row) return;
      await serialize(row.email, async () => {
        const { email } = row;
        const install = one("SELECT * FROM installs WHERE id=?", id);
        if (!install) return;
        const { n } = one("SELECT COUNT(*) AS n FROM installs WHERE email=?", email);
        if (n === 1) {
          const grant = savedGrant(install);
          if (grant.encrypted) await google.revoke(open(grant.kind, grant.encrypted));
          else if (grant.canModify) {
            const { refresh } = one("SELECT refresh FROM accounts WHERE email=?", email);
            if (refresh) await google.revoke(open("refresh", refresh));
          }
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
        await ensureWatch(installation(bearer));
        sql("UPDATE installs SET subscription=? WHERE id=?", JSON.stringify({ endpoint: subscription.endpoint, keys: {
          p256dh: subscription.keys.p256dh, auth: subscription.keys.auth } }), id);
        return { enabled: true };
      });
    },
    async renew() {
      if (!config.topic) return;
      const rows = all(`SELECT installs.id, installs.email FROM accounts JOIN installs USING(email)
        WHERE coalesce(modify_refresh, refresh) != '' AND subscription IS NOT NULL AND renew <= ?`, Date.now());
      for (const { id, email } of rows) {
        try {
          await serialize(email, async () => {
            const install = one("SELECT * FROM installs WHERE id=?", id);
            if (install) await ensureWatch(install);
          });
        }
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
