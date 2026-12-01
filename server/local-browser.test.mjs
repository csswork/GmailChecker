// Run explicitly with npm run test:browser in server/. The identity provider,
// Gmail responses and browser push delivery are fixtures. The browser and broker are real.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { randomBytes, createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import webpush from "web-push";
import { chromium } from "playwright-core";
import { createHttp } from "./http.js";
import { createBroker } from "./broker.js";
import { scope, fail } from "./google.js";

async function listen(server) {
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  return "http://localhost:" + server.address().port;
}
const wait = async predicate => {
  const deadline = Date.now() + 12000;
  while (!await predicate()) {
    if (Date.now() > deadline) throw Error("等待扩展状态更新超时");
    await new Promise(r => setTimeout(r, 80));
  }
};

test("real Chrome popup, local OAuth callback, silent refresh, Pub/Sub fanout, reauthorization and disconnect", {timeout: 75000}, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "gmailchecker-test-")));
  let context;
  const target = join(root, "extension");
  const config = { origin: "http://localhost", topic: "fixture-topic", subscription: "fixture-sub", vapidPublic: webpush.generateVAPIDKeys().publicKey, database: join(root, "test.sqlite"), key: randomBytes(32),
    extensionId: createHash("sha256").update(target).digest("hex").slice(0, 32).replace(/[0-9a-f]/g, c => String.fromCharCode(97 + parseInt(c, 16))) };
  let authCode, savedChallenge, deliverPush, refreshCount = 0, revoked = false, watchCalls = 0;
  const provider = createServer((req,res) => {
    const url = new URL(req.url, providerUrl);
    savedChallenge = url.searchParams.get("code_challenge");
    authCode = randomBytes(20).toString("hex");
    const dest = new URL("/oauth/callback", config.origin);
    dest.search = new URLSearchParams({ state: url.searchParams.get("state"), code: authCode });
    res.writeHead(302, { Location: dest.href }).end();
  });
  const providerUrl = await listen(provider);
  const google = {
    authorize: (state, challenge) => providerUrl + "/approve?" + new URLSearchParams({state, code_challenge: challenge}),
    exchange: async (code, verifier) => {
      assert.equal(code, authCode);
      assert.equal(createHash("sha256").update(verifier).digest("base64url"), savedChallenge);
      authCode = null;
      revoked = false;
      return { access_token: "initial", refresh_token: "fixture-refresh", scope };
    },
    profile: async () => ({emailAddress: "fixture@example.test"}),
    refresh: async token => {
      assert.equal(token, "fixture-refresh");
      if (revoked) throw fail(401, "Google 授权已失效，请重新连接 Gmail。");
      return { access_token: "access-" + ++refreshCount, expires_in: 3600 };
    },
    verifyPush: async bearer => { if (bearer !== "fixture-oidc") throw fail(403, "invalid identity"); },
    watch: async () => { watchCalls++; return {expiration: Date.now() + 7 * 86400000}; },
    revoke: async () => { revoked = true; }
  };
  const broker = createBroker(config, google, subscription => { assert.equal(subscription.endpoint, "https://fcm.googleapis.com/fcm/send/test"); return deliverPush(); });
  const service = createHttp(config, broker);
  config.origin = await listen(service);
  t.after(async () => {
    if (context) await context.close();
    for (const http of [service, provider]) http.closeAllConnections();
    await Promise.all([service, provider].map(s => new Promise(resolve => s.close(resolve))));
    broker.close();
    await rm(root, { recursive: true, force: true });
  });
  execFileSync(process.execPath, [fileURLToPath(new URL("../scripts/build-extension.mjs", import.meta.url)), config.origin, target]);
  context = await chromium.launchPersistentContext(join(root, "profile"), {
    executablePath: process.env.CHROME_BIN || undefined, channel: "chromium", headless: true,
    args: ["--disable-extensions-except=" + target, "--load-extension=" + target, "--disable-background-networking"]
  });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker", {timeout:10000});
  assert.equal(new URL(worker.url()).hostname, config.extensionId);
  // Google and Chrome push registration are external boundaries. Broker calls use real loopback HTTP.
  await worker.evaluate(() => {
    const manager = self.registration.pushManager;
    manager.getSubscription = async () => null;
    manager.subscribe = async options => {
      if (options.userVisibleOnly) throw Error("expected silent push");
      return { toJSON: () => ({ endpoint: "https://fcm.googleapis.com/fcm/send/test",
        keys: { p256dh: "X".repeat(87), auth: "X".repeat(22) } }) };
    };
    const realFetch = globalThis.fetch;
    self.fixture = { cursor: 10, unread: false, rejectToken: false };
    globalThis.fetch = (url, options) => {
      const u = new URL(url instanceof Request ? url.url : url, self.location.href);
      if (u.hostname !== "gmail.googleapis.com") return realFetch(url, options);
      const f = self.fixture;
      if (f.offline) return Promise.resolve(new Response("{}", {status:503}));
      if (f.rejectToken) { f.rejectToken = false; return Promise.resolve(new Response("{}", {status:401})); }
      if (!options.headers.Authorization.startsWith("Bearer access-")) throw Error("missing Gmail token");
      const path = u.pathname.split("/users/me/")[1];
      let body;
      if (path === "profile") body = { emailAddress: "fixture@example.test", historyId: String(f.cursor) };
      if (path === "history") body = { history: [{ id: String(f.cursor), messagesAdded: f.cursor === 11 ? [{message:{id:"abc"}}] : [] }] };
      if (path === "messages") {
        if (u.searchParams.get("q") !== "in:inbox category:primary is:unread") throw Error("incorrect query");
        body = { messages: f.unread ? [{id:"abc"}] : [] };
      }
      if (path === "messages/abc") body = { id:"abc", internalDate:String(Date.now()), snippet:"Example",
        payload:{headers:[{name:"From", value:"Alice"},{name:"Subject",value:"Hello"}]} };
      if (!body) throw Error("unexpected Gmail request");
      return Promise.resolve(Response.json(body));
    };
  });
  const popup = await context.newPage();
  await popup.goto("chrome-extension://" + config.extensionId + "/popup.html");
  const cdp = await context.newCDPSession(popup);
  let registration;
  cdp.on("ServiceWorker.workerRegistrationUpdated", ({registrations}) => {
    registration ||= registrations.find(r => r.scopeURL === "chrome-extension://" + config.extensionId + "/")?.registrationId;
  });
  await cdp.send("ServiceWorker.enable");
  async function authorize(name) {
    const waiting = context.waitForEvent("page", {timeout:5000});
    await popup.getByRole("button", {name, exact:true}).click();
    const connected = await waiting;
    try {
      await connected.getByText("Gmail 已连接，可以关闭此页。", {exact:true}).waitFor({timeout:8000});
    } catch {
      throw Error("授权结果：" + await connected.locator("body").innerText() + " / " + await popup.locator("#issue").textContent());
    }
    await connected.close();
  }
  await authorize("连接 Gmail");
  await wait(async () => await popup.locator("#unread-count").textContent() === "0");
  assert.equal(watchCalls, 1);
  assert.equal(await worker.evaluate(async () => (await chrome.alarms.get("check-pinned-inbox")).periodInMinutes), 5);
  const refreshBeforeExpiry = refreshCount;
  await worker.evaluate(() => Object.assign(self.fixture, {cursor:11, unread:true, rejectToken:true}));
  await wait(() => registration);
  deliverPush = () => cdp.send("ServiceWorker.deliverPushMessage", {
    origin: "chrome-extension://" + config.extensionId, registrationId: registration, data: ""
  });
  const sendNotice = async () => {
    const envelope = { subscription: "fixture-sub", message: { data: Buffer.from(JSON.stringify({
      emailAddress: "fixture@example.test", historyId: "12" })).toString("base64") } };
    const response = await fetch(config.origin + "/pubsub", { method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer fixture-oidc" }, body: JSON.stringify(envelope) });
    assert.equal(response.status, 200);
  };
  await sendNotice();
  await wait(async () => await popup.locator("#unread-count").textContent() === "1");
  assert.equal(refreshCount, refreshBeforeExpiry + 1);
  assert.equal(await popup.locator(".subject").textContent(), "Hello");
  await worker.evaluate(() => Object.assign(self.fixture, {cursor:12, unread:false}));
  await sendNotice();
  await wait(async () => await popup.locator("#unread-count").textContent() === "0");
  await worker.evaluate(() => { self.fixture.offline = true; });
  await sendNotice();
  await wait(async () => Boolean(await worker.evaluate(async () => (await chrome.storage.local.get("apiRetry")).apiRetry)));
  assert.equal(await popup.getByRole("button", {name:"重新连接 Gmail",exact:true}).count(), 0);
  await worker.evaluate(() => { self.fixture.offline = false; });
  await popup.getByRole("button", {name:"立即检查",exact:true}).click();
  await wait(async () => !await worker.evaluate(async () => (await chrome.storage.local.get("apiRetry")).apiRetry));
  revoked = true;
  await worker.evaluate(() => { self.fixture.rejectToken = true; });
  await sendNotice();
  await popup.getByRole("button", {name:"重新连接 Gmail",exact:true}).waitFor();
  await authorize("重新连接 Gmail");
  assert.equal(revoked, false);
  // A registration failure keeps the mailbox connected and switches back to one-minute alarms.
  await worker.evaluate(async () => {
    self.registration.pushManager.subscribe = async () => { throw Error("push unavailable"); };
    await chrome.storage.local.remove("pushRetry");
  });
  await popup.getByRole("button", {name:"立即检查",exact:true}).click();
  await wait(async () => await worker.evaluate(async () => (await chrome.alarms.get("check-pinned-inbox")).periodInMinutes) === 1);
  await popup.getByRole("button", {name:"断开 Gmail"}).click();
  await wait(() => revoked);
  await popup.getByRole("button", {name:"连接 Gmail",exact:true}).waitFor();
  assert.equal(revoked, true);
});
