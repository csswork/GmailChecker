const BASE = "https://gmail.googleapis.com/gmail/v1/users/";

export async function getToken(interactive) {
  const { token } = await chrome.identity.getAuthToken({ interactive });
  if (!token) throw new Error("请重新连接 Gmail 并允许读取邮件头。");
  return token;
}

export function gmailClient(initialToken) {
  let token = initialToken;
  let refresh;
  async function request(email, path, params) {
    const url = new URL(BASE + encodeURIComponent(email) + "/" + path);
    url.search = new URLSearchParams(params);
    const send = accessToken => fetch(url, {
      headers: { Authorization: "Bearer " + accessToken },
      credentials: "omit", cache: "no-store", signal: AbortSignal.timeout(20000)
    });
    const used = token;
    let response = await send(used);
    if (response.status === 401) {
      // Concurrent metadata requests may all encounter the same expired token.
      if (used === token) {
        refresh ??= (async () => {
          await chrome.identity.removeCachedAuthToken({ token: used });
          token = await getToken(false);
        })();
        try { await refresh; } finally { refresh = undefined; }
      }
      response = await send(token);
    }
    if (!response.ok) {
      const error = new Error("Gmail API 返回 HTTP " + response.status);
      error.status = response.status;
      throw error;
    }
    return response.json();
  }
  return {
    profile: email => request(email, "profile", { fields: "emailAddress,historyId" }),
    history: (email, cursor, pageToken) => request(email, "history", {
      startHistoryId: cursor, historyTypes: "messageAdded", labelId: "INBOX", maxResults: "50",
      fields: "history(messagesAdded/message(id,labelIds)),nextPageToken,historyId",
      ...(pageToken ? { pageToken } : {})
    }),
    message: (email, id) => request(email, "messages/" + encodeURIComponent(id), {
      format: "metadata", metadataHeaders: "From", fields: "labelIds,payload/headers"
    })
  };
}
