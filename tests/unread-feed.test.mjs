import test from "node:test";
import assert from "node:assert/strict";
import { gmailEntryUrl, readFeed, scanFeed } from "../extension-web/feed.js";

const account = { email: "owner@example.org", path: "/mail/u/2/" };
const row = (id, time) => ({ id, time, sender: id + "@example.org" });

test("an Atom alternate link opens the specific message in the verified Gmail account", () => {
  const detail = gmailEntryUrl(
    "https://mail.google.com/mail?account_id=owner%40example.org&message_id=18f2c9a1b123abcd&view=conv&extsrc=atom&extra=1",
    account.email
  );
  const url = new URL(detail);
  assert.equal(url.origin + url.pathname, "https://mail.google.com/mail");
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    account_id: account.email, message_id: "18f2c9a1b123abcd", view: "conv", extsrc: "atom"
  });
});

test("an invalid or cross-account Gmail link cannot become a preview destination", () => {
  const id = "message_id=18f2c9a1b123abcd";
  for (const href of [
    "", "javascript:alert(1)", "https://example.org/mail?" + id,
    "https://mail.google.com.evil.example/mail?" + id,
    "https://mail.google.com/url?" + id,
    "https://mail.google.com/mail?account_id=other%40example.org&" + id,
    "https://mail.google.com/mail?" + id + "&" + id,
    "https://mail.google.com/mail?message_id=not-a-message"
  ]) assert.equal(gmailEntryUrl(href, account.email), "");
});

test("a switch from a bound tab starts silently and isolates the two ID formats", () => {
  const pageWatch = { ...account, seen: [{ id: "thread" }], lastCheck: 500 };
  const snapshot = { entries: [row("old", 0)], count: "30" };
  const { next, arrivals } = scanFeed(pageWatch, snapshot, 1000);
  assert.deepEqual(arrivals, []);
  assert.deepEqual(next.seen, ["old"]);
  assert.equal(next.email, pageWatch.email);
  assert.equal(next.mode, "feed");
  assert.equal(next.feedScope, "primary");
  assert.deepEqual(scanFeed({ ...pageWatch, mode: "feed", seen: [] }, { entries: [row("existing", 1000)] }, 2000).arrivals, []);
});

test("new arrivals are delivered once, and old messages reappearing as unread stay quiet", () => {
  const initial = scanFeed(account, { entries: [] }, 1250).next;
  const entries = [row("new", 1000), row("old", 0), row("new", 1000)];
  const { next, arrivals } = scanFeed(initial, { entries }, 2000);
  assert.deepEqual(arrivals, ["new@example.org"]);
  const empty = scanFeed(next, { entries: [] }, 3000).next;
  assert.deepEqual(scanFeed(empty, { entries }, 4000).arrivals, []);
  assert.deepEqual(scanFeed(empty, { entries: [row("offline", 4000)] }, 9000).arrivals, ["offline@example.org"]);
});

test("a Gmail page refresh before the feed catches up does not hide a new delivery", () => {
  const initial = scanFeed(account, { entries: [] }, 1000).next;
  const early = scanFeed(initial, { entries: [] }, 3000, true).next;
  assert.equal(early.lastCheck, 3000);
  const updated = { entries: [row("new", 2000)] };
  const { next, arrivals } = scanFeed(early, updated, 7000, true);
  assert.deepEqual(arrivals, ["new@example.org"]);
  assert.deepEqual(scanFeed(next, updated, 8000).arrivals, []);
  const afterRegular = scanFeed(next, updated, 8000).next;
  assert.deepEqual(scanFeed(afterRegular, { entries: [row("old", 4000)] }, 9000, true).arrivals, []);
});

test("signed-out redirects, failed authorization and temporary errors never go to the parser", async t => {
  for (const [status, error] of [[200, /登录/], [401, /登录/], [503, /503/]]) {
    const fetch = t.mock.method(globalThis, "fetch", async () => ({ status, ok: status === 200, url: "https://accounts.google.com/" }));
    await assert.rejects(() => readFeed(account), error);
    const [url, options] = fetch.mock.calls[0].arguments;
    assert.equal(decodeURIComponent(url.origin + url.pathname), "https://mail.google.com/mail/u/2/feed/atom/^sq_ig_i_personal");
    assert.equal(url.search, "");
    assert.equal(options.credentials, "include");
    assert.equal(options.redirect, "follow");
    fetch.mock.restore();
  }
});
