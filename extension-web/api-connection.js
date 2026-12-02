import { serviceOrigin } from "./service-origin.js";

const b64 = bytes => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
const secret = () => b64(crypto.getRandomValues(new Uint8Array(32)));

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

export async function beginConnection() {
  const local = chrome.storage.local;
  await local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
  const { apiBinding, connectFlow, disconnectKey } = await local.get(["apiBinding", "connectFlow", "disconnectKey"]);
  if (disconnectKey) await finishDisconnect(disconnectKey);
  try {
    const response = await fetch(serviceOrigin + "/settings", { credentials: "omit", redirect: "error",
      cache: "no-store", signal: AbortSignal.timeout(4000) });
    if (!response.ok || !Object.hasOwn(await response.json(), "pushKey")) throw Error();
  } catch {
    throw Error("暂时无法连接授权服务（" + serviceOrigin + "）。可以先使用网页登录提醒。");
  }
  const verifier = secret();
  const challenge = b64(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  await local.set({ connectFlow: { verifier, challenge, key: apiBinding?.key || connectFlow?.key || secret(), at: Date.now() } });
  await chrome.tabs.create({ url: serviceOrigin + "/oauth/start?challenge=" + challenge });
}

export async function exchangeConnection(message) {
  const local = chrome.storage.local;
  const { connectFlow: flow, watch } = await local.get(["connectFlow", "watch"]);
  if (!flow || flow.challenge !== message.challenge || Date.now() - flow.at > 600000) throw Error("此连接请求已过期。");
  const { email } = await call("/exchange", flow.key, {
    ticket: message.ticket, verifier: flow.verifier, expectedEmail: watch?.email || null
  });
  await chrome.storage.session.remove("apiAccess");
  await local.set({ apiBinding: { email, key: flow.key }, apiActivating: true, needsAuth: false, pushReady: false });
  await local.remove(["connectFlow", "pushRetry", "apiRetry"]);
}

export async function getAccess(binding, force) {
  const { apiAccess: cachedToken } = await chrome.storage.session.get("apiAccess");
  if (!force && cachedToken?.key === binding.key && cachedToken.until > Date.now() + 60000) return cachedToken.token;
  try {
    const result = await call("/token", binding.key);
    if (result.email !== binding.email || !result.accessToken) throw Error("授权服务返回的邮箱不匹配。");
    await chrome.storage.session.set({ apiAccess: { key: binding.key, token: result.accessToken, until: Date.now() + result.expiresIn * 1000 } });
    return result.accessToken;
  } catch (error) {
    if (error.status === 401) await chrome.storage.local.set({ needsAuth: true });
    throw error;
  }
}

export async function finishDisconnect(key) {
  if (key) await call("/disconnect", key);
  await chrome.storage.session.remove("apiAccess");
  await chrome.storage.local.remove("disconnectKey");
}

export async function configurePush(binding, ready, retryAt) {
  if (retryAt > Date.now()) return Boolean(ready);
  const local = chrome.storage.local;
  try {
    // Chrome 120 requires a user-visible notification for every push, including read-state changes.
    const major = Number(navigator.userAgent.match(/Chrome\/(\d+)/)?.[1]);
    if (!(major >= 121) || !self.registration.pushManager) {
      await local.set({ pushReady: false, pushRetry: Date.now() + 86400000 });
      return false;
    }
    const response = await fetch(serviceOrigin + "/settings", { credentials: "omit", redirect: "error", signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw Error();
    const { pushKey } = await response.json();
    let enabled = false;
    if (pushKey) {
      const key = Uint8Array.from(atob(pushKey.replaceAll("-", "+").replaceAll("_", "/")), c => c.charCodeAt(0));
      const manager = self.registration.pushManager;
      let subscription = await manager.getSubscription();
      if (subscription && b64(new Uint8Array(subscription.options.applicationServerKey)) !== pushKey) {
        await subscription.unsubscribe();
        subscription = null;
      }
      subscription ??= await manager.subscribe({ userVisibleOnly: false, applicationServerKey: key });
      ({ enabled } = await call("/subscribe", binding.key, subscription.toJSON()));
    }
    await local.set({ pushReady: enabled, pushRetry: Date.now() + (enabled ? 86400000 : 3600000) });
    return enabled;
  } catch {
    await local.set({ pushReady: false, pushRetry: Date.now() + 900000 });
    return false;
  }
}
