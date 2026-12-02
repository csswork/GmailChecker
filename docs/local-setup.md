# GmailChecker 本地配置指南

配置完成后，在 Chrome 扩展里点一次「连接 Gmail」，即使退出 Gmail 网页，扩展也能继续更新主要收件箱的未读数。首次使用默认约每分钟检查一次。只用本机和个人 Gmail 就能完成下列步骤。

**如果已有 `server/.env`，先保留里面的值。** 如果只有 `GOOGLE_CLIENT_ID` 和 `GOOGLE_CLIENT_SECRET` 留空，直接从第 1 步开始，在第 3 步填入这两项即可。

## 1. 在 Google Cloud 给自己的邮箱开通测试访问

登录 Google Cloud，在页面顶部选一个项目，也可以创建名为 `GmailChecker` 的项目。以下页面都使用同一个项目。

| 打开页面 | 怎么填 | 完成后可以检查什么 |
|---|---|---|
| [Gmail API](https://console.cloud.google.com/apis/library/gmail.googleapis.com) | 点「启用」（Enable）。 | 页面显示 API 已启用，或显示「管理」（Manage）。 |
| [品牌信息（Branding）](https://console.cloud.google.com/auth/branding) | 首次配置点「开始使用」（Get started）。应用名填 `GmailChecker`，支持邮箱和联系邮箱填自己的地址，个人 Gmail 选择「外部」（External）。 | Branding 页面能看到应用名。 |
| [目标对象（Audience）](https://console.cloud.google.com/auth/audience) | 本地试用采用「测试中」（Testing）。在「测试用户」（Test users）点「添加用户」，填入**要接收提醒的 Gmail 地址**并保存。 | 这个邮箱出现在测试用户列表里。 |
| [数据访问（Data Access）](https://console.cloud.google.com/auth/scopes) | 点「添加或移除范围」，搜索并勾选 `https://www.googleapis.com/auth/gmail.readonly`，更新并保存。 | 已配置的范围中有 `gmail.readonly`。 |

个人 Gmail 使用 External + Testing 时，包含 Gmail 权限的刷新令牌会在 7 天后过期，届时点扩展里的「重新连接 Gmail」。这 7 天是 Google 测试模式的规则。[Google 授权配置说明](https://developers.google.com/workspace/guides/configure-oauth-consent) · [令牌有效期](https://developers.google.com/identity/protocols/oauth2#expiration)

## 2. 创建 OAuth 客户端，拿到两项凭据

打开「客户端」（Clients），选择「创建客户端」（Create client）。**应用类型选「网页应用」（Web application）**，因为接收 Google 授权回调的是本地 Node 服务。[打开 Google Cloud 客户端页面](https://console.cloud.google.com/auth/clients)

| 表单项 | 填写内容 |
|---|---|
| 应用类型 | Web application |
| 名称 | `GmailChecker Local` |
| 已获授权的 JavaScript 来源 | 留空 |
| 已获授权的重定向 URI | 点「添加 URI」，填 `http://localhost:8787/oauth/callback` |

点「创建」并保存 **Client ID（客户端 ID）** 和 **Client secret（客户端密钥）**。如果下载的是 JSON 文件，这两项分别在 `web.client_id` 和 `web.client_secret`。下一步只需复制这两个值。[Google 网页应用 OAuth 说明](https://developers.google.com/identity/protocols/oauth2/web-server)

## 3. 核对 Chrome 扩展 ID，填写本机配置

1. 打开 `chrome://extensions`，启用右上角「开发者模式」。首次安装点「加载已解压的扩展程序」，选择项目中的 **`extension-web/`**。已经加载该目录的，点卡片上的「重新加载」。
2. 找到 GmailChecker 卡片，复制 **32 位扩展 ID**。
3. 在项目的 `server/.env` 中核对以下五项。已有配置文件时只修改缺失或不匹配的值；从新仓库开始时，在 `server/` 下新建名为 `.env` 的文件。

```dotenv
PUBLIC_ORIGIN=http://localhost:8787
EXTENSION_ID=粘贴Chrome卡片上的32位扩展ID
GOOGLE_CLIENT_ID=粘贴Google的Client_ID
GOOGLE_CLIENT_SECRET=粘贴Google的Client_secret
TOKEN_KEY=保留已有值或填入首次生成的密钥
```

`PUBLIC_ORIGIN` 只填到端口；第 2 步的重定向 URI 还包含 `/oauth/callback`。首次创建文件时，运行 `openssl rand -base64 32`，把输出填入 `TOKEN_KEY`。它用来加密本机保存的授权，重启时沿用同一个值。`.env` 已加入 Git 忽略规则。

## 4. 在项目根目录启动服务

需要 Node.js **22.13 或更高版本**。新下载的项目先在根目录执行一次 `npm ci --prefix server` 安装依赖。以后直接运行：

```bash
cd /Users/haibo/dev/GmailChecker
npm run dev
```

如果项目放在其他目录，请替换第一行的路径。看到 `GmailChecker 授权服务已启动 http://localhost:8787` 后，保持终端运行。打开状态页，默认应看到 `{"pushKey":null}`，表示服务可达，扩展将采用定时检查。按 `Ctrl+C` 可停止服务；修改 `.env` 后重新启动即可生效。[打开本地服务状态页](http://localhost:8787/settings)

## 5. 连接邮箱，验证退出网页后仍能收信

1. 在任意网页点 Chrome 工具栏里的 GmailChecker，再点 **「连接 Gmail」**。已经使用网页登录提醒的用户，点「连接 Gmail（退出网页后继续提醒）」。
2. 在 Google 页面选第 1 步添加的测试邮箱，同意 Gmail 只读权限。回到弹窗，确认显示的是该邮箱和「已连接 · 定时检查」。
3. 退出 Gmail 网页，保持 Chrome 和本地服务运行。从另一个邮箱向自己发一封会进入「主要」分类的邮件。等待下一轮检查，或点「立即检查」，确认预览里出现这封信。再用手机读掉它，下一轮检查时未读数应减一。

### 遇到问题时

| 看到的现象 | 先检查这里 |
|---|---|
| 终端提示「缺少环境变量 GOOGLE_CLIENT_ID」或「GOOGLE_CLIENT_SECRET」 | 编辑项目里的 `server/.env`，确认等号右侧有值，保存后重启 `npm run dev`。 |
| 扩展提示「暂时无法连接授权服务」 | 先打开上面的状态页。如果打不开，检查启动服务的终端是否仍在运行，以及端口是否为 8787。 |
| Google 显示 `redirect_uri_mismatch` | 打开第 2 步创建的客户端，逐字核对 `http://localhost:8787/oauth/callback`，包括协议、端口、路径和末尾。 |
| Google 显示 `access_denied` | 核对实际选择的邮箱是否在同一项目的测试用户列表中。公司或学校邮箱也可能受管理员策略限制。 |
| Google 同意后，回调页提示「未能连接扩展」 | 比对 Chrome 卡片的 ID 与 `EXTENSION_ID`。使用发起连接的 Chrome 个人资料，修正 ID 后重启服务并在扩展中再次点「连接 Gmail」。 |

需要更快的变更提醒时，可以再配置 Cloud Pub/Sub 和 Chrome 静默推送。云端投递需要 Google 能访问的 HTTPS 服务地址；本地定时检查可独立使用。[推送和部署配置](../server/README.md#启用秒级变更通知)
