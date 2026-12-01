const maxAge = 5 * 60 * 1000;
const messageId = /^[\da-f]{10,32}$/i;

function validIds(ids) {
  if (!Array.isArray(ids)) return [];
  return ids.slice(0, 100).filter(id => typeof id === "string" && messageId.test(id)).map(id => id.toLowerCase());
}

export function pageReads(previous, update, now) {
  const reads = Object.fromEntries(Object.entries(previous).filter(([, readAt]) => now - readAt < maxAge));
  for (const id of validIds(update.readIds)) reads[id] ??= now;
  for (const id of validIds(update.unreadIds)) delete reads[id];
  return Object.fromEntries(Object.entries(reads).slice(-200));
}

function entryId(entry) {
  // The parser constructs this Gmail detail URL from the feed's message ID.
  return entry.url ? new URL(entry.url).searchParams.get("message_id")?.toLowerCase() : undefined;
}

export function unreadDisplay(snapshot, previous, now, requestedAt) {
  const reads = pageReads(previous, {}, now);
  if (!snapshot) return { reads };

  const feedIds = new Set(snapshot.entries.map(entryId).filter(Boolean));
  // A request already in flight when the page changed cannot confirm that
  // Gmail's feed saw the change, even if it happens to finish after it.
  for (const [id, readAt] of Object.entries(reads)) {
    if (requestedAt > readAt && !feedIds.has(id)) delete reads[id];
  }

  const hidden = new Set();
  const entries = snapshot.entries.filter(entry => {
    const id = entryId(entry);
    if (!Object.hasOwn(reads, id)) return true;
    hidden.add(id);
    return false;
  });
  const count = String(Math.max(0, Number(snapshot.count) - hidden.size));
  return { reads, snapshot: { ...snapshot, entries, count } };
}
