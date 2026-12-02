# GmailChecker 独立授权服务

首次连接真实 Gmail 账号，请从[本地配置指南](../docs/local-setup.html)开始。下文还包括模拟联调、部署变量和推送配置。

发布方运行一个 Node 服务和一个持久化 SQLite 数据库。浏览器用 Google 的 OAuth 页面完成授权，Chrome 扩展用短期访问令牌直接查询 Gmail。服务器保存加密的刷新令牌、安装会话的哈希和推送订阅。服务器也会获得能读取邮箱的凭据，应按这个权限边界管理密钥和部署访问。Google 登录、Gmail 查询和 Web Push 都不需要常开的 Gmail 标签页。

## 本地联调

使用 Node.js 22.13 或更新版本。在项目根目录执行：

```sh
npm ci --prefix server
node --test tests/*.test.mjs server/broker.test.js
cd server
npx playwright-core install chromium
npm run test:browser
```

也可以通过 `CHROME_BIN` 指定现有 Chrome for Testing 的可执行文件。浏览器测试使用临时个人资料、真实扩展页面和本地授权服务，模拟 Google 授权、Gmail 响应和推送投递。测试结束后关闭服务和浏览器。真实 Google 账号的验证使用下面的配置。

## 连接一个开发者测试账号

1. 在 Google Cloud 启用 Gmail API，配置 Google Auth Platform、测试邮箱和 `https://www.googleapis.com/auth/gmail.modify`。仍在使用旧版只读授权时保留 `gmail.readonly`。创建 **Web application** OAuth 客户端，将重定向 URI 精确设置为 `http://localhost:8787/oauth/callback`。正式部署改为服务自己的 HTTPS 地址。
2. 在 Chrome 直接加载仓库的 `extension/`。`manifest.json` 的 `key` 固定了扩展 ID（`modegdfcdmdglhkgiddkbmhkpcibhfhn`），在每台电脑上都相同。这个目录已配置本地服务源。对外分发时执行 `node scripts/build-extension.mjs https://你的服务域名`，将生成的 `dist/GmailChecker/` 作为发行包，并在服务端配置发行版对应的扩展 ID。
3. 在 `server/.env` 写入下表中的必需变量，限制文件权限。使用 `openssl rand -base64 32` 生成 TOKEN_KEY。开发者提供 OAuth 密钥；用户只和 Google 授权页面交互。
4. 在项目根目录执行 `npm run dev`。服务读取 `server/.env`，默认数据库为 `server/gmail.sqlite`。状态页的 `mailActions` 应为 `true`。从任意网页打开扩展，点「连接 Gmail」。已有只读账号可以点「启用回复和邮件操作」单独升级。已有网页登录模式可以从弹窗升级。要同时连接多个邮箱，在扩展中点「添加 Gmail 账号」。Google Cloud 项目处于测试状态时，每个要连接的邮箱都须加入测试用户。
5. 验收：退出 Gmail 网页，保持 Chrome 在线。等待短期访问令牌到期后，向主要分类发一封邮件。检查角标与发件人通知，再从手机读掉它。已读状态应在同步后反映在角标上。撤销授权后应提示「重新连接 Gmail」。

| 环境变量 | 配置 |
|---|---|
| PUBLIC_ORIGIN | 用户可访问的服务源地址，本地用 http://localhost:8787 |
| EXTENSION_ID | 当前安装或正式发布的 32 位扩展 ID |
| GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET | Web application OAuth 客户端的 ID 与密钥 |
| TOKEN_KEY | 32 字节密钥的 Base64 编码，重启时使用同一密钥 |
| DATABASE | SQLite 文件路径，默认当前目录的 gmail.sqlite |
| HOST / PORT | 默认 127.0.0.1 和 8787 |

生产部署使用 HTTPS 反向代理、单实例服务、可写持久卷和稳定的密钥。部署到 Google Cloud 免费虚拟机的步骤见 [部署手册](../deploy/gcp/README.md)。备份数据库与密钥并分开保管。将回调查询串、Authorization、Cookie 和令牌从代理访问日志及错误追踪中排除。外部应用处于 Testing 且包含 Gmail 权限时刷新令牌七天到期。公开发布时按 Gmail 受限权限要求办理验证和适用的安全评估。[Google 离线授权](https://developers.google.com/identity/protocols/oauth2/web-server) · [Gmail 权限说明](https://developers.google.com/workspace/gmail/api/auth/scopes)

## 启用秒级变更通知

默认使用一分钟轮询。要启用推送，由开发者在同一 Cloud 项目配置以下资源：

1. 启用 Cloud Pub/Sub，创建主题，向 `gmail-api-push@system.gserviceaccount.com` 授予该主题的 Pub/Sub Publisher 角色。
2. 创建指向 `PUBLIC_ORIGIN/pubsub` 的 **authenticated push** 订阅，指定投递服务账号和 OIDC audience。授予 Pub/Sub 服务代理代表此账号生成身份令牌所需的权限。服务会核对签名、audience、服务账号和订阅全名。[配置 Pub/Sub 身份验证](https://cloud.google.com/pubsub/docs/authenticate-push-subscriptions)
3. 在 server 目录用 `npx web-push generate-vapid-keys` 生成 VAPID 公私钥，设置下表变量后重启。保留密钥以便现有 Chrome 安装延续推送订阅。

| 环境变量 | 配置 |
|---|---|
| PUBSUB_TOPIC | projects/项目ID/topics/主题 |
| PUBSUB_SUBSCRIPTION | projects/项目ID/subscriptions/订阅 |
| PUBSUB_IDENTITY | Pub/Sub 推送投递服务账号的邮箱 |
| PUBSUB_AUDIENCE | 默认 PUBLIC_ORIGIN/pubsub，须与订阅配置一致 |
| VAPID_SUBJECT | 运营方联系地址，例如 mailto:admin@example.org |
| VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY | Web Push 密钥对 |

Chrome 121+ 注册静默推送后，弹窗显示「已连接 · 推送提醒」，并约每五分钟核对状态。Chrome 120 或推送未启用时，每分钟轮询。推送只触发同步，邮件内容由扩展向 Gmail 查询。服务定时续订 Gmail watch，客户端按已提交的 historyId 补查，游标过期时安静重建。初次授权、把旧信重新标为未读、手机标记已读均不触发新信提醒。电脑休眠或 Chrome 关闭会推迟桌面提醒。[Gmail 推送机制](https://developers.google.com/workspace/gmail/api/guides/push) · [Chrome 静默推送](https://developer.chrome.com/docs/extensions/how-to/integrate/web-push)

断开后扩展停止检查；网络中断时会在恢复后重试服务端解绑。最后一个安装断开后，服务撤销 Google 授权并清除凭据。数据库仅支持当前服务实例使用，横向扩容应先更换会话存储及跨实例锁。
