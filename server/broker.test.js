import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, createHash } from "node:crypto";
import { createBroker } from "./broker.js";
import { modifyScope, scope, fail } from "./google.js";
import { pickLanguage, publicPage } from "./public-pages.js";

const secret = () => randomBytes(32).toString("base64url");
const digest = value => createHash("sha256").update(value).digest("base64url");
function fixture(t) {
  const events = [];
  const codes = new Set();
  const google = {
    authorize: state => state,
    exchange: async code => {
      if (codes.has(code)) throw fail(401, "code already used");
      codes.add(code);
      return { access_token: "test-access", scope, refresh_token: "test-refresh" };
    },
    profile: async () => ({ emailAddress: "person@example.test" }),
    refresh: async () => ({ access_token: "new-token", expires_in: 3600 }),
    watch: async () => { events.push("watch"); return { expiration: Date.now() + 7 * 86400000 }; },
    verifyPush: async token => { if (token !== "valid") throw fail(403, "unsigned"); },
    revoke: async () => events.push("revoke")
  };
  const broker = createBroker({ database: ":memory:", key: randomBytes(32), topic: "topic", subscription: "sub" },
    google, async () => events.push("push"));
  t.after(() => broker.close());
  function grant(canModify = false, key = secret()) {
    const verifier = secret();
    const flow = broker.start(digest(verifier), canModify);
    const callback = broker.callback(flow.cookie, flow.location, secret());
    const exchange = params => broker.exchange({ verifier, ticket: callback.ticket, ...params }, key);
    return { key, exchange, flow, callback };
  }
  return { broker, grant, google, events };
}
test("binding validates browser state, verifier, intended mailbox and single-use Google code", async t => {
  const { broker, grant } = fixture(t);
  const a = grant();
  assert.throws(() => broker.callback(a.flow.cookie, "other-state", "code"));
  await assert.rejects(a.exchange({ verifier: secret() }), /另一个安装/);
  await assert.rejects(a.exchange({expectedEmail: "other@example.test"}), /已绑定/);
  await assert.rejects(broker.access(a.key));
  const b = grant();
  await b.exchange();
  await assert.rejects(b.exchange());
  assert.equal((await broker.access(b.key)).accessToken, "new-token");
});
test("Pub/Sub fanout requires verified caller and known subscription, renews one watch per mailbox", async t => {
  const { broker, grant, events } = fixture(t);
  const a = grant(), b = grant();
  for (const installation of [a,b]) {
    await installation.exchange();
    await broker.subscribe(installation.key, { endpoint: "https://fcm.googleapis.com/fcm/send/" + secret(),
      keys: { p256dh: randomBytes(65).toString("base64url"), auth: randomBytes(16).toString("base64url") } });
  }
  const envelope = { subscription: "sub", message: { data: Buffer.from(JSON.stringify({ emailAddress: "person@example.test", historyId: "123" })).toString("base64") } };
  await assert.rejects(broker.push("bad", envelope));
  await assert.rejects(broker.push("valid", { ...envelope, subscription: "other" }));
  await broker.push("valid", envelope);
  assert.deepEqual(events, ["watch", "push", "push"]);
  await Promise.all([broker.disconnect(a.key), broker.disconnect(a.key)]);
  assert.equal(events.includes("revoke"), false);
  await assert.rejects(broker.access(a.key));
  await broker.access(b.key);
  await broker.disconnect(b.key);
  assert.equal(events.at(-1), "revoke");
});


test("write access requires a matching consent and stays scoped to the upgraded installation", async t => {
  const { broker, grant, google } = fixture(t);
  const legacy = grant(), companion = grant();
  await legacy.exchange();
  await companion.exchange();
  await assert.rejects(grant(true, legacy.key).exchange(), /修改和发送权限/);

  google.exchange = async () => ({ access_token: "test-access", refresh_token: "modify-refresh", scope: modifyScope });
  google.refresh = async refresh => ({ access_token: refresh, expires_in: 3600 });
  const upgraded = await grant(true, legacy.key).exchange({ expectedEmail: "person@example.test" });
  assert.equal(upgraded.canModify, true);

  const readOnly = await broker.access(companion.key);
  const writable = await broker.access(legacy.key);
  assert.deepEqual([readOnly.canModify, readOnly.accessToken], [false, "test-refresh"]);
  assert.deepEqual([writable.canModify, writable.accessToken], [true, "modify-refresh"]);
});

test("public pages follow the browser language and honor ?lang", () => {
  assert.equal(pickLanguage("zh-CN,zh;q=0.9,en;q=0.8"), "zh");
  assert.equal(pickLanguage("en-US,en;q=0.9,zh-CN;q=0.8"), "en");
  assert.equal(pickLanguage("zh-TW;q=0.5,en;q=0.9"), "en");
  assert.equal(pickLanguage("fr-FR,fr;q=0.9"), "en");
  assert.equal(pickLanguage("fr,zh;q=0.4"), "zh");
  assert.equal(pickLanguage("zh;q=0,en"), "en");
  assert.equal(pickLanguage(undefined), "zh");
  const en = publicPage("/privacy", { acceptLanguage: "en-US" });
  assert.equal(en.lang, "en");
  assert.match(en.html, /<html lang="en">/);
  assert.match(en.html, /Limited Use/);
  const zh = publicPage("/terms", { acceptLanguage: "en-US", lang: "zh" });
  assert.equal(zh.lang, "zh");
  assert.match(zh.html, /使用条款/);
  assert.match(zh.html, /href="\/\?lang=zh"/);
  assert.equal(publicPage("/missing"), undefined);
});
