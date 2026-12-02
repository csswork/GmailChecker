import { DEFAULT_CATEGORIES, inboxQuery } from "./categories.js";

const base = "https://gmail.googleapis.com/gmail/v1/users/me/";
const RATE_LIMITS = ["rateLimitExceeded", "userRateLimitExceeded", "RATE_LIMIT_EXCEEDED"];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export function gmailApi(getAccess) {
  let access;
  async function request(path, params = {}, data) {
    const url = new URL(base + path);
    url.search = new URLSearchParams(params);
    const headers = {};
    const mutation = data === undefined ? {} : { method: "POST", body: JSON.stringify(data) };
    if (data !== undefined) headers["Content-Type"] = "application/json";
    const send = token => fetch(url, {
      ...mutation, headers: { ...headers, Authorization: "Bearer " + token },
      credentials: "omit", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(20000)
    });
    access ??= getAccess();
    let response, reasons;
    for (let attempt = 0; ; attempt++) {
      const used = access;
      response = await send(await used);
      if (response.status === 401) {
        if (used === access) access = getAccess(true);
        response = await send(await access);
      }
      if (response.ok) break;
      reasons = [];
      if (response.status === 403 || response.status === 400) {
        const result = await response.json().catch(() => null);
        reasons = [...(result?.error?.details || []), ...(result?.error?.errors || [])];
      }
      // Reads are safe to repeat. Back off when Gmail reports the per-user rate limit.
      const limited = response.status === 429 || (response.status === 403 &&
        reasons.some(item => RATE_LIMITS.includes(item.reason)));
      if (!limited || data !== undefined || attempt >= 2) break;
      await sleep(1000 * 2 ** attempt + Math.random() * 400);
    }
    if (!response.ok) {
      const operation = data === undefined ? "查询" : "操作";
      // Name Google's reason (for example rateLimitExceeded or insufficientPermissions) so a 403 can be diagnosed.
      const reason = reasons.map(item => item.reason).find(value => typeof value === "string" && /^[\w.-]{1,64}$/.test(value));
      const error = Error("Gmail " + operation + "失败（HTTP " + response.status + (reason ? " · " + reason : "") + "）。");
      error.status = response.status;
      error.reason = reason;
      if (data !== undefined && response.status === 403) {
        error.scopeDenied = reasons.some(item => ["ACCESS_TOKEN_SCOPE_INSUFFICIENT", "insufficientPermissions"].includes(item.reason));
      }
      throw error;
    }
    // A partial messages.list response can be empty when neither requested field is present.
    if (path === "messages" && response.status === 204) return {};
    try {
      return await response.json();
    } catch (cause) {
      const endpoint = path.split("/", 1)[0];
      throw Object.assign(Error("Gmail 接口 " + endpoint + " 返回了无法读取的响应，稍后会自动重试。", { cause }),
        { status: 502 });
    }
  }
  const profile = () => request("profile", { fields: "emailAddress,historyId" });
  return {
    profile,
    detail: id => request("messages/" + encodeURIComponent(id), {
      format: "full", fields: "id,threadId,labelIds,payload"
    }),
    attachment: (messageId, attachmentId) => request(
      "messages/" + encodeURIComponent(messageId) + "/attachments/" + encodeURIComponent(attachmentId), { fields: "data" }),
    changeLabels: (id, labels) => request("messages/" + encodeURIComponent(id) + "/modify", { fields: "id,labelIds" }, labels),
    send: message => request("messages/send", { fields: "id,threadId" }, message),
    inboxArrivals: {
      profile,
      history: (_email, cursor, pageToken) => request("history", {
        startHistoryId: cursor, historyTypes: "messageAdded", labelId: "INBOX", maxResults: "50",
        fields: "history(messagesAdded/message(id,labelIds)),nextPageToken,historyId",
        ...(pageToken && { pageToken })
      }),
      message: (_email, id) => request("messages/" + encodeURIComponent(id), {
        format: "metadata", metadataHeaders: "From", fields: "labelIds,payload/headers"
      })
    },
    history: (cursor, pageToken) => request("history", { startHistoryId: cursor, maxResults: "500",
      fields: "history(id,messagesAdded/message/id),nextPageToken,historyId", ...(pageToken && { pageToken }) }),
    // Every change since the cursor: label edits carry the message's current labels.
    changes: (cursor, pageToken) => request("history", { startHistoryId: cursor, maxResults: "500",
      fields: "history(messagesAdded/message/id,messagesDeleted/message/id,labelsAdded/message(id,labelIds)," +
        "labelsRemoved/message(id,labelIds)),nextPageToken,historyId", ...(pageToken && { pageToken }) }),
    search: (q, pageToken) => request("messages", { q, maxResults: "25",
      fields: "messages/id,nextPageToken", ...(pageToken && { pageToken }) }),
    overview: id => request("messages/" + encodeURIComponent(id), {
      format: "full", fields: "id,threadId,labelIds,internalDate,snippet,payload/headers(name,value)"
    }),
    list: (pageToken, q = inboxQuery(DEFAULT_CATEGORIES, "is:unread")) => request("messages", { q, maxResults: "500",
      fields: "messages/id,nextPageToken", ...(pageToken && { pageToken }) }),
    // Gmail's metadata format does not guarantee a snippet. Select only these fields
    // from the full representation so no MIME parts, body or attachments are downloaded.
    message: id => request("messages/" + encodeURIComponent(id), {
      format: "full", fields: "id,internalDate,snippet,payload/headers(name,value)"
    })
  };
}

async function readEntry(api, id) {
  try {
    const mail = await api.message(id);
    const header = name => mail.payload?.headers?.find(h => h.name.toLowerCase() === name)?.value || "";
    return { id, sender: header("from").slice(0, 320) || "未知发件人", subject: header("subject").slice(0, 240),
      summary: (mail.snippet || "").slice(0, 280), time: Number(mail.internalDate) };
  } catch (error) {
    if (error.status === 404) return null;
    throw error;
  }
}

export async function scanApi(api, previous, expectedEmail, cached, notifyPrimary = true, categories = DEFAULT_CATEGORIES) {
  const query = inboxQuery(categories, "is:unread");
  const profile = await api.profile();
  const email = profile.emailAddress?.toLowerCase();
  if (!email || !profile.historyId || email !== expectedEmail.toLowerCase()) throw Error("授权邮箱与绑定邮箱不一致。");
  const next = { mode: "api", email, cursor: profile.historyId, lastCheck: Date.now() };
  if (previous?.cursor === next.cursor && cached?.email === email && cached.cursor === next.cursor &&
      (cached.query ?? inboxQuery(DEFAULT_CATEGORIES, "is:unread")) === query) return { next, snapshot: cached, arrivals: [] };

  const added = new Set();
  let page;
  if (notifyPrimary && previous?.cursor && previous.cursor !== next.cursor) {
    try {
      // Bound this batch to the profile observed before the unread snapshot. Later events stay for the next check.
      do {
        const history = await api.history(previous.cursor, page);
        for (const record of history.history || []) {
          if (BigInt(record.id) > BigInt(next.cursor)) continue;
          for (const item of record.messagesAdded || []) added.add(item.message.id);
        }
        page = history.nextPageToken;
      } while (page);
    } catch (error) {
      if (error.status !== 404) throw error;
      added.clear();
    }
  }
  const ids = new Set();
  page = undefined;
  do {
    const result = await api.list(page, query);
    for (const message of result.messages || []) ids.add(message.id);
    page = result.nextPageToken;
  } while (page);
  const previewIds = [...ids].slice(0, 20);
  const wanted = [...new Set([...previewIds, ...[...added].filter(id => ids.has(id))])];
  const entries = new Map();
  for (let i = 0; i < wanted.length; i += 5) {
    for (const entry of await Promise.all(wanted.slice(i, i + 5).map(id => readEntry(api, id)))) {
      if (entry) entries.set(entry.id, entry);
    }
  }
  return { next, snapshot: { email, cursor: next.cursor, query, count: String(ids.size), entries: previewIds.map(id => entries.get(id)).filter(Boolean) },
    arrivals: [...added].filter(id => entries.has(id)).map(id => entries.get(id).sender) };
}

const RECENT_SCOPES = {
  inbox: categories => inboxQuery(categories),
  unread: categories => inboxQuery(categories, "is:unread"),
  read: categories => inboxQuery(categories, "-is:unread"),
  starred: () => "is:starred"
};
const RECENT_LIMIT = 600;

function recentEntry(mail) {
  const header = name => mail.payload?.headers?.find(h => h.name.toLowerCase() === name)?.value || "";
  return { id: mail.id, threadId: mail.threadId, sender: header("from").slice(0, 320) || "未知发件人",
    subject: header("subject").slice(0, 240), summary: (mail.snippet || "").slice(0, 280),
    time: Number(mail.internalDate), labels: mail.labelIds || [] };
}

const present = entry => {
  const { labels, ...rest } = entry;
  return { ...rest, unread: labels.includes("UNREAD"), starred: labels.includes("STARRED") };
};

// Bring a cache up to the mailbox's current history. Headers never change, so only label edits and
// deletions are applied. Any change can move messages between lists, so cached lists are dropped.
async function syncCache(api, cache, historyId) {
  if (cache.historyId === historyId) return cache;
  if (!cache.historyId) return { historyId, lists: {}, entries: {} };
  const entries = { ...cache.entries };
  let page;
  try {
    do {
      const result = await api.changes(cache.historyId, page);
      for (const record of result.history || []) {
        for (const { message } of record.messagesDeleted || []) delete entries[message.id];
        for (const { message } of [...(record.labelsAdded || []), ...(record.labelsRemoved || [])]) {
          if (entries[message.id] && message.labelIds) entries[message.id] = { ...entries[message.id], labels: message.labelIds };
        }
      }
      page = result.nextPageToken;
    } while (page);
  } catch (error) {
    // Gmail keeps history for a limited time. Start over when the cursor has expired.
    if (error.status === 404) return { historyId, lists: {}, entries: {} };
    throw error;
  }
  return { historyId, lists: {}, entries };
}

// One page of recent mail for the side panel. Read-only. Unchanged mailboxes are answered from the cache
// with a single profile request; message headers are fetched once per message.
export async function recentMessages(api, scope, query, pageToken, store = null, categories = DEFAULT_CATEGORIES) {
  if (!Object.hasOwn(RECENT_SCOPES, scope)) throw Error("邮件分类无效。");
  const base = RECENT_SCOPES[scope](categories);
  if (typeof query !== "string" || query.length > 200) throw Error("搜索内容过长。");
  if (pageToken !== undefined && (typeof pageToken !== "string" || !/^[\w-]{1,256}$/.test(pageToken))) {
    throw Error("分页标记无效。");
  }
  const terms = query.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  const q = terms ? base + " " + terms : base;
  const { historyId } = await api.profile();
  const cache = await syncCache(api, (await store?.load()) || {}, historyId);
  const key = JSON.stringify([q, pageToken || ""]);
  try {
    let list = cache.lists[key];
    if (!list) {
      const result = await api.search(q, pageToken);
      list = { ids: (result.messages || []).map(message => message.id), next: result.nextPageToken || null };
    }
    const missing = list.ids.filter(id => !cache.entries[id]);
    for (let i = 0; i < missing.length; i += 5) {
      await Promise.all(missing.slice(i, i + 5).map(async id => {
        try {
          cache.entries[id] = { ...recentEntry(await api.overview(id)), id };
        } catch (error) {
          if (error.status !== 404) throw error;
        }
      }));
    }
    // Cache the list only once all of its messages are known.
    cache.lists[key] = list;
    return { entries: list.ids.filter(id => cache.entries[id]).map(id => present(cache.entries[id])), nextPageToken: list.next };
  } finally {
    // Keep listed messages and the newest others, up to a bounded size. Partial progress is saved too.
    const listed = new Set(Object.values(cache.lists).flatMap(item => item.ids));
    const kept = Object.values(cache.entries).sort((a, b) => listed.has(b.id) - listed.has(a.id) || b.time - a.time)
      .slice(0, RECENT_LIMIT);
    cache.entries = Object.fromEntries(kept.map(entry => [entry.id, entry]));
    await store?.save(cache);
  }
}
