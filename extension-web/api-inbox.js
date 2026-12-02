const base = "https://gmail.googleapis.com/gmail/v1/users/me/";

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
    const used = access;
    let response = await send(await used);
    if (response.status === 401) {
      if (used === access) access = getAccess(true);
      response = await send(await access);
    }
    if (!response.ok) {
      const operation = data === undefined ? "查询" : "操作";
      const error = Error("Gmail " + operation + "失败（HTTP " + response.status + "）。");
      error.status = response.status;
      if (data !== undefined && response.status === 403) {
        const result = await response.json().catch(() => null);
        const reasons = [...(result?.error?.details || []), ...(result?.error?.errors || [])];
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
    reply: message => request("messages/send", { fields: "id,threadId" }, message),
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
    list: pageToken => request("messages", { q: "in:inbox category:primary is:unread", maxResults: "500",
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

export async function scanApi(api, previous, expectedEmail, cached, notifyPrimary = true) {
  const profile = await api.profile();
  const email = profile.emailAddress?.toLowerCase();
  if (!email || !profile.historyId || email !== expectedEmail.toLowerCase()) throw Error("授权邮箱与绑定邮箱不一致。");
  const next = { mode: "api", email, cursor: profile.historyId, lastCheck: Date.now() };
  if (previous?.cursor === next.cursor && cached?.email === email && cached.cursor === next.cursor) return { next, snapshot: cached, arrivals: [] };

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
    const result = await api.list(page);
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
  return { next, snapshot: { email, cursor: next.cursor, count: String(ids.size), entries: previewIds.map(id => entries.get(id)).filter(Boolean) },
    arrivals: [...added].filter(id => entries.has(id)).map(id => entries.get(id).sender) };
}
