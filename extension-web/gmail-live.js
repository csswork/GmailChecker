(() => {
  if (globalThis.gmailCheckerReadObserver || !/^\/mail\/(?:u\/\d+\/)?$/.test(location.pathname)) return;
  globalThis.gmailCheckerReadObserver = true;

  const accountPattern = /[\w.!#$%&'*+/=?^_`{|}~-]+@[\w.-]+\.[\w-]+/i;
  const MAX_IDS = 100;
  const legacyId = value => /^[0-9a-f]{10,32}$/i.test(value || "") ? value.toLowerCase() : "";
  const visible = node => !node.closest('[hidden], [aria-hidden="true"]') &&
    node.getClientRects().length > 0 && getComputedStyle(node).visibility !== "hidden";
  let observed;
  let observedAccount;
  let observedListRoute;
  let observedRows = new Map();
  let observedConversation;
  let scanTimer;
  let retryTimer;

  function refresh(email, readIds = [], unreadIds = []) {
    if (chrome.runtime?.id) {
      chrome.runtime.sendMessage({
        action: "gmail-changed", email, readIds: [...new Set(readIds)].slice(0, MAX_IDS),
        unreadIds: [...new Set(unreadIds)].slice(0, MAX_IDS)
      }).catch(() => {});
    }
  }

  function rowMessageId(row) {
    const selector = "[data-legacy-last-message-id], [data-legacy-message-id]";
    const idNode = row.matches(selector) ? row : row.querySelector(selector);
    return legacyId(idNode?.dataset.legacyLastMessageId) || legacyId(idNode?.dataset.legacyMessageId);
  }

  function rowThreadId(row) {
    const selector = "[data-legacy-thread-id]";
    const idNode = row.matches(selector) ? row : row.querySelector(selector);
    return legacyId(idNode?.dataset.legacyThreadId);
  }

  function conversationDetails(main) {
    // Gmail may keep the list and a previously opened conversation mounted.
    // Require a detailed route and real message elements in the visible view.
    const routeId = location.hash.match(/^#[^/]+\/(?:.*\/)?([a-z0-9_-]{8,})$/i)?.[1];
    if (!routeId) return;
    const ids = [...main.querySelectorAll("div[data-message-id][data-legacy-message-id], div.adn[data-legacy-message-id]")]
      .filter(visible)
      .map(message => legacyId(message.dataset.legacyMessageId))
      .filter(Boolean);
    if (!ids.length) return;

    const heading = [...main.querySelectorAll("h2[data-legacy-thread-id]")].find(visible);
    const threadId = legacyId(heading?.dataset.legacyThreadId);
    const routeLegacyId = legacyId(routeId);
    if (routeLegacyId && threadId !== routeLegacyId) {
      if (ids.includes(routeLegacyId)) return { key: routeLegacyId, ids: [routeLegacyId] };
      return;
    }
    return { key: threadId || ids[0], ids };
  }

  function scan(force = false) {
    const inbox = location.hash === "" || location.hash === "#inbox";
    const account = document.querySelector('a[href*="accounts.google.com/SignOutOptions"]');
    const label = account?.getAttribute("aria-label") || account?.title || "";
    const title = document.title.split(/\s+[-–—]\s+/);
    const titleAccount = title.at(-2)?.trim();
    const titleEmail = titleAccount?.match(accountPattern)?.[0];
    // Never search a conversation subject for an email address.
    const accountSuffix = title.length >= 3 && title.at(-1).trim() === "Gmail" && titleAccount === titleEmail;
    const email = (label.match(accountPattern)?.[0] || (inbox || accountSuffix ? titleEmail : undefined))?.toLowerCase();
    if (!email) return;
    if (observedAccount !== email) {
      observedAccount = email;
      observedRows = new Map();
      observedListRoute = undefined;
      observedConversation = undefined;
    }

    const link = document.querySelector('[role="navigation"] a[href$="#inbox"], .wT a[href$="#inbox"]');
    const counter = link?.closest(".aio, .TN, [role=treeitem]")?.querySelector(".bsU")?.textContent;
    const main = [...document.querySelectorAll('[role="main"]')].find(visible);
    const visibleRows = main && main.getAttribute("aria-busy") !== "true"
      ? [...main.querySelectorAll("tr.zA")].filter(visible) : [];
    const rows = new Map();
    const threadRows = new Map();
    const readIds = [];
    const unreadIds = [];
    for (const row of visibleRows) {
      const id = rowMessageId(row);
      const unread = row.classList.contains("zE");
      const threadId = rowThreadId(row);
      if (id && (unread || row.classList.contains("yO"))) rows.set(id, unread);
      if (threadId && (unread || row.classList.contains("yO"))) threadRows.set(threadId, unread);
    }

    if (!document.hidden && visibleRows.length) {
      const previous = observedListRoute === location.hash ? observedRows : new Map();
      for (const [id, unread] of rows) {
        if (!unread && previous.get(id) !== false) readIds.push(id);
        if (unread && previous.get(id) === false && !force) unreadIds.push(id);
      }
      for (const [threadId, unread] of threadRows) {
        // A read row can also correlate to the thread's first message.
        // The worker applies it only if the Primary feed has that exact ID.
        if (!unread && previous.get(threadId) !== false) readIds.push(threadId);
      }
      observedRows = new Map([...threadRows, ...rows]);
      observedListRoute = location.hash;
      observedConversation = undefined;
    } else if (!document.hidden && main && !inbox && main.getAttribute("aria-busy") !== "true") {
      const conversation = conversationDetails(main);
      if (conversation) {
        const previous = observedConversation;
        const sameThread = previous?.key === conversation.key;
        // An old detail can remain on screen briefly after the URL changes.
        if (!sameThread || previous.hash === location.hash) {
          const old = new Set(sameThread ? previous.ids : []);
          readIds.push(...conversation.ids.filter(id => !old.has(id)));
          observedConversation = { ...conversation, hash: location.hash };
        }
      }
    }
    const state = JSON.stringify([
      email, location.hash, counter, link?.getAttribute("aria-label"), inbox && document.title,
      [...threadRows], [...rows], observedConversation?.ids
    ]);
    const changed = state !== observed;
    if (force || changed || readIds.length || unreadIds.length) refresh(email, readIds, unreadIds);
    if (changed && (observed || !inbox)) {
      // Gmail can update its DOM before the Atom feed reflects the change.
      clearTimeout(retryTimer);
      retryTimer = setTimeout(() => {
        if (state === observed) refresh(email);
      }, 4000);
    }
    observed = state;
  }

  function schedule() {
    if (scanTimer) return;
    scanTimer = setTimeout(() => {
      scanTimer = undefined;
      scan();
    }, 300);
  }

  const observer = new MutationObserver(schedule);
  observer.observe(document.documentElement, {
    childList: true, characterData: true, subtree: true, attributes: true,
    attributeFilter: [
      "class", "title", "aria-label", "aria-hidden", "aria-busy", "hidden", "style", "href",
      "data-legacy-thread-id", "data-message-id", "data-legacy-message-id", "data-legacy-last-message-id"
    ]
  });
  window.addEventListener("hashchange", schedule);
  window.addEventListener("pageshow", event => { if (event.persisted) scan(true); });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) scan(true); });
  scan();
})();
