// Gmail inbox categories ("tabs"). Each connected account chooses which ones it watches; the default is Primary.
export const CATEGORIES = [
  { id: "primary", name: "主要" },
  { id: "social", name: "社交" },
  { id: "promotions", name: "推广" },
  { id: "updates", name: "动态" },
  { id: "forums", name: "论坛" }
];
const IDS = CATEGORIES.map(category => category.id);
export const DEFAULT_CATEGORIES = ["primary"];

// A valid, non-empty selection in display order. Anything else falls back to Primary.
export function normalizeCategories(value) {
  const chosen = Array.isArray(value) ? IDS.filter(id => value.includes(id)) : [];
  return chosen.length ? chosen : [...DEFAULT_CATEGORIES];
}

export function isCategoryList(value) {
  return Array.isArray(value) && value.length > 0 && value.length <= IDS.length &&
    value.every(id => IDS.includes(id)) && new Set(value).size === value.length;
}

// Gmail search clause. All categories need no filter; several are OR-ed with braces.
export function categoryClause(value) {
  const chosen = normalizeCategories(value);
  if (chosen.length === IDS.length) return "";
  const terms = chosen.map(id => "category:" + id);
  return terms.length === 1 ? terms[0] : "{" + terms.join(" ") + "}";
}

export function inboxQuery(value, extra = "") {
  return ["in:inbox", categoryClause(value), extra].filter(Boolean).join(" ");
}

export function scopeName(value) {
  const chosen = normalizeCategories(value);
  if (chosen.length === IDS.length) return "全部收件箱";
  if (chosen.length === 1) return CATEGORIES.find(category => category.id === chosen[0]).name + "收件箱";
  return chosen.map(id => CATEGORIES.find(category => category.id === id).name).join("、");
}
