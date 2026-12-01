import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { showUnread, unreadLabel } from "../extension-web/badge.js";

test("uses the inbox's displayed total, falling back to its label or title", () => {
  assert.equal(unreadLabel({sidebar: "2,345", description: "Inbox 40 unread", heading: "Inbox (7)"}), "2345");
  assert.equal(unreadLabel({sidebar: "", description: "收件箱中有 36 个未读会话"}), "36");
  assert.equal(unreadLabel({heading: "Inbox (12)"}), "12");
  assert.equal(unreadLabel({heading: "(45) Inbox"}), "45");
  assert.equal(unreadLabel({sidebar: "0", heading: "Inbox (1)"}), "0");
});

test("handles localized digits, separators and bounds without inventing an exact count", () => {
  assert.equal(unreadLabel({heading: "收件箱（９９＋）"}), "99+");
  assert.equal(unreadLabel({sidebar: "۱٬۲۳۴"}), "1234");
  assert.equal(unreadLabel({sidebar: "1\u202f350"}), "1350");
});

test("an unavailable count yields an empty badge", () => {
  assert.equal(unreadLabel(), "");
  assert.equal(unreadLabel({heading: "收件箱"}), "");
  assert.equal(unreadLabel({heading: "收件箱 (加载中)"}), "");
  assert.equal(unreadLabel({sidebar: "加载中", description: "1 of 50"}), "");
});

test("uses Chrome’s native badge with the brighter red background", async t => {
  const root = new URL("../extension-web/", import.meta.url);
  const manifest = JSON.parse(readFileSync(new URL("manifest.json", root)));
  for (const [size, grayPath] of Object.entries(manifest.action.default_icon)) {
    const colorPath = manifest.icons[size];
    assert.notEqual(colorPath, grayPath);
    for (const path of [grayPath, colorPath]) {
      const png = readFileSync(new URL(path, root));
      assert.equal(png.readUInt32BE(16), Number(size));
      assert.equal(png.readUInt32BE(20), Number(size));
    }
  }
  const icons = [], badges = [], colors = [], popupStates = [];
  globalThis.chrome = {
    runtime: { getManifest: () => manifest },
    action: {
      setIcon: ({ path }) => icons.push(path),
      setBadgeText: ({ text }) => badges.push(text),
      setBadgeTextColor() {}, setBadgeBackgroundColor: ({ color }) => colors.push(color), setTitle() {}
    },
    storage: { session: { set: ({ hasUnread }) => popupStates.push(hasUnread) } }
  };
  t.after(() => { delete globalThis.chrome; });
  for (const count of [undefined, "1", "12", "1,235", "0", "2", undefined]) {
    await showUnread({ sidebar: count });
  }
  const gray = manifest.action.default_icon, red = manifest.icons;
  assert.deepEqual(icons, [gray, red, gray, red, gray]);
  assert.deepEqual(popupStates, [false, true, false, true, false]);
  assert.deepEqual(badges, ["", "1", "12", "999+", "", "2", ""]);
  assert.deepEqual(colors, Array(7).fill("#D93025"));
});
