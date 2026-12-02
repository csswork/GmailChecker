import { previewKey, readApiAccounts } from "./api-accounts.js";
import { normalizeCategories, scopeName } from "./categories.js";
import {
  $, dayGroup, formatTime, fullTime, inboxUrl, mailRequest, plainHtml, senderLabel, setAvatar
} from "./ui-common.js";

const SVG = "http://www.w3.org/2000/svg";
const state = {
  email: undefined,
  account: null,
  scope: "inbox",
  query: "",
  entries: [],
  nextPageToken: null,
  loading: false,
  loaded: false,
  error: "",
  generation: 0,
  opened: null,
  busy: false,
  previewCursor: undefined,
  categories: ""
};
let renderedAccounts;
let searchTimer;
// First page of each recently viewed tab or search, shown instantly while it refreshes.
const views = new Map();
const viewKey = () => JSON.stringify([state.account?.email, state.categories, state.scope, state.query]);

const threadUrl = (email, entry) => "https://mail.google.com/mail/?authuser=" + encodeURIComponent(email) +
  "#all/" + encodeURIComponent(entry.threadId || entry.id);

function showIssue(message) {
  $("issue").textContent = message || "";
  $("issue-box").hidden = !message;
}

function icon(name, className) {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("class", className);
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS(SVG, "use");
  use.setAttribute("href", "ui-icons.svg#" + name);
  svg.append(use);
  return svg;
}

function messageItem(entry, email, readable) {
  const item = $("message-template").content.cloneNode(true);
  const link = item.querySelector("a");
  link.href = readable ? threadUrl(email, entry) : inboxUrl(email);
  link.dataset.messageId = entry.id;
  link.classList.add(entry.unread === false ? "read" : "unread");
  link.title = readable ? "阅读邮件（按住 ⌘/Ctrl 在 Gmail 打开）" : "打开 Gmail 收件箱";
  if (readable) {
    link.onclick = event => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      void openMail(entry);
    };
  }
  setAvatar(item.querySelector(".avatar"), entry.sender);
  const sender = item.querySelector(".sender");
  sender.textContent = senderLabel(entry.sender);
  sender.title = entry.sender || "";
  item.querySelector(".subject").textContent = entry.subject || "（无主题）";
  const summary = item.querySelector(".summary-text");
  summary.textContent = entry.summary || "";
  summary.hidden = !entry.summary;
  const time = item.querySelector("time");
  if (Number.isFinite(entry.time)) {
    time.dateTime = new Date(entry.time).toISOString();
    time.textContent = formatTime(entry.time);
    time.title = fullTime(entry.time);
  } else {
    time.hidden = true;
  }
  if (entry.starred) link.querySelector(".message-main").before(icon("star-fill", "flag"));
  return item;
}

function renderList(entries, email, readable) {
  const now = new Date();
  const items = document.createDocumentFragment();
  let group;
  for (const entry of entries) {
    const label = readable ? dayGroup(entry.time, now) : null;
    if (label && label !== group) {
      group = label;
      const heading = document.createElement("li");
      heading.className = "day";
      heading.setAttribute("role", "presentation");
      heading.textContent = label;
      items.append(heading);
    }
    items.append(messageItem(entry, email, readable));
  }
  $("messages").replaceChildren(items);
}

function renderListState() {
  const readable = Boolean(state.account);
  const { entries, loading, loaded, error } = state;
  $("skeleton").hidden = !(loading && !entries.length);
  $("empty").hidden = loading || entries.length > 0 || (!loaded && !error);
  const searching = Boolean(state.query);
  $("empty-title").textContent = error ? "暂时无法读取邮件"
    : searching ? "没有找到匹配的邮件"
    : { inbox: "收件箱是空的", unread: "全部读完了", read: "还没有已读邮件", starred: "还没有星标邮件" }[state.scope];
  $("empty-text").textContent = error ? error
    : searching ? "换个关键词，或切换到其他分类试试。"
    : { inbox: "新邮件到达后会出现在这里。", unread: "所选分类里没有未读邮件。", read: "读过的邮件会出现在这里。",
      starred: "在邮件中点亮星标，方便以后找到。" }[state.scope];
  $("load-more-box").hidden = !readable || !state.nextPageToken || (!loaded && !entries.length);
  $("load-more").disabled = loading;
  $("load-more").textContent = loading && entries.length ? "正在加载…" : "加载更多";
  $("list-end").hidden = !readable || !loaded || loading || Boolean(state.nextPageToken) || entries.length < 10;
  $("refresh").className = "icon-btn" + (loading ? " busy" : "");
}

async function load(reset) {
  const account = state.account;
  if (!account) return;
  const generation = reset ? ++state.generation : state.generation;
  if (!reset && (state.loading || !state.nextPageToken)) return;
  state.loading = true;
  state.error = "";
  const key = viewKey();
  if (reset) {
    const seen = views.get(key);
    state.entries = seen?.entries || [];
    state.nextPageToken = seen?.nextPageToken || null;
    state.loaded = Boolean(seen);
    renderList(state.entries, account.email, true);
    $("new-mail").hidden = true;
  }
  renderListState();
  try {
    const data = await mailRequest("recent-messages", { email: account.email }, {
      scope: state.scope, query: state.query, pageToken: reset ? undefined : state.nextPageToken
    });
    if (generation !== state.generation || account.email !== state.account?.email) return;
    const known = new Set(reset ? [] : state.entries.map(entry => entry.id));
    state.entries = [...(reset ? [] : state.entries), ...data.entries.filter(entry => !known.has(entry.id))];
    state.nextPageToken = data.nextPageToken;
    state.loaded = true;
    if (reset) {
      views.delete(key);
      views.set(key, { entries: data.entries, nextPageToken: data.nextPageToken });
      if (views.size > 20) views.delete(views.keys().next().value);
    }
    showIssue("");
    renderList(state.entries, account.email, true);
  } catch (error) {
    if (generation !== state.generation) return;
    // Keep what is already on screen and report the failure above it.
    if (state.entries.length) showIssue(error.message);
    else state.error = error.message;
    state.loaded = true;
  } finally {
    if (generation === state.generation) {
      state.loading = false;
      renderListState();
    }
  }
}

function setScope(scope) {
  if (scope === state.scope) return;
  state.scope = scope;
  $("search").placeholder = scope === "starred" ? "在星标邮件中搜索" : "在" + $("search").dataset.scope + "中搜索";
  for (const tab of document.querySelectorAll("[role=tab]")) {
    tab.setAttribute("aria-selected", String(tab.dataset.scope === scope));
  }
  scrollTo({ top: 0 });
  void load(true);
}

function setQuery(query) {
  query = query.trim();
  $("search-clear").hidden = !$("search").value;
  if (query === state.query) return;
  state.query = query;
  void load(true);
}

async function render() {
  const [local, session, accounts] = await Promise.all([
    chrome.storage.local.get(["watch", "issue", "activeApiAccount"]),
    chrome.storage.session.get(["hasUnread", "unreadPreview"]),
    readApiAccounts()
  ]);
  const chosen = accounts.find(item => item.email === local.activeApiAccount) || accounts[0];
  const account = chosen && !chosen.needsAuth ? chosen : null;
  const watch = chosen ? { email: chosen.email } : local.watch;
  const previewName = chosen && previewKey(chosen.email);
  const preview = previewName ? (await chrome.storage.session.get(previewName))[previewName] : session.unreadPreview;

  // Accounts.
  $("accounts-wrap").hidden = accounts.length < 2;
  if (accounts.length > 1) {
    const signature = JSON.stringify(accounts.map(item => item.email));
    if (signature !== renderedAccounts) {
      $("accounts").replaceChildren(...accounts.map(item => {
        const option = document.createElement("option");
        option.value = item.email;
        option.textContent = item.email + (item.needsAuth ? "（需重新连接）" : "");
        return option;
      }));
      renderedAccounts = signature;
    }
    $("accounts").value = chosen.email;
  }
  $("account").hidden = accounts.length > 1 || !watch?.email;
  $("account").textContent = watch?.email || "";
  $("mail-icon").src = session.hasUnread ? "icons/mail-128.png" : "icons/idle-128.png";
  $("open-gmail").href = inboxUrl(watch?.email);
  $("compose").href = inboxUrl(watch?.email) + "?compose=new";
  $("compose").hidden = !watch?.email;

  const switched = (account?.email ?? null) !== (state.account?.email ?? null) || chosen?.email !== state.email;
  const categories = JSON.stringify(normalizeCategories(chosen?.categories));
  const recategorized = !switched && account && categories !== state.categories;
  state.email = chosen?.email;
  state.account = account;
  state.categories = categories;
  const scope = scopeName(chosen?.categories);
  $("search").placeholder = state.scope === "starred" ? "在星标邮件中搜索" : "在" + scope + "中搜索";
  $("search").dataset.scope = scope;
  if (switched) {
    state.opened = null;
    state.entries = [];
    state.loaded = false;
    state.previewCursor = preview?.cursor;
    $("messages").replaceChildren();
  }

  // Modes: full API browsing, web-login preview, or setup.
  const fallback = !account && Boolean(watch) && !chosen;
  const setup = !account && !fallback;
  $("setup").hidden = !setup;
  $("setup-title").textContent = chosen?.needsAuth ? "需要重新连接" : "在侧边栏浏览邮件";
  $("setup-text").textContent = chosen?.needsAuth
    ? chosen.email + " 的授权已失效。重新连接后即可继续浏览邮件。"
    : watch ? "当前使用网页登录提醒。连接 Gmail 后，可以在这里浏览、搜索和阅读最近的邮件。"
    : "连接 Gmail 后，可以在这里浏览、搜索和阅读最近的邮件。";
  $("connect").textContent = chosen?.needsAuth ? "重新连接 Gmail" : "连接 Gmail";
  $("connect").dataset.email = chosen?.needsAuth ? chosen.email : "";
  $("tools").hidden = !account || Boolean(state.opened);
  $("refresh").hidden = !account || Boolean(state.opened);
  $("list-view").hidden = setup || Boolean(state.opened);
  $("mail-detail").hidden = !state.opened;
  $("fallback-label").hidden = !fallback;
  if (fallback) showIssue(local.issue);
  else if (switched) showIssue("");

  if (fallback) {
    const entries = preview?.email === watch.email ? preview.entries || [] : [];
    state.entries = entries;
    state.loaded = Boolean(preview);
    state.nextPageToken = null;
    renderList(entries, watch.email, false);
    $("fallback-label").textContent = "未读预览 · 连接 Gmail 后可浏览全部最近邮件";
    renderListState();
    return;
  }
  if (!account) return;
  if (switched || recategorized) {
    void load(true);
    return;
  }
  // New mail or read-state changes arrive as a new unread snapshot.
  if (preview?.cursor && preview.cursor !== state.previewCursor) {
    state.previewCursor = preview.cursor;
    if (!state.opened && scrollY < 80 && !state.loading) void load(true);
    else $("new-mail").hidden = false;
  }
  renderListState();
  renderReader();
}

function updateHeadHeight() {
  document.documentElement.style.setProperty("--head-h", $("panel-head").offsetHeight + "px");
}

/* ---------- Reader ---------- */

function mailStatus(message) {
  $("mail-status").textContent = message;
  $("mail-status").hidden = !message;
}

function showSender(from) {
  const label = senderLabel(from);
  $("mail-from-name").textContent = from ? label : "";
  const address = from?.match(/<([^<>\s]+)>$/)?.[1] || (from !== label ? from : "");
  $("mail-from").textContent = address || "";
  if (from) setAvatar($("mail-avatar"), from);
  $("mail-sender").hidden = !from;
}

function renderReader() {
  const mail = state.opened;
  if (!mail) return;
  const detail = mail.detail;
  const canModify = Boolean(state.account?.canModify);
  $("mail-read").hidden = !canModify || !detail?.unread;
  $("mail-star").hidden = !canModify || !detail;
  const starLabel = detail?.starred ? "取消星标" : "加星标";
  $("mail-star").setAttribute("aria-label", starLabel);
  $("mail-star").title = starLabel;
  $("mail-star").setAttribute("aria-pressed", String(Boolean(detail?.starred)));
  $("mail-star-icon").setAttribute("href", "ui-icons.svg#" + (detail?.starred ? "star-fill" : "star"));
  $("reply-form").hidden = !canModify || !detail?.replyTo;
  $("reply-recipient").textContent = detail?.replyTo ? mail.email + " → " + detail.replyTo : "";
  for (const id of ["mail-read", "mail-star", "reply-send", "mail-back"]) $(id).disabled = state.busy;
}

async function openMail(entry) {
  const mail = { email: state.account.email, id: entry.id, entry, scroll: scrollY };
  state.opened = mail;
  $("mail-subject").textContent = entry.subject || "（无主题）";
  showSender(entry.sender);
  $("mail-body").textContent = "正在读取正文…";
  $("mail-open").href = threadUrl(mail.email, entry);
  $("reply-text").value = "";
  mailStatus("");
  $("tools").hidden = true;
  $("refresh").hidden = true;
  $("list-view").hidden = true;
  $("mail-detail").hidden = false;
  updateHeadHeight();
  scrollTo({ top: 0 });
  renderReader();
  $("mail-back").focus();
  try {
    mail.detail = await mailRequest("message-detail", mail);
    if (state.opened !== mail) return;
    const { subject, from, body, html } = mail.detail;
    $("mail-subject").textContent = subject || "（无主题）";
    showSender(from);
    $("mail-body").textContent = (html ? plainHtml(body) : body) || "暂无可显示的正文。";
    renderReader();
    // Reading the message here counts as reading it, as in Gmail.
    if (mail.detail.unread && state.account?.canModify) void markOpenedRead(mail);
  } catch (error) {
    if (state.opened !== mail) return;
    $("mail-body").textContent = "";
    mailStatus(error.message);
  }
}

function closeMail() {
  const mail = state.opened;
  if (!mail || state.busy) return;
  state.opened = null;
  $("mail-detail").hidden = true;
  $("list-view").hidden = false;
  $("tools").hidden = false;
  $("refresh").hidden = false;
  updateHeadHeight();
  renderList(state.entries, mail.email, true);
  renderListState();
  scrollTo({ top: mail.scroll });
  [...$("messages").querySelectorAll("a")].find(link => link.dataset.messageId === mail.id)?.focus({ preventScroll: true });
}

// Apply a label change to the reader, the list and the cached tabs.
function applyLabels(mail, data) {
  Object.assign(mail.detail, data);
  Object.assign(mail.entry, { unread: data.unread, starred: data.starred });
  for (const view of views.values()) {
    const seen = view.entries.find(entry => entry.id === mail.id);
    if (seen) Object.assign(seen, { unread: data.unread, starred: data.starred });
  }
}

async function markOpenedRead(mail) {
  try {
    applyLabels(mail, await mailRequest("mark-read", mail));
    if (state.opened === mail) renderReader();
    else if (!state.opened && state.account) renderList(state.entries, state.account.email, true);
  } catch (error) {
    if (state.opened === mail) mailStatus("未能自动标为已读：" + error.message);
  }
}

async function changeMail(command, fields) {
  const mail = state.opened;
  if (!mail?.detail || state.busy) return;
  state.busy = true;
  mailStatus("处理中…");
  renderReader();
  try {
    const data = await mailRequest(command, mail, fields);
    if (state.opened !== mail) return;
    if (command === "send-reply") {
      $("reply-text").value = "";
      mailStatus("回复已发送。");
    } else {
      applyLabels(mail, data);
      mailStatus(command === "mark-read" ? "已标记为已读。" : data.starred ? "已加星标。" : "已取消星标。");
    }
  } catch (error) {
    if (state.opened === mail) mailStatus(error.message);
  } finally {
    state.busy = false;
    renderReader();
  }
}

/* ---------- Events ---------- */

for (const tab of document.querySelectorAll("[role=tab]")) {
  tab.onclick = () => setScope(tab.dataset.scope);
}
document.querySelector("[role=tablist]").onkeydown = event => {
  if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
  const tabs = [...document.querySelectorAll("[role=tab]")];
  const index = tabs.findIndex(tab => tab.dataset.scope === state.scope);
  const next = tabs[(index + (event.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length];
  next.focus();
  setScope(next.dataset.scope);
};
$("search").oninput = () => {
  clearTimeout(searchTimer);
  $("search-clear").hidden = !$("search").value;
  searchTimer = setTimeout(() => setQuery($("search").value), 450);
};
$("search").onkeydown = event => {
  if (event.key === "Escape" && $("search").value) {
    event.preventDefault();
    $("search").value = "";
    clearTimeout(searchTimer);
    setQuery("");
  }
};
$("search-form").onsubmit = event => {
  event.preventDefault();
  clearTimeout(searchTimer);
  setQuery($("search").value);
};
$("search-clear").onclick = () => {
  $("search").value = "";
  clearTimeout(searchTimer);
  setQuery("");
  $("search").focus();
};
$("refresh").onclick = async () => {
  await chrome.runtime.sendMessage({ action: "check", email: state.account?.email }).catch(() => null);
  void load(true);
};
$("new-mail").onclick = () => {
  scrollTo({ top: 0 });
  void load(true);
};
$("load-more").onclick = () => load(false);
$("connect").onclick = async () => {
  $("connect").disabled = true;
  const reply = await chrome.runtime.sendMessage({ action: "authorize", email: $("connect").dataset.email || undefined })
    .catch(() => null);
  $("connect").disabled = false;
  showIssue(reply?.ok ? "" : reply?.error || "后台未响应，请重试。");
};
$("accounts").onchange = event => chrome.storage.local.set({ activeApiAccount: event.target.value });
$("mail-back").onclick = closeMail;
$("mail-read").onclick = () => changeMail("mark-read");
$("mail-star").onclick = () => changeMail("set-star", { starred: !state.opened.detail.starred });
$("reply-form").onsubmit = event => {
  event.preventDefault();
  const recipient = state.opened?.detail?.replyTo;
  const text = $("reply-text").value;
  if (recipient && text.trim()) void changeMail("send-reply", { recipient, text });
};
$("reply-text").onkeydown = event => {
  if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) $("reply-form").requestSubmit();
};
document.addEventListener("keydown", event => {
  if (event.defaultPrevented) return;
  if (event.key === "Escape" && state.opened) {
    event.preventDefault();
    closeMail();
  } else if (event.key === "/" && !state.opened && !$("tools").hidden &&
      !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) {
    event.preventDefault();
    $("search").focus();
  }
});

// Load the next page shortly before the end of the list comes into view.
new IntersectionObserver(([entry]) => {
  if (entry.isIntersecting && state.loaded && !state.opened) void load(false);
}, { rootMargin: "300px" }).observe($("load-more-box"));
new ResizeObserver(updateHeadHeight).observe($("panel-head"));

chrome.storage.onChanged.addListener((changes, area) => {
  const keys = Object.keys(changes);
  if (area === "local" && (changes.watch || changes.issue || changes.apiAccounts || changes.activeApiAccount ||
      keys.some(key => key.startsWith("apiAccount:"))) ||
      area === "session" && (changes.hasUnread || changes.unreadPreview ||
      keys.some(key => key.startsWith("apiPreview:")))) void render();
});
// Relative times ("3 分钟前") stay current while the panel is open.
setInterval(() => {
  if (!state.opened && state.account && state.entries.length && !$("messages").contains(document.activeElement)) renderList(state.entries, state.account.email, true);
}, 60000);
void render();
