// Gmail can localize digits, grouping separators and parentheses, or show a
// lower bound such as "99+". Keep that bound when presenting the count.
function normalize(text = "") {
  return (text || "").normalize("NFKC")
    .replace(/[\u200e\u200f\u061c]/g, "")
    .replace(/[٠-٩۰-۹]/g, digit => String(digit.charCodeAt(0) & 15))
    .trim();
}

export function unreadLabel(counter) {
  if (!counter) return "";
  const description = normalize(counter.description);
  const numbers = description.match(/\d+(?:[,. '’٬]\d+)*\+?/g) || [];
  const heading = normalize(counter.heading);
  const titleCount = heading.match(/\(([^()]*)\)$/)?.[1] ?? heading.match(/^\(([^()]*)\)/)?.[1];
  for (const candidate of [normalize(counter.sidebar), numbers.length === 1 ? numbers[0] : "", titleCount]) {
    const value = candidate?.trim();
    if (value && /^\d+(?:[,. '’٬]\d{2,3})*\+?$/.test(value)) return value.replace(/[^\d+]/g, "");
  }
  return "";
}

let iconHasUnread;

export async function showUnread(counter, folder = "收件箱") {
  const count = unreadLabel(counter);
  const number = parseInt(count, 10);
  const hasUnread = number > 0;
  let text = hasUnread ? count : "";
  if (number > 999) text = "999+";
  const manifest = chrome.runtime.getManifest();
  const title = count ? "GmailChecker · " + folder + "未读 " + count : manifest.action.default_title;
  if (iconHasUnread !== hasUnread) {
    await chrome.action.setIcon({ path: hasUnread ? manifest.icons : manifest.action.default_icon });
    await chrome.storage.session.set({ hasUnread });
    iconHasUnread = hasUnread;
  }
  await Promise.all([
    chrome.action.setBadgeBackgroundColor({ color: "#D93025" }),
    chrome.action.setBadgeTextColor({ color: "#FFFFFF" }),
    chrome.action.setBadgeText({ text }),
    chrome.action.setTitle({ title })
  ]);
}
