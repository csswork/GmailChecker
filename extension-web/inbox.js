// Chrome serializes this function into the selected tab's isolated world.
// Keep its dependencies inside the function and inspect only the inbox list.
export function readInbox(expectedEmail) {
  const error = issue => ({ issue });
  if (location.origin !== "https://mail.google.com" ||
      !/^\/mail\/(?:u\/[^/]+\/)?$/.test(location.pathname)) {
    return error("请在固定标签页打开收件箱第一页。");
  }
  if (!navigator.onLine) return error("当前处于离线状态。");
  const emailPattern = /[\w.!#$%&'*+/=?^_`{|}~-]+@[\w.-]+\.[\w-]+/i;
  const accountLink = document.querySelector('a[href*="accounts.google.com/SignOutOptions"]');
  const label = accountLink?.getAttribute("aria-label") || accountLink?.title || "";
  // Only use the account suffix of Gmail's title, never search a subject for an address.
  const titleSuffix = document.title.split(/\s+[-–—]\s+/).at(-2) || "";
  const email = (label.match(emailPattern)?.[0] || titleSuffix.match(emailPattern)?.[0])?.toLowerCase();
  if (!email) return error("等待 Gmail 显示当前账号。请确认已登录并打开收件箱。");
  if (expectedEmail && email !== expectedEmail) return error("当前标签页的账号已改变，请切回已连接的邮箱。");

  const link = document.querySelector('[role="navigation"] a[href$="#inbox"], .wT a[href$="#inbox"]');
  const labelRow = link?.closest(".aio, .TN, [role=treeitem]");
  const isInbox = ["", "#inbox"].includes(location.hash);
  const counter = {
    sidebar: labelRow?.querySelector(".bsU")?.textContent,
    description: link?.getAttribute("aria-label"),
    heading: isInbox ? document.title.split(/\s+[-–—]\s+/, 1)[0] : ""
  };
  if (!isInbox) {
    return {
      needsInbox: true, counter,
      issue: expectedEmail
        ? "固定标签页已离开收件箱。打开同一账号的收件箱第一页，即可继续检查新来信。"
        : "请先打开要绑定的收件箱第一页。"
    };
  }
  const visible = el => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
  const main = [...document.querySelectorAll('[role="main"]')].find(visible);
  if (!main || main.getAttribute("aria-busy") === "true") return { issue: "正在等待收件箱加载。", counter };
  const tabs = [...main.querySelectorAll('[role="tab"]')].filter(visible);
  const view = tabs.findIndex(el => el.getAttribute("aria-selected") === "true");
  const rows = [];
  const preview = [];
  const clean = text => (text || "").replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, " ").trim().slice(0, 180);
  for (const tr of main.querySelectorAll("tr.zA")) {
    if (!visible(tr)) continue;
    const idNode = tr.matches("[data-legacy-thread-id], [data-thread-id]") ? tr :
      tr.querySelector("[data-legacy-thread-id], [data-thread-id]");
    const id = idNode?.dataset.legacyThreadId || idNode?.dataset.threadId;
    const senderCell = tr.querySelector(".yW");
    if (senderCell?.querySelector(".boq") && !senderCell.querySelector("[email]")) continue; // draft only
    const contacts = [...(senderCell?.querySelectorAll("[email]") || [])];
    if (!id || !contacts.length) return { issue: "暂时无法识别邮件列表。请使用 Gmail 标准收件箱视图，再点「立即检查」。", counter };
    const people = new Map();
    for (const el of contacts) {
      const address = clean(el.getAttribute("email"));
      if (!address) continue;
      const name = clean(el.getAttribute("name") || el.textContent);
      people.set(address.toLowerCase(), name && name !== address ? name + " <" + address + ">" : address);
    }
    const count = Number(senderCell.querySelector(".bx0")?.textContent.match(/\d+/)?.[0]) || 1;
    const date = tr.querySelector("td.xW [title], td.yf .apm [title]")?.title || "";
    const time = /\d{4}/.test(date) ? Date.parse(date) : NaN;
    const names = [...people.values()];
    const row = {
      id, count, latest: tr.querySelector("[data-legacy-last-message-id]")?.dataset.legacyLastMessageId || "",
      time: Number.isFinite(time) ? time : null,
      sender: people.size > 1 ? "会话参与者 · " + names.slice(0, 3).join("、") : names[0]
    };
    rows.push(row);

    if (preview.length < 20 && tr.matches(".zE")) {
      const legacyId = tr.dataset.legacyThreadId || tr.querySelector("[data-legacy-thread-id]")?.dataset.legacyThreadId;
      if (/^[a-f\d]{1,16}$/i.test(legacyId || "")) {
        const url = new URL("/mail/", location.origin);
        url.searchParams.set("authuser", email);
        url.hash = "inbox/" + legacyId;
        preview.push({
          id,
          sender: row.sender || "未知发件人",
          subject: clean(tr.querySelector(".bog")?.textContent) || "（无主题）",
          summary: clean(tr.querySelector(".y2")?.textContent).replace(/^[-–—]\s+/, ""),
          url: url.href,
          time: row.time
        });
      }
    }
  }
  const empty = () => [...main.querySelectorAll("td.TC, .aRv, .aRu")].some(el =>
    visible(el) && (el.matches("td.TC") || /\bempty\b|no (?:mail|messages|conversations)|没有|沒有|为空|為空|空空/.test(el.textContent.toLowerCase()))
  );
  if (!rows.length && !empty()) {
    return { issue: "正在等待可识别的收件箱列表或空收件箱提示。", counter };
  }
  return { email, path: location.pathname, view, rows, counter, preview };
}
