# 部署授权服务到 Google Cloud 免费虚拟机

授权服务运行在一台 e2-micro 虚拟机上，通过 Cloudflare Tunnel 对外提供 `https://gmail.haibo.dev`。虚拟机不开放任何入站端口，HTTPS 证书由 Cloudflare 负责。

```
扩展 ──HTTPS──▶ Cloudflare ──Tunnel──▶ cloudflared ──▶ 127.0.0.1:8787 授权服务 ──▶ SQLite
Gmail 推送 ──▶ Pub/Sub ──▶ https://gmail.haibo.dev/pubsub（可选）
```

脚本默认使用域名 `gmail.haibo.dev`、虚拟机 `gmailchecker` 和区域 `us-west1-b`。要换成别的值，运行命令前设置 `DOMAIN`、`VM`、`ZONE` 环境变量。

## 准备

- 安装并登录 [gcloud CLI](https://cloud.google.com/sdk/docs/install)，选中 Gmail OAuth 客户端所在的项目：

  ```bash
  gcloud config set project 你的项目ID
  ```

- 项目需要绑定结算账号，才能创建虚拟机。建议在「结算 → 预算和提醒」设一个 1 美元的预算提醒。

## 1. 创建虚拟机

免费额度只适用于 `us-west1`、`us-central1`、`us-east1` 这几个区域的 1 台 e2-micro，以及 30 GB **标准**永久磁盘（`pd-standard`）。默认的 `pd-balanced` 磁盘会收费。

```bash
gcloud compute instances create gmailchecker \
  --zone=us-west1-b --machine-type=e2-micro \
  --image-family=debian-12 --image-project=debian-cloud \
  --boot-disk-size=30GB --boot-disk-type=pd-standard
```

虚拟机需要外部 IP 才能访问 Cloudflare 和 Google。Google 对使用中的外部 IPv4 地址单独计费，免费额度是否包含它，请以结算页面为准。

## 2. 创建 Cloudflare Tunnel

1. 打开 Cloudflare 控制台 → **Zero Trust** → **Networks** → **Tunnels** → **Create a tunnel**，类型选 **Cloudflared**，名称填 `gmailchecker`。
2. 在安装连接器的页面，复制 `cloudflared service install` 后面的那串令牌，第 4 步要用。不要执行页面上的安装命令，安装脚本会负责安装 cloudflared。
3. 在 **Public Hostname** 添加：
   - Subdomain：`gmail`，Domain：`haibo.dev`
   - Service：`HTTP`，URL：`localhost:8787`
4. 如果 `haibo.dev` 开启了 **Bot Fight Mode**，它可能拦截 Google 发来的推送。启用推送前，在 **Security → WAF** 为路径 `/pubsub` 添加跳过规则，或关闭 Bot Fight Mode。

## 3. 上传并安装服务

在仓库根目录运行：

```bash
bash deploy/gcp/push.sh
```

脚本会打包 `server/` 的代码上传，不包含 `.env`、数据库、依赖和测试。随后在虚拟机上运行 `setup.sh`，它会：

- 从 nodejs.org 下载 Node.js，校验通过后安装；
- 安装 cloudflared；
- 创建系统用户 `gmailchecker`，代码放在 `/opt/gmailchecker`，数据库放在 `/var/lib/gmailchecker`；
- 第一次运行时生成 `/etc/gmailchecker/env`，其中 `TOKEN_KEY` 随机生成；
- 安装开机自启的 systemd 服务 `gmailchecker`。

以后更新代码，重新运行 `push.sh` 即可。配置和数据库会保留。

## 4. 填写配置并启动

```bash
gcloud compute ssh gmailchecker --zone=us-west1-b
sudo nano /etc/gmailchecker/env      # 填写 GOOGLE_CLIENT_ID 和 GOOGLE_CLIENT_SECRET
sudo systemctl restart gmailchecker
sudo cloudflared service install 第2步复制的令牌
```

然后在你的电脑上检查，应返回包含 `"mailActions":true` 的 JSON：

```bash
curl https://gmail.haibo.dev/settings
```

**备份 `TOKEN_KEY`。** 它用来加密数据库里的 Gmail 授权，丢失后所有账号都要重新连接。把它和数据库分开保存，比如放进密码管理器。

## 5. 更新 Google OAuth 客户端

在 Google Cloud 控制台 → **Google Auth Platform**：

1. **Clients** → 你的 Web 客户端 → **Authorized redirect URIs** 添加 `https://gmail.haibo.dev/oauth/callback`。本地开发用的 `http://localhost:8787/oauth/callback` 可以保留。
2. **Audience** → 把发布状态改为 **In production**。不需要提交审核。处于 Testing 状态时，Gmail 授权的刷新令牌每 7 天就会失效。授权时会出现「应用未经验证」，点「高级 → 继续」。

## 6. 构建并安装扩展

```bash
node scripts/build-extension.mjs https://gmail.haibo.dev
```

在每台电脑的 `chrome://extensions` 加载 `dist/GmailChecker/`。扩展 ID 固定为 `modegdfcdmdglhkgiddkbmhkpcibhfhn`，所以同一台电脑不能同时加载 `extension/` 和 `dist/GmailChecker/`：

1. 如果已经从 `extension/` 连接过 Gmail，先在扩展「设置」里断开所有账号，再移除这张卡片。
2. 加载 `dist/GmailChecker/`，然后点「连接 Gmail」。

其他电脑需要拿到这份 `dist/GmailChecker/` 目录：可以在那台电脑上拉取仓库后，用同一命令构建；也可以直接复制这个目录过去。

## 7. 本地开发

本地开发时继续加载 `extension/`，并在本机运行 `npm run dev`。这时扩展连接的是 `http://localhost:8787`。由于扩展 ID 相同，开发版和部署版不能在同一个 Chrome 个人资料里同时加载。可以另建一个 Chrome 个人资料专门用来开发。

## 8. 启用即时推送（可选）

不启用推送时，扩展每分钟检查一次新邮件。启用后，新邮件会在几秒内提醒。

```bash
PROJECT=$(gcloud config get-value project)
NUMBER=$(gcloud projects describe "$PROJECT" --format='value(projectNumber)')
gcloud services enable pubsub.googleapis.com
gcloud pubsub topics create gmailchecker
gcloud pubsub topics add-iam-policy-binding gmailchecker \
  --member=serviceAccount:gmail-api-push@system.gserviceaccount.com --role=roles/pubsub.publisher
gcloud iam service-accounts create gmailchecker-push --display-name="GmailChecker push"
gcloud iam service-accounts add-iam-policy-binding "gmailchecker-push@$PROJECT.iam.gserviceaccount.com" \
  --member="serviceAccount:service-$NUMBER@gcp-sa-pubsub.iam.gserviceaccount.com" \
  --role=roles/iam.serviceAccountTokenCreator
gcloud pubsub subscriptions create gmailchecker-push --topic=gmailchecker \
  --push-endpoint=https://gmail.haibo.dev/pubsub \
  --push-auth-service-account="gmailchecker-push@$PROJECT.iam.gserviceaccount.com" \
  --push-auth-token-audience=https://gmail.haibo.dev/pubsub
```

在虚拟机上生成 Web Push 密钥：

```bash
cd /opt/gmailchecker/server && ./node_modules/.bin/web-push generate-vapid-keys
```

在 `/etc/gmailchecker/env` 中取消推送配置的注释并填写，把 `项目ID` 换成实际值：

```
PUBSUB_TOPIC=projects/项目ID/topics/gmailchecker
PUBSUB_SUBSCRIPTION=projects/项目ID/subscriptions/gmailchecker-push
PUBSUB_IDENTITY=gmailchecker-push@项目ID.iam.gserviceaccount.com
VAPID_SUBJECT=mailto:你的邮箱
VAPID_PUBLIC_KEY=上面生成的公钥
VAPID_PRIVATE_KEY=上面生成的私钥
```

然后运行 `sudo systemctl restart gmailchecker`。在扩展里点「立即检查」，状态显示「推送提醒」就说明生效了。

## 日常维护

| 操作 | 命令（在虚拟机上） |
|---|---|
| 查看服务状态 | `sudo systemctl status gmailchecker` |
| 查看日志 | `sudo journalctl -u gmailchecker -n 100` |
| 查看隧道状态 | `sudo systemctl status cloudflared` |
| 备份数据库 | `sudo sqlite3 /var/lib/gmailchecker/gmail.sqlite ".backup /tmp/gmail-backup.sqlite"`（需先 `sudo apt install sqlite3`） |
| 系统安全更新 | `sudo apt update && sudo apt upgrade` |
