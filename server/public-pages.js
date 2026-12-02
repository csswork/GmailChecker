const pages = new Map([
  ["/", ["GmailChecker", `
    <p>GmailChecker 是一个开源 Chrome 扩展。它在工具栏显示 Gmail 主要收件箱的未读数，提供新邮件提醒、邮件预览，以及由用户发起的邮件操作。</p>
    <p>安装后，在扩展中点击「连接 Gmail」，选择你自己的 Google 帐号并授权。你可以在扩展设置中随时断开连接。</p>
    <p><a href="https://github.com/csswork/GmailChecker">查看源码与安装说明</a></p>`]],
  ["/privacy", ["GmailChecker 隐私政策", `
    <p>GmailChecker 使用 Gmail 数据来显示未读数、检查新邮件、展示你打开的邮件，以及执行你在扩展中发起的操作。授权邮件操作后，扩展可以标记已读、管理星标、发送和回复邮件。</p>
    <h2>数据如何处理</h2>
    <p>Chrome 扩展直接向 Google 请求邮件数据。授权服务处理 OAuth、向 Google 查询邮箱地址并换发访问令牌。服务在 SQLite 中保存关联的邮箱地址、扩展安装标识和加密的刷新令牌。扩展在浏览器中保存帐号设置、检查进度和用于提醒的记录。启用推送时，授权服务也保存推送订阅并转发邮箱变更通知。</p>
    <p>GmailChecker 使用 Google API 获得的信息遵守 <a href="https://developers.google.com/terms/api-services-user-data-policy">Google API 服务用户数据政策</a>，包括有限使用要求。该扩展不使用 Gmail 数据投放广告或出售 Gmail 数据。</p>
    <h2>断开连接和删除授权</h2>
    <p>在扩展设置中选择「断开 Gmail」可移除当前安装的授权记录。最后一个相关安装断开时，服务会移除对应帐号的授权记录。你也可以在 <a href="https://myaccount.google.com/connections">Google 帐号的第三方连接设置</a>中撤销访问。</p>
    <p>如需联系维护者，请通过 <a href="https://github.com/csswork/GmailChecker">GmailChecker 项目</a>查找联系渠道。请勿在公开讨论中提交邮件正文或授权凭据。</p>`]],
  ["/terms", ["GmailChecker 使用条款", `
    <p>GmailChecker 的源代码按 <a href="https://www.gnu.org/licenses/gpl-3.0.html">GNU 通用公共许可证第 3 版（GPL-3.0）</a>发布。安装说明、许可证和源代码见 <a href="https://github.com/csswork/GmailChecker">GmailChecker 项目</a>。</p>
    <p>连接 Gmail 时，请使用你有权使用的 Google 帐号。发送或回复邮件前，请核对发件帐号、收件人和内容。Google 帐号和 Gmail 的使用受 <a href="https://policies.google.com/terms">Google 服务条款</a>约束。</p>`]]
]);

export function publicPage(path) {
  const page = pages.get(path);
  if (!page) return;
  const [title, content] = page;
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${title}</title><link rel="stylesheet" href="/about.css"></head>
    <body><main><h1>${title}</h1>${content}</main>
    <footer><a href="/">应用首页</a> <a href="/privacy">隐私政策</a> <a href="/terms">使用条款</a></footer>
    </body></html>`;
}

export const publicPageStyle = `
  :root { color-scheme: light dark; font: 16px/1.65 system-ui, sans-serif; }
  body { max-width: 44rem; margin: 3rem auto; padding: 0 1.25rem; }
  h1, h2 { line-height: 1.3; }
  footer { border-top: 1px solid GrayText; margin-top: 2rem; padding-top: 1rem; }
  footer a { margin-inline-end: 1rem; }
`;
