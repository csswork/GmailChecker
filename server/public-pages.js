// Public pages (home, privacy, terms) in Chinese and English.
// The language comes from ?lang= when given, otherwise from the browser's Accept-Language header.

const SOURCE = "https://github.com/csswork/GmailChecker";
const LANGS = ["zh", "en"];

const copy = {
  zh: {
    htmlLang: "zh-CN",
    nav: { "/": "首页", "/privacy": "隐私政策", "/terms": "使用条款" },
    switchTo: "English",
    source: "源代码",
    tagline: "Gmail 收件提醒",
    footer: "开源 Chrome 扩展 · GPL-3.0",
    pages: {
      "/": {
        title: "GmailChecker",
        home: true,
        lead: "一个开源 Chrome 扩展。在工具栏显示 Gmail 主要收件箱的未读数，有新邮件时及时提醒，不用打开 Gmail 就能浏览和处理邮件。",
        cta: "查看源码与安装说明",
        secondary: "隐私政策",
        featuresTitle: "功能",
        features: [
          ["未读计数", "工具栏图标实时显示主要收件箱的未读邮件数。"],
          ["新邮件提醒", "新邮件到达时发出通知，可选提示音。"],
          ["邮件预览", "在弹窗或侧边栏中阅读邮件，打开即标为已读。"],
          ["快速操作", "授权后可标记已读、加星标、回复和写新邮件。"]
        ],
        stepsTitle: "开始使用",
        steps: [
          "安装扩展后，点击工具栏中的 GmailChecker 图标。",
          "点击「连接 Gmail」，选择你自己的 Google 帐号并授权。",
          "需要断开时，在扩展设置中选择「断开 Gmail」即可。"
        ]
      },
      "/privacy": {
        title: "隐私政策",
        lead: "GmailChecker 如何使用和保存你的 Gmail 数据。",
        body: `
          <p>GmailChecker 使用 Gmail 数据来显示未读数、检查新邮件、展示你打开的邮件，以及执行你在扩展中发起的操作。授权邮件操作后，扩展可以标记已读、管理星标、发送和回复邮件。</p>
          <h2>数据如何处理</h2>
          <p>Chrome 扩展直接向 Google 请求邮件数据。授权服务处理 OAuth、向 Google 查询邮箱地址并换发访问令牌。服务在 SQLite 中保存关联的邮箱地址、扩展安装标识和加密的刷新令牌。扩展在浏览器中保存帐号设置、检查进度和用于提醒的记录。启用推送时，授权服务也保存推送订阅并转发邮箱变更通知。</p>
          <p>GmailChecker 使用 Google API 获得的信息遵守 <a href="https://developers.google.com/terms/api-services-user-data-policy">Google API 服务用户数据政策</a>，包括有限使用要求。该扩展不使用 Gmail 数据投放广告，也不出售 Gmail 数据。</p>
          <h2>断开连接和删除授权</h2>
          <p>在扩展设置中选择「断开 Gmail」可移除当前安装的授权记录。最后一个相关安装断开时，服务会移除对应帐号的授权记录。你也可以在 <a href="https://myaccount.google.com/connections">Google 帐号的第三方连接设置</a>中撤销访问。</p>
          <h2>联系方式</h2>
          <p>如需联系维护者，请通过 <a href="${SOURCE}">GmailChecker 项目</a>查找联系渠道。请勿在公开讨论中提交邮件正文或授权凭据。</p>`
      },
      "/terms": {
        title: "使用条款",
        lead: "使用 GmailChecker 前请了解以下条款。",
        body: `
          <h2>许可证</h2>
          <p>GmailChecker 的源代码按 <a href="https://www.gnu.org/licenses/gpl-3.0.html">GNU 通用公共许可证第 3 版（GPL-3.0）</a>发布。安装说明、许可证和源代码见 <a href="${SOURCE}">GmailChecker 项目</a>。</p>
          <h2>使用要求</h2>
          <p>连接 Gmail 时，请使用你有权使用的 Google 帐号。发送或回复邮件前，请核对发件帐号、收件人和内容。Google 帐号和 Gmail 的使用受 <a href="https://policies.google.com/terms">Google 服务条款</a>约束。</p>`
      }
    }
  },
  en: {
    htmlLang: "en",
    nav: { "/": "Home", "/privacy": "Privacy", "/terms": "Terms" },
    switchTo: "中文",
    source: "Source",
    tagline: "Gmail notifications",
    footer: "Open-source Chrome extension · GPL-3.0",
    pages: {
      "/": {
        title: "GmailChecker",
        home: true,
        lead: "An open-source Chrome extension that shows your Gmail Primary inbox unread count in the toolbar, alerts you to new mail, and lets you read and act on messages without opening Gmail.",
        cta: "View source and setup guide",
        secondary: "Privacy Policy",
        featuresTitle: "Features",
        features: [
          ["Unread count", "The toolbar icon shows how many Primary inbox messages are unread."],
          ["New mail alerts", "Get a notification, with an optional sound, when new mail arrives."],
          ["Message preview", "Read mail in the popup or side panel. Opening a message marks it read."],
          ["Quick actions", "With permission, mark as read, star, reply, and write new mail."]
        ],
        stepsTitle: "Get started",
        steps: [
          "After installing, click the GmailChecker icon in the toolbar.",
          "Click “Connect Gmail”, choose your own Google account, and grant access.",
          "To disconnect, choose “Disconnect Gmail” in the extension settings."
        ]
      },
      "/privacy": {
        title: "Privacy Policy",
        lead: "How GmailChecker uses and stores your Gmail data.",
        body: `
          <p>GmailChecker uses Gmail data to show your unread count, check for new mail, display the messages you open, and carry out actions you start in the extension. If you grant mail access, the extension can mark messages as read, manage stars, and send and reply to mail.</p>
          <h2>How data is handled</h2>
          <p>The Chrome extension requests mail data directly from Google. The authorization service handles OAuth, asks Google for your email address, and issues access tokens. The service stores the linked email address, the extension installation ID, and an encrypted refresh token in SQLite. The extension stores account settings, check progress, and notification records in your browser. When push is enabled, the authorization service also stores the push subscription and forwards mailbox change notifications.</p>
          <p>GmailChecker’s use of information received from Google APIs adheres to the <a href="https://developers.google.com/terms/api-services-user-data-policy">Google API Services User Data Policy</a>, including the Limited Use requirements. The extension does not use Gmail data for advertising and does not sell Gmail data.</p>
          <h2>Disconnecting and removing access</h2>
          <p>Choosing “Disconnect Gmail” in the extension settings removes the authorization record for that installation. When the last related installation disconnects, the service removes the authorization record for that account. You can also revoke access in your <a href="https://myaccount.google.com/connections">Google Account third-party connections</a>.</p>
          <h2>Contact</h2>
          <p>To reach the maintainer, find contact options on the <a href="${SOURCE}">GmailChecker project</a>. Do not post email contents or credentials in public discussions.</p>`
      },
      "/terms": {
        title: "Terms of Use",
        lead: "Please review these terms before using GmailChecker.",
        body: `
          <h2>License</h2>
          <p>GmailChecker’s source code is released under the <a href="https://www.gnu.org/licenses/gpl-3.0.html">GNU General Public License v3.0 (GPL-3.0)</a>. Setup instructions, the license, and the source code are on the <a href="${SOURCE}">GmailChecker project</a>.</p>
          <h2>Your responsibilities</h2>
          <p>Connect only Google accounts you are authorized to use. Before sending or replying, check the sending account, recipients, and content. Your use of your Google account and Gmail is subject to the <a href="https://policies.google.com/terms">Google Terms of Service</a>.</p>`
      }
    }
  }
};

// Pick "zh" or "en" from an Accept-Language header, honoring q-values. Unknown languages fall back to English.
export function pickLanguage(header) {
  if (!header) return "zh";
  const ranked = String(header).split(",").map((part, index) => {
    const [tag, ...params] = part.trim().toLowerCase().split(";");
    const q = params.map(param => param.trim().match(/^q=([\d.]+)$/)?.[1]).find(Boolean);
    return { lang: tag.split("-")[0], q: q === undefined ? 1 : Number(q), index };
  }).filter(item => item.q > 0).sort((a, b) => b.q - a.q || a.index - b.index);
  return ranked.find(item => LANGS.includes(item.lang))?.lang || "en";
}

const mark = '<svg class="mark" viewBox="0 0 72 72" aria-hidden="true"><rect x="4" y="12" width="64" height="48" rx="12" fill="#e8453c"/>' +
  '<path d="M4 24l32 20 32-20" fill="none" stroke="#fff" stroke-width="5" stroke-linejoin="round"/></svg>';

function homeContent(page) {
  const features = page.features.map(([name, text]) => `<li><h3>${name}</h3><p>${text}</p></li>`).join("");
  const steps = page.steps.map(step => `<li>${step}</li>`).join("");
  return `
    <section class="hero">
      ${mark}
      <h1>${page.title}</h1>
      <p class="lead">${page.lead}</p>
      <p class="actions"><a class="button" href="${SOURCE}">${page.cta}</a></p>
    </section>
    <section aria-labelledby="features"><h2 id="features">${page.featuresTitle}</h2><ul class="features">${features}</ul></section>
    <section aria-labelledby="steps" class="panel"><h2 id="steps">${page.stepsTitle}</h2><ol class="steps">${steps}</ol></section>`;
}

function docContent(page) {
  return `
    <header class="doc-head"><h1>${page.title}</h1><p class="lead">${page.lead}</p></header>
    <article class="panel prose">${page.body}</article>`;
}

// Returns the page HTML and its language, or undefined for unknown paths.
export function publicPage(path, { acceptLanguage, lang } = {}) {
  if (!copy.zh.pages[path]) return;
  const chosen = LANGS.includes(lang) ? lang : pickLanguage(acceptLanguage);
  const text = copy[chosen];
  const page = text.pages[path];
  // Keep an explicit choice while navigating; otherwise let each visit follow the browser.
  const link = target => target + (LANGS.includes(lang) ? "?lang=" + chosen : "");
  const other = chosen === "zh" ? "en" : "zh";
  const nav = Object.entries(text.nav).map(([target, label]) =>
    `<a href="${link(target)}"${target === path ? ' aria-current="page"' : ""}>${label}</a>`).join("");
  const title = page.home ? `GmailChecker · ${text.tagline}` : `${page.title} · GmailChecker`;
  const html = `<!doctype html><html lang="${text.htmlLang}"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${title}</title><meta name="description" content="${page.lead}">
    <link rel="alternate" hreflang="zh" href="${path}?lang=zh"><link rel="alternate" hreflang="en" href="${path}?lang=en">
    <link rel="stylesheet" href="/about.css"></head>
    <body><header class="top"><div class="bar">
      <a class="brand" href="${link("/")}">${mark}<span>GmailChecker</span></a>
      <nav aria-label="${chosen === "zh" ? "站点" : "Site"}">${nav}
        <a class="lang" href="${path}?lang=${other}" hreflang="${other}" lang="${copy[other].htmlLang}">${text.switchTo}</a></nav>
    </div></header>
    <main class="${page.home ? "home" : "doc"}">${page.home ? homeContent(page) : docContent(page)}</main>
    <footer><div class="bar"><span>© GmailChecker · ${text.footer}</span><a href="${SOURCE}">${text.source}</a></div></footer>
    </body></html>`;
  return { html, lang: chosen };
}

export const publicPageStyle = `
:root {
  color-scheme: light dark;
  --canvas: #f5f3f1; --surface: #fff; --text: #1f1b1a; --muted: #645c59; --faint: #978d89; --line: #e9e3df;
  --accent: #d93025; --accent-text: #fff; --accent-soft: #fce8e6; --link: #b3261e;
  font: 16px/1.7 system-ui, -apple-system, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
}
@media (prefers-color-scheme: dark) {
  :root { --canvas: #141211; --surface: #1e1b1a; --text: #f3eeec; --muted: #bdb3af; --faint: #8c8380; --line: #322d2c;
    --accent: #f2665a; --accent-text: #1a0e0d; --accent-soft: #3a2220; --link: #ff9086; }
}
* { box-sizing: border-box; }
body {
  margin: 0; min-height: 100vh; display: flex; flex-direction: column;
  background: radial-gradient(1200px 520px at 50% -12%, rgb(217 48 37 / .09), transparent 70%) no-repeat, var(--canvas);
  color: var(--text); -webkit-font-smoothing: antialiased; text-rendering: optimizeLegibility;
}
a { color: var(--link); text-underline-offset: .2em; text-decoration-thickness: 1px; }
a:hover { text-decoration-thickness: 2px; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 6px; }
.bar { width: min(100%, 60rem); margin: 0 auto; padding: 0 20px; display: flex; align-items: center; gap: 16px; }
.top { position: sticky; top: 0; z-index: 1; border-bottom: 1px solid var(--line);
  background: color-mix(in srgb, var(--canvas) 82%, transparent); backdrop-filter: blur(12px); }
.top .bar { min-height: 60px; justify-content: space-between; flex-wrap: wrap; }
.brand { display: inline-flex; align-items: center; gap: 10px; color: var(--text); text-decoration: none; font-weight: 700; letter-spacing: -.01em; }
.brand .mark { width: 28px; height: 28px; }
nav { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; font-size: 14px; }
nav a { color: var(--muted); text-decoration: none; padding: 6px 10px; border-radius: 8px; }
nav a:hover { color: var(--text); background: var(--line); }
nav a[aria-current=page] { color: var(--text); font-weight: 600; }
nav .lang { margin-inline-start: 6px; border: 1px solid var(--line); color: var(--text); }
main { flex: 1; width: min(100%, 60rem); margin: 0 auto; padding: 48px 20px 64px; }
h1, h2, h3 { line-height: 1.3; letter-spacing: -.015em; margin: 0; }
p { margin: 0; }
.lead { color: var(--muted); font-size: 1.125rem; }
.panel { background: var(--surface); border: 1px solid var(--line); border-radius: 20px;
  box-shadow: 0 1px 3px rgb(40 24 20 / .05), 0 18px 40px -22px rgb(40 24 20 / .22); }
.hero { text-align: center; max-width: 40rem; margin: 16px auto 56px; animation: rise .4s cubic-bezier(.2, .7, .2, 1); }
.hero .mark { width: 80px; height: 80px; margin-bottom: 20px; }
.hero h1 { font-size: clamp(2.2rem, 6vw, 3rem); font-weight: 800; margin-bottom: 14px; }
.actions { margin-top: 28px; }
.button { display: inline-block; padding: 11px 22px; border-radius: 999px; background: var(--accent); color: var(--accent-text);
  font-weight: 600; text-decoration: none; box-shadow: 0 8px 20px -10px var(--accent); transition: transform .15s; }
.button:hover { transform: translateY(-1px); }
section h2 { font-size: 1.25rem; margin-bottom: 18px; }
.features { list-style: none; margin: 0 0 40px; padding: 0; display: grid; gap: 14px; grid-template-columns: repeat(auto-fit, minmax(13rem, 1fr)); }
.features li { padding: 20px; background: var(--surface); border: 1px solid var(--line); border-radius: 16px; }
.features h3 { font-size: 1rem; margin-bottom: 6px; }
.features p { color: var(--muted); font-size: 15px; line-height: 1.6; }
.home .panel { padding: 28px; }
.steps { margin: 0; padding: 0; list-style: none; counter-reset: step; display: grid; gap: 14px; }
.steps li { counter-increment: step; display: grid; grid-template-columns: 30px 1fr; gap: 12px; align-items: start; }
.steps li::before { content: counter(step); width: 30px; height: 30px; border-radius: 50%; display: grid; place-items: center;
  background: var(--accent-soft); color: var(--link); font-weight: 700; font-size: 14px; line-height: 1; }
.doc { max-width: 46rem; }
.doc-head { margin-bottom: 28px; }
.doc-head h1 { font-size: clamp(1.8rem, 5vw, 2.4rem); font-weight: 800; margin-bottom: 8px; }
.prose { padding: 32px clamp(20px, 5vw, 44px); }
.prose h2 { font-size: 1.15rem; margin: 32px 0 10px; padding-top: 24px; border-top: 1px solid var(--line); }
.prose > :first-child { margin-top: 0; padding-top: 0; border-top: 0; }
.prose p + p { margin-top: 14px; }
.prose p { overflow-wrap: anywhere; }
footer { border-top: 1px solid var(--line); color: var(--faint); font-size: 13px; }
footer .bar { min-height: 64px; justify-content: space-between; flex-wrap: wrap; padding-block: 12px; }
footer a { color: var(--muted); }
@keyframes rise { from { opacity: 0; transform: translateY(8px); } }
@media (max-width: 560px) {
  .top .bar { padding-block: 10px; }
  main { padding-top: 32px; }
  .hero { margin-bottom: 40px; }
}
@media (prefers-reduced-motion: reduce) { * { animation: none !important; transition: none !important; } }
`;
