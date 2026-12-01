# GmailChecker

在 Chrome 工具栏显示 Gmail「主要」收件箱的未读数，在桌面提醒该分类新来信的发件人。后台模式可以关闭全部 Gmail 标签页，使用 Chrome 已有的 Gmail 登录状态，无需配置 Google Cloud 或输入密码。

## 独立授权版（方案 A）

开发者配置一次授权服务并生成扩展包。用户安装后，在任意标签页点「连接 Gmail」，选邮箱并授权。退出 Gmail 网页后，扩展仍会更新主要收件箱的未读角标、预览和桌面提醒。Chrome 121+ 在服务开启推送时可接收静默更新，推送不可用时自动定时检查。

本仓库提供可自托管的服务和本地端到端联调。源码目录 `extension-web` 默认使用下方的网页登录模式。独立授权包由 `node scripts/build-extension.mjs <服务源地址>` 生成在 `dist/GmailChecker`。[开发者配置、推送和验收](server/README.md)

## 安装和开启后台提醒

1. 在 Chrome 120 或更新版本打开 `chrome://extensions`，启用「开发者模式」，点「加载已解压的扩展程序」，选择本项目的 **`extension-web`** 目录。更新已安装的本地版本时，点该扩展卡片上的「重新加载」。
2. 首次使用时，打开目标账号的 Gmail 收件箱，点扩展图标，再点「开启后台提醒」。已经绑定固定标签页的用户直接点「切换到无标签页提醒」即可。扩展会先验证订阅属于绑定的邮箱，并将当前未读邮件记为起点。
3. 弹窗显示「后台提醒已开启」后，即可关闭全部 Gmail 标签页。在扩展菜单中将 GmailChecker 固定到工具栏，可以看到未读数。未读时信封为 Gmail 红色，超过 999 显示 `999+`。全部已读或读数不可用时图标变灰。
4. 已绑定账号的 Gmail 网页确认邮件已读后，扩展按对应邮件更新角标和预览，后台订阅随后核对。关闭 Gmail 标签页后，Chrome 运行且电脑联网时仍会约每分钟检查一次。也可以点「立即检查」。点击弹窗里的邮件或桌面提醒会打开对应账号的收件箱列表。

## 提醒范围

- 后台模式读取 Gmail「主要」收件箱的只读 Atom 订阅（Inbox Primary）。推广、社交、更新与论坛等其他分类的邮件均不计入角标或提醒。检查前已读、归档或已挤出订阅列表的邮件可能没有发件人提醒。未读角标使用订阅的总数。Chrome 完全退出或电脑休眠会推迟检查。
- Google 官方文档列出的订阅支持范围是 Google Workspace。扩展会检验当前账号的实际响应。账号或组织策略无法使用订阅时，仍可在收件箱里选择「使用固定标签页提醒」。[Google 的 Gmail 收件箱订阅说明](https://developers.google.com/workspace/gmail/gmail_inbox_feed)
- 固定标签页模式读取网页列表。固定页打开邮件详情时，扩展会寻找同一账号的其他收件箱标签页。此模式会受网页分类、折叠会话及标签页休眠影响，关闭固定页会暂停。重新打开收件箱并「绑定此页」即可恢复。
- 扩展只向 Gmail 请求邮箱数据，本地保存检查位置、已处理的标识和待发提醒。「停止提醒」会清除这些记录。新邮件触发桌面通知时会播放一声简短提示音，桌面横幅由 Chrome 通知权限及系统专注模式控制。

## 原有的 Gmail API 版

需要跟踪已读来信或补查收件箱历史时，可以使用 `extension` 目录中的 Gmail API 版。两个版本有独立的扩展标识和配置。只需开启其中一份提醒。

1. 在 Chrome 120 或更新版本打开 `chrome://extensions`，启用「开发者模式」，点「加载已解压的扩展程序」，选择项目里的 `extension` 目录。
2. 点击扩展图标，选择「配置 Gmail 连接」。按内置说明启用 Gmail API、添加自己的测试账号和邮件头权限，并创建类型为 **Chrome Extension** 的 OAuth 客户端。此项目的固定扩展 ID 是 `pamebjfbjlhgipjfpadfllelioidngee`。[Google Cloud 客户端](https://console.cloud.google.com/auth/clients) · [Chrome OAuth 指南](https://developer.chrome.com/docs/extensions/how-to/integrate/oauth)
3. 用该客户端的完整 ID 替换 `extension/manifest.json` 中的 `oauth2.client_id` 占位值，然后在扩展管理页点击重新加载。用目标账号登录 Chrome，在扩展弹窗点击「连接 Gmail」，完成 Google 授权。
4. 弹窗显示邮箱后，关闭 Gmail 标签页，从其他邮箱寄一封信到收件箱。等待下一轮检查，或点击「立即检查」。首次授权只记录起点，之前的邮件会保持安静。

<details>
<summary>API 版的运行行为</summary>

- 扩展使用 Chrome Identity 的令牌向 Gmail API 查询个人资料、收件箱新增事件，以及指定邮件的 From 头和标签。所需 Gmail 范围为 `gmail.metadata`。令牌由 Chrome 缓存，邮件处理在本机完成。[Gmail 邮件元数据接口](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/get)
- 休眠、断网或退出 Chrome 会推迟检查。恢复后扩展用已保存的位置补查。Gmail 历史过期时，它会提示中断，并从当前邮箱位置继续。中断期间的邮件有可能遗漏。[Gmail 历史记录](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.history/list) · [Chrome 定时任务](https://developer.chrome.com/docs/extensions/reference/api/alarms)
- 手机先读新信不影响提醒。旧邮件转为未读、手动移动旧信、过滤器直接归档均不会触发新信提醒。如果 Gmail 仅返回新增邮件的 ID，扩展需要用查询时的标签确认它仍在收件箱。检查前已移走或永久删除的邮件可能没有提醒。
- 本机保存当前邮箱、同步位置、最近 512 个已提醒的邮件 ID 和检查状态。补查过程中会暂存本批次 ID 和最多三位发件人直至通知提交。断开连接会清除本地邮箱状态、通知和扩展缓存的令牌。要撤销 Google 端授权，可使用 [Google 账号连接管理](https://myaccount.google.com/connections)。
- 弹窗有错误提示时，可在恢复网络后点击「立即检查」，或在授权失效时点击「重新授权」。若收件正常但看不到桌面横幅，请检查系统给 Chrome 的通知权限和专注模式。

</details>

## 验证

使用 Node.js 22.7 或更新版本，在项目根目录运行 `node --test tests/*.test.mjs`，覆盖网页版和 API 版的离线回归测试。

## 许可证

GmailChecker 采用 [GNU 通用公共许可证第 3 版（GPL-3.0）](LICENSE)。
