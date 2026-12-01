// Decode RFC 2047 display names, including adjacent encoded words.
export function senderName(header) {
  const value = (header || "").replace(/(\?=)\s+(?==\?)/g, "$1")
    .replace(/=\?([^?\s]+)\?([bq])\?([^?]*)\?=/gi, (word, charset, mode, data) => {
      try {
        const bytes = mode.toLowerCase() === "b" ? atob(data)
          : data.replaceAll("_", " ").replace(/=([\da-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
        return new TextDecoder(charset).decode(Uint8Array.from(bytes, c => c.charCodeAt(0)));
      } catch { return word; }
    }).replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/\s+/g, " ").trim();
  return value.replace(/^<([^<>]+)>$/, "$1").replace(/^"([^"]+)"\s*</, "$1 <").slice(0, 320) || "未知发件人";
}

export function connectMailbox(profile, previous) {
  if (!profile.emailAddress || !profile.historyId) throw new Error("无法取得 Gmail 邮箱同步位置。");
  if (previous && previous.email.toLowerCase() !== profile.emailAddress.toLowerCase()) {
    throw new Error("此 Chrome 账号与已连接邮箱不同。切换邮箱前请先断开当前连接。");
  }
  return previous || { email: profile.emailAddress, cursor: profile.historyId, recent: [], lastCheck: Date.now() };
}

function freshBatch() {
  return { ids: [], senders: [], moreSenders: false, page: null, end: null, gap: false };
}

async function readAdditions(api, state, history, batch) {
  const seen = new Set([...state.recent, ...batch.ids]);
  const additions = [];
  for (const record of history) {
    for (const { message } of record.messagesAdded || []) {
      if (!message?.id || seen.has(message.id)) continue;
      if (message.labelIds && !message.labelIds.includes("INBOX")) continue;
      seen.add(message.id);
      additions.push(message);
    }
  }
  // Bound concurrent API requests, including when replaying an offline backlog.
  for (let i = 0; i < additions.length; i += 4) {
    const results = await Promise.all(additions.slice(i, i + 4).map(async event => {
      try {
        const mail = await api.message(state.email, event.id);
        if (!(event.labelIds ?? mail.labelIds)?.includes("INBOX")) return null;
        const from = mail.payload?.headers?.find(h => h.name.toLowerCase() === "from");
        return { id: event.id, sender: senderName(from?.value) };
      } catch (error) {
        if (error.status === 404) return null; // Permanently deleted before lookup.
        throw error;
      }
    }));
    for (const item of results) {
      if (!item) continue;
      batch.ids.push(item.id);
      if (!batch.senders.includes(item.sender)) {
        if (batch.senders.length < 3) batch.senders.push(item.sender);
        else batch.moreSenders = true;
      }
    }
  }
}

export function notificationText(batch) {
  const count = batch.ids.length;
  const senders = batch.senders.join("、") + (batch.moreSenders ? " 等" : "");
  const gap = "邮箱历史已过期，部分离线来信可能遗漏。";
  return {
    title: count ? (count === 1 ? "收到一封新邮件" : "收到 " + count + " 封新邮件") : "已恢复 Gmail 提醒",
    message: [senders, batch.gap ? gap : ""].filter(Boolean).join("\n")
  };
}

// Each saved page is a checkpoint. The committed cursor moves only after delivery.
export async function syncMailbox(state, api, save, notify, pageBudget = 4) {
  let batch = structuredClone(state.batch || freshBatch());
  for (let i = 0; !batch.end && i < pageBudget; i++) {
    let result;
    try {
      result = await api.history(state.email, state.cursor, batch.page);
    } catch (error) {
      if (error.status === 400 && batch.page) {
        // A page token can expire between worker runs. Replay from the committed cursor.
        batch = freshBatch();
        state = { ...state, batch };
        await save(state);
        continue;
      }
      if (error.status !== 404) throw error;
      const profile = await api.profile(state.email);
      connectMailbox(profile, state);
      batch.end = profile.historyId;
      batch.gap = true;
    }
    if (result) {
      await readAdditions(api, state, result.history || [], batch);
      batch.page = result.nextPageToken || null;
      if (!batch.page) {
        if (!result.historyId) throw new Error("Gmail 未返回同步位置，将重试本次检查。");
        batch.end = result.historyId;
      }
    }
    state = { ...state, batch };
    // Persist ready-to-deliver batches before invoking the OS notification API.
    if (batch.page || batch.ids.length || batch.gap) await save(state);
  }
  if (!batch.end) return;
  if (batch.ids.length || batch.gap) {
    await notify("gmail:" + state.email + ":" + state.cursor, notificationText(batch));
  }
  const { batch: completed, ...next } = state;
  await save({
    ...next, cursor: completed.end, recent: [...next.recent, ...completed.ids].slice(-512),
    lastCheck: Date.now(), ...(completed.gap ? { lastGap: Date.now() } : {})
  });
}
