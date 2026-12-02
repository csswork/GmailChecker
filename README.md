# GmailChecker

GmailChecker 在 Chrome 工具栏显示 Gmail 主要收件箱的未读数，点击图标可以预览邮件。独立授权和网页登录提醒共用一个扩展。

第一次用自己的 Gmail 连接本地服务，请按[本地配置指南](docs/local-setup.md)创建 Google 凭据、填写 `server/.env` 并验证收信。

## 安装或更新

在 Chrome 120 或更新版本打开 `chrome://extensions`，启用「开发者模式」，点「加载已解压的扩展程序」并选择 **`extension-web/`**。本地开发可以直接加载这个目录。已从此目录安装的用户点击卡片上的「重新加载」，确认版本为 **0.6.0**，再打开工具栏弹窗。

旧 `extension/` 是单独的 Chrome Identity API 版。原来加载这个路径的用户需要加载一次 `extension-web/` 并重新连接邮箱，确认收到提醒后可以停用旧卡片。Chrome 按扩展 ID 隔离绑定记录。以前从 `dist/GmailChecker` 安装的用户也可以在原目录更新发行包。

## 开启提醒

- **退出 Gmail 网页后继续提醒**：在任意标签页点「连接 Gmail」，选择邮箱并授权。已绑定网页登录提醒的用户可以在弹窗底部点「连接 Gmail（退出网页后继续提醒）」。默认提醒主要收件箱的未读新信，也可以选「提醒全部收件箱新信（含已读）」。角标和预览始终显示主要收件箱未读数。
- **沿用网页登录**：在已登录的 Gmail 收件箱点「开启网页登录提醒」。浏览其他网页时，弹窗中的「打开 Gmail 使用网页登录提醒」会打开收件箱。开启后可以关闭 Gmail 标签页，退出网页账号会暂停该方式。
- **独立授权服务**：源码默认连接本机的 `http://localhost:8787`。开发者需要配置 Google OAuth 客户端并启动服务。服务不可用时，弹窗会提示原因，仍可使用网页登录提醒。发布者可生成指向自己 HTTPS 服务的发行包。[开发者配置与验收](server/README.md)

配置好 `server/.env` 后，在项目根目录启动本地服务：

```bash
npm run dev
```

## 提醒范围

- 网页登录提醒读取 Gmail「主要」收件箱的只读 Atom 订阅（Inbox Primary）。推广、社交、更新与论坛等其他分类的邮件均不计入角标或提醒。检查前已读、归档或已挤出订阅列表的邮件可能没有发件人提醒。未读角标使用订阅的总数。Chrome 完全退出或电脑休眠会推迟检查。
- Google 官方文档列出的订阅支持范围是 Google Workspace。扩展会检验当前账号的实际响应。账号或组织策略无法使用订阅时，仍可在收件箱里选择「使用固定标签页提醒」。[Google 的 Gmail 收件箱订阅说明](https://developers.google.com/workspace/gmail/gmail_inbox_feed)
- 固定标签页模式读取网页列表。固定页打开邮件详情时，扩展会寻找同一账号的其他收件箱标签页。此模式会受网页分类、折叠会话及标签页休眠影响，关闭固定页会暂停。重新打开收件箱并「绑定此页」即可恢复。
- 扩展只向 Gmail 请求邮箱数据，本地保存检查位置、已处理的标识和待发提醒。「停止提醒」会清除这些记录。新邮件触发桌面通知时会播放一声简短提示音，桌面横幅由 Chrome 通知权限及系统专注模式控制。

## 验证

使用 Node.js 22.13 或更新版本，在项目根目录执行 `npm ci --prefix server` 和 `node --test tests/*.test.mjs server/broker.test.js`。真实 Chrome 的本地模拟联调见[测试说明](server/README.md)。

## 许可证

GmailChecker 采用 [GNU 通用公共许可证第 3 版（GPL-3.0）](LICENSE)。
