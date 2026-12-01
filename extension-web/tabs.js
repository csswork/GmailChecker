export function isInboxUrl(url) {
  if (!url?.startsWith("https://mail.google.com/mail/")) return false;
  const { pathname, hash } = new URL(url);
  return /^\/mail\/(?:u\/[^/]+\/)?$/.test(pathname) && (!hash || hash === "#inbox");
}

// The pinned tab owns the connection. Borrowing a list must not rebind the
// account or reset its seen messages, even if the temporary tab closes.
export async function readWatchedInbox(pinned, email, inspect) {
  const original = await inspect(pinned, email);
  if (original.needsInbox) {
    const tabs = await chrome.tabs.query({ url: "https://mail.google.com/mail/*" });
    for (const tab of tabs) {
      if (tab.id === pinned.id || tab.discarded || tab.frozen || !isInboxUrl(tab.url)) continue;
      // inspect checks the actual displayed account before accessing its rows.
      // A tab can also navigate or close between the query and the read.
      const snapshot = await inspect(tab, email).catch(() => null);
      if (snapshot?.email === email && !snapshot.issue) return { snapshot, sourceId: tab.id };
    }
  }
  return { snapshot: original, sourceId: pinned.id };
}
