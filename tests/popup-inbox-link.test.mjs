import test from "node:test";
import assert from "node:assert/strict";

test("popup mail rows open the bound account's inbox list", async t => {
  const email = "owner+inbox@example.test";
  const nodes = new Map();
  const element = () => ({ dataset: {}, scrollTop: 0 });
  const getElementById = id => {
    if (!nodes.has(id)) nodes.set(id, element());
    return nodes.get(id);
  };
  let items;
  Object.assign(getElementById("messages"), {
    contains: () => false,
    replaceChildren: fragment => { items = fragment.children; }
  });
  getElementById("message-template").content = {
    cloneNode() {
      const children = new Map();
      return { querySelector(selector) {
        if (!children.has(selector)) children.set(selector, element());
        return children.get(selector);
      } };
    }
  };
  globalThis.document = {
    getElementById, querySelectorAll: () => [],
    createDocumentFragment: () => ({
      children: [],
      append(child) { this.children.push(child); },
      get childElementCount() { return this.children.length; }
    })
  };
  globalThis.chrome = {
    tabs: { query: async () => [] },
    storage: {
      local: { get: async () => ({ watch: { email, mode: "feed" } }) },
      session: { get: async () => ({
        unreadPreview: { email, count: "2", entries: [
          { id: "one", url: "https://mail.google.com/mail?message_id=abc" },
          { id: "two" }
        ] }
      }) },
      onChanged: { addListener() {} }
    }
  };
  t.after(() => { delete globalThis.document; delete globalThis.chrome; });
  await import("../extension-web/popup.js");
  await new Promise(resolve => setImmediate(resolve));
  const links = items.map(item => item.querySelector("a"));
  assert.deepEqual(links.map(link => link.dataset.messageId), ["one", "two"]);
  for (const link of links) {
    const url = new URL(link.href);
    assert.equal(url.origin + url.pathname, "https://mail.google.com/mail/");
    assert.equal(url.searchParams.get("authuser"), email);
    assert.equal(url.searchParams.has("message_id"), false);
    assert.equal(url.hash, "#inbox");
  }
});
