import { serviceOrigin } from "./service-origin.js";
import { accessKey, accountKey, readApiAccounts } from "./api-accounts.js";

const b64 = bytes => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
const secret = () => b64(crypto.getRandomValues(new Uint8Array(32)));
let pendingSubscription;

async function call(path, key, body = {}) {
  if (!serviceOrigin) throw Error("此安装包未配置独立授权服务。");
  const response = await fetch(serviceOrigin + path, { method: "POST", credentials: "omit", redirect: "error",
    cache: "no-store", headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
    body: JSON.stringify(body), signal: AbortSignal.timeout(25000) });
  let result;
  try {
    result = await response.json();
  } catch (cause) {
    throw Object.assign(Error("授权服务 " + path + " 返回了无法读取的响应，请稍后重试。", { cause }),
      { status: 502 });
  }
  if (!response.ok) throw Object.assign(Error(result.error || "授权服务暂不可用。"), { status: response.status });
  return result;
}

export async function beginConnection(expectedEmail, upgrade = false) {
  const local = chrome.storage.local;
  await local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
  const { connectFlow, watch } = await local.get(["connectFlow", "watch"]);
  const accounts = await readApiAccounts();
  const existing = accounts.find(account => account.email === expectedEmail);
  if (expectedEmail && !existing) throw Error("找不到要重新连接的邮箱。");
  expectedEmail ||= accounts.length ? null : watch?.email || null;
  const canModify = upgrade || !existing || existing.canModify === true;
  let settings;
  try {
    const response = await fetch(serviceOrigin + "/settings", { credentials: "omit", redirect: "error",
      cache: "no-store", signal: AbortSignal.timeout(4000) });
    if (!response.ok) throw Error();
    settings = await response.json();
    if (!Object.hasOwn(settings, "pushKey")) throw Error();
  } catch {
    throw Error("暂时无法连接授权服务（" + serviceOrigin + "）。可以先使用网页登录提醒。");
  }
  if (canModify && settings.mailActions !== true) throw Error("请先重启已更新的 GmailChecker 授权服务。");
  const verifier = secret();
  const challenge = b64(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  const retryKey = connectFlow?.email === expectedEmail && connectFlow.canModify === canModify ? connectFlow.key : null;
  const key = existing?.key || retryKey || secret();
  await local.set({ connectFlow: { verifier, challenge, key, email: expectedEmail, canModify, at: Date.now() } });
  const params = new URLSearchParams({ challenge });
  if (canModify) params.set("access", "modify");
  await chrome.tabs.create({ url: serviceOrigin + "/oauth/start?" + params });
}

export async function exchangeConnection(message) {
  const local = chrome.storage.local;
  const { connectFlow: flow, apiDisconnects = [] } = await local.get(["connectFlow", "apiDisconnects"]);
  if (!flow || flow.challenge !== message.challenge || Date.now() - flow.at > 600000) throw Error("此连接请求已过期。");
  const { email, canModify } = await call("/exchange", flow.key, {
    ticket: message.ticket, verifier: flow.verifier, expectedEmail: flow.email ?? null
  });
  if (flow.canModify && !canModify) throw Error("未获得 Gmail 修改和发送权限。");
  const accounts = await readApiAccounts();
  const previous = accounts.find(account => account.email === email);
  const account = { ...previous, email, key: flow.key, canModify: canModify === true, needsAuth: false, issue: "", pushReady: false,
    pushRetry: null, retry: null };
  await chrome.storage.session.remove(accessKey(email));
  if (previous?.key && previous.key !== flow.key) apiDisconnects.push(previous.key);
  await local.set({
    apiAccounts: previous ? accounts.map(item => item.email) : [...accounts.map(item => item.email), email],
    apiDisconnects, [accountKey(email)]: account
  });
  await local.remove("connectFlow");
  return account.email;
}

export async function getAccess(binding, force) {
  const key = accessKey(binding.email);
  const { [key]: cachedToken } = await chrome.storage.session.get(key);
  if (!force && cachedToken?.key === binding.key && cachedToken.until > Date.now() + 60000) return cachedToken.token;
  const result = await call("/token", binding.key);
  if (result.email !== binding.email || !result.accessToken) throw Error("授权服务返回的邮箱不匹配。");
  await chrome.storage.session.set({ [key]: { key: binding.key, token: result.accessToken, until: Date.now() + result.expiresIn * 1000 } });
  return result.accessToken;
}

export async function finishDisconnect(key) {
  if (key) await call("/disconnect", key);
}

export async function configurePush(binding, ready, retryAt) {
  if (retryAt > Date.now()) return { pushReady: Boolean(ready), pushRetry: retryAt };
  try {
    // Chrome 120 requires a user-visible notification for every push, including read-state changes.
    const major = Number(navigator.userAgent.match(/Chrome\/(\d+)/)?.[1]);
    if (!(major >= 121) || !self.registration.pushManager) {
      return { pushReady: false, pushRetry: Date.now() + 86400000 };
    }
    const response = await fetch(serviceOrigin + "/settings", { credentials: "omit", redirect: "error", signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw Error();
    const { pushKey } = await response.json();
    let enabled = false;
    if (pushKey) {
      pendingSubscription ??= subscribeToBrowserPush(pushKey);
      let subscription;
      try { subscription = await pendingSubscription; }
      finally { pendingSubscription = null; }
      ({ enabled } = await call("/subscribe", binding.key, subscription.toJSON()));
    }
    return { pushReady: enabled, pushRetry: Date.now() + (enabled ? 86400000 : 3600000) };
  } catch {
    return { pushReady: false, pushRetry: Date.now() + 900000 };
  }
}


async function subscribeToBrowserPush(pushKey) {
  const key = Uint8Array.from(atob(pushKey.replaceAll("-", "+").replaceAll("_", "/")), c => c.charCodeAt(0));
  const manager = self.registration.pushManager;
  let subscription = await manager.getSubscription();
  if (subscription && b64(new Uint8Array(subscription.options.applicationServerKey)) !== pushKey) {
    await subscription.unsubscribe();
    subscription = null;
  }
  return subscription || manager.subscribe({ userVisibleOnly: false, applicationServerKey: key });
}
