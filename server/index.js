import webpush from "web-push";
import { createBroker } from "./broker.js";
import { googleService } from "./google.js";
import { createHttp } from "./http.js";

function required(key) {
  const value = process.env[key];
  if (!value) throw Error("缺少环境变量 " + key);
  return value;
}
process.umask(0o077);
const config = {
  origin: required("PUBLIC_ORIGIN"), extensionId: required("EXTENSION_ID"),
  clientId: required("GOOGLE_CLIENT_ID"), clientSecret: required("GOOGLE_CLIENT_SECRET"),
  key: Buffer.from(required("TOKEN_KEY"), "base64"), database: process.env.DATABASE || "gmail.sqlite",
  topic: process.env.PUBSUB_TOPIC
};
const origin = new URL(config.origin);
if (origin.origin !== config.origin || (origin.protocol !== "https:" &&
    !(origin.protocol === "http:" && origin.hostname === "localhost"))) throw Error("PUBLIC_ORIGIN 必须为 HTTPS 源地址，或本地 localhost。");
if (!/^[a-p]{32}$/.test(config.extensionId) || config.key.length !== 32) throw Error("请检查 EXTENSION_ID 和 32 字节 TOKEN_KEY。");
if (config.topic) {
  config.subscription = required("PUBSUB_SUBSCRIPTION");
  config.pushIdentity = required("PUBSUB_IDENTITY");
  config.audience = process.env.PUBSUB_AUDIENCE || config.origin + "/pubsub";
  config.vapidPublic = required("VAPID_PUBLIC_KEY");
  webpush.setVapidDetails(required("VAPID_SUBJECT"), config.vapidPublic, required("VAPID_PRIVATE_KEY"));
}
const broker = createBroker(config, googleService(config), subscription =>
  webpush.sendNotification(subscription, null, { TTL: 300, urgency: "high", topic: "gmail-change", timeout: 12000 }));
const server = createHttp(config, broker);
server.listen(Number(process.env.PORT || 8787), process.env.HOST || "127.0.0.1", () => console.log("GmailChecker 授权服务已启动", config.origin));
let renewing = false;
async function renew() {
  if (renewing) return;
  renewing = true;
  try { await broker.renew(); } finally { renewing = false; }
}
void renew();
setInterval(renew, 3600000).unref();
