export const accountKey = email => "apiAccount:" + email;
export const previewKey = email => "apiPreview:" + email;
export const accessKey = email => "apiAccess:" + email;
export const recentKey = email => "apiRecent:" + email;

export async function readApiAccounts() {
  const local = chrome.storage.local;
  const { apiAccounts = [] } = await local.get("apiAccounts");
  const records = await local.get(apiAccounts.map(accountKey));
  return apiAccounts.map(email => records[accountKey(email)]).filter(Boolean);
}

export async function migrateApiState() {
  const local = chrome.storage.local;
  const session = chrome.storage.session;
  const legacy = ["apiBinding", "apiActivating", "needsAuth", "pushReady", "pushRetry", "apiRetry", "mailbox", "disconnectKey"];
  const state = await local.get([...legacy, "apiAccounts", "apiDisconnects", "watch", "issue", "pending"]);
  const { apiBinding: binding, watch } = state;
  if (!binding && !state.disconnectKey) return;
  const update = {};
  const cleanup = [...legacy];
  if (state.disconnectKey) update.apiDisconnects = [...new Set([...(state.apiDisconnects || []), state.disconnectKey])];
  if (binding) {
    const email = binding.email.toLowerCase();
    const accounts = state.apiAccounts || [];
    if (!accounts.includes(email)) {
      update.apiAccounts = [...accounts, email];
      update[accountKey(email)] = {
        email, key: binding.key, watch: watch?.mode === "api" ? watch : null,
        pending: watch?.mode === "api" ? state.pending : null,
        issue: watch?.mode === "api" ? state.issue : "",
        needsAuth: state.needsAuth, pushReady: state.pushReady, pushRetry: state.pushRetry,
        retry: state.apiRetry, mailbox: state.mailbox
      };
      const { unreadPreview, apiAccess } = await session.get(["unreadPreview", "apiAccess"]);
      if (unreadPreview?.email === email && watch?.mode === "api") await session.set({ [previewKey(email)]: unreadPreview });
      if (apiAccess?.key === binding.key) await session.set({ [accessKey(email)]: apiAccess });
    }
    if (watch?.mode === "api") {
      update.legacyNotificationEmail = email;
      cleanup.push("watch", "pending", "issue");
    }
  }
  await local.set(update);
  await local.remove(cleanup);
  await session.remove("apiAccess");
}
