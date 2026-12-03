# GmailChecker 授权服务部署手册

这份手册写给执行部署的 AI 助手，也适合人按步骤操作。目标是把 `server/` 里的授权服务部署到 Google Cloud 的 e2-micro 免费虚拟机，通过 Cloudflare Tunnel 对外提供 `https://gmail.haibo.dev`，再让 Chrome 扩展改用这个地址。

部署完成后的结构：

```
Chrome 扩展 ──HTTPS──▶ Cloudflare ──Tunnel──▶ 虚拟机 cloudflared ──▶ 127.0.0.1:8787 授权服务 ──▶ SQLite
Chrome 扩展 ──────────────────────────────▶ gmail.googleapis.com（邮件内容直接从 Google 读取）
Gmail 变更 ──▶ Pub/Sub ──▶ https://gmail.haibo.dev/pubsub（第 13 步，可选）
```

授权服务只负责 Google 授权、换发访问令牌和转发推送，不读取邮件内容，所以 e2-micro 足够。

## 执行规则

1. 工作目录是仓库根目录。按步骤顺序执行，每一步的「完成标志」全部满足后才进入下一步。
2. 标 **【用户】** 的步骤需要用户本人在浏览器或终端里操作。把该步骤的说明原样转给用户，等用户回复已完成，再执行该步骤的核验。
3. 以下都是**密钥**：`server/.env` 的内容、`GOOGLE_CLIENT_SECRET`、`TOKEN_KEY`、Cloudflare Tunnel 令牌、`VAPID_PRIVATE_KEY`、`*.sqlite` 数据库。密钥只通过本手册给出的管道命令和脚本传递。命令输出、对话、提交记录和文件里只出现密钥的名称，不出现它们的值。
4. 遇到以下情况，停下来把完整的错误信息和你的判断告诉用户，等用户决定：
   - 同一条命令按本手册排查后仍然失败；
   - 任何会产生费用、但本手册没有提到的提示；
   - 需要删除或覆盖已有的虚拟机、DNS 记录、Tunnel 或 Google Cloud 资源；
   - 实际情况和本手册描述不一致。
5. 本机访问 Google 需要代理。`gcloud` 命令超时或报网络错误时，先确认代理可用：`server/.env` 里配置了 `HTTPS_PROXY`，可以用 `gcloud config set proxy/type http`、`proxy/address`、`proxy/port` 设置同一个代理。

## 固定参数

| 名称 | 值 |
|---|---|
| 公网地址 | `https://gmail.haibo.dev`（`haibo.dev` 在 Cloudflare 管理） |
| 虚拟机名称 | `gmailchecker` |
| 区域 | `us-west1-b` |
| 扩展 ID | `modegdfcdmdglhkgiddkbmhkpcibhfhn`（由 `extension/manifest.json` 的 `key` 固定） |
| 服务器上的代码目录 | `/opt/gmailchecker/server` |
| 服务器上的配置文件 | `/etc/gmailchecker/env` |
| 服务器上的数据库 | `/var/lib/gmailchecker/gmail.sqlite` |

脚本 `deploy/gcp/push.sh` 读取环境变量 `VM`、`ZONE`、`DOMAIN`，默认值就是上表的值。

现有生产实例在项目 `gmailchecker-516500`，使用专用子网 `gmailchecker-west`。它有内网 IPv4 和公网 IPv6，SSH 管理经过 Google Cloud IAP。接手已上线服务时，直接使用[日常维护](#参考日常维护)里的 SSH 别名和检查命令。

## 第 0 步：检查本机工具

```bash
gcloud --version
node --version
git status --short
```

完成标志：

- `gcloud` 命令存在。不存在时，请用户安装：`brew install --cask google-cloud-sdk`。
- Node.js 版本不低于 22.13。
- 记下 `git status` 的结果。本手册只在第 10 步生成 `dist/`，这个目录不会进入 git。

## 第 1 步【用户】：登录 Google Cloud 并选定项目

请用户运行：

```bash
gcloud auth login
```

然后由你找出 OAuth 客户端所在的项目。OAuth 客户端 ID 开头的数字就是项目编号，它不是密钥：

```bash
NUMBER=$(grep -oE '^GOOGLE_CLIENT_ID=[0-9]+' server/.env | cut -d= -f2)
gcloud projects list --filter="projectNumber=$NUMBER" --format="value(projectId)"
gcloud config set project 上一条命令输出的项目ID
```

完成标志：`gcloud config get-value project` 输出这个项目 ID。

## 第 2 步：启用 Compute Engine 并检查网络

```bash
gcloud services enable compute.googleapis.com
gcloud compute networks list --format="value(name)"
gcloud compute firewall-rules list --filter="network=default AND allowed[].ports:22" --format="value(name)"
```

- 启用 API 时提示项目没有结算账号：**【用户】** 在 Google Cloud 控制台「结算」里为这个项目关联结算账号，然后重新运行。建议用户同时在「结算 → 预算和提醒」设一个 1 美元的预算提醒。
- 第二条命令的输出里没有 `default`：停下来询问用户。
- 第三条命令没有输出：运行 `gcloud compute firewall-rules create default-allow-ssh --network=default --allow=tcp:22`。

完成标志：API 已启用，`default` 网络存在，且有一条允许 22 端口的防火墙规则。

## 第 3 步：创建虚拟机

先确认还没有同名虚拟机：

```bash
gcloud compute instances list --filter="name=gmailchecker" --format="value(name,zone,status)"
```

有输出时，停下来询问用户是否沿用这台虚拟机。没有输出时创建：

```bash
gcloud compute instances create gmailchecker \
  --zone=us-west1-b --machine-type=e2-micro \
  --image-family=debian-12 --image-project=debian-cloud \
  --boot-disk-size=30GB --boot-disk-type=pd-standard
```

免费额度只包含 `us-west1`、`us-central1`、`us-east1` 区域的一台 e2-micro 和 30 GB 标准磁盘 `pd-standard`。保持上面的机型、区域和磁盘类型不变。虚拟机的外部 IPv4 地址不在免费额度内，按每小时 0.005 美元计费，约每月 3.65 美元。执行这一步前，向用户确认接受这笔费用。

完成标志，下面两条命令分别输出 `RUNNING e2-micro` 和 `pd-standard 30`：

```bash
gcloud compute instances describe gmailchecker --zone=us-west1-b --format="value(status,machineType.basename())"
gcloud compute disks describe gmailchecker --zone=us-west1-b --format="value(type.basename(),sizeGb)"
```

## 第 4 步【用户】：创建 Cloudflare Tunnel

请用户在 Cloudflare 控制台操作：

1. 打开 **Zero Trust**，进入 **Networks → Tunnels**。较新的界面可能叫 **Networks → Connectors → Cloudflare Tunnels**。
2. 点 **Create a tunnel**，类型选 **Cloudflared**，名称填 `gmailchecker`。
3. 在安装连接器的页面，复制 `cloudflared service install` 后面那串令牌，自己保存好，第 7 步要用。不要执行页面上的安装命令，也不要把令牌发给 AI。
4. 进入下一步添加 **Public Hostname**：
   - Subdomain：`gmail`，Domain：`haibo.dev`，Path 留空；
   - Service Type：`HTTP`，URL：`localhost:8787`。
5. 如果提示 `gmail.haibo.dev` 已有 DNS 记录，先确认那条记录不再需要，在 DNS 页面删除后再保存。
6. 如果 `haibo.dev` 开启了 **Bot Fight Mode**（在 Security → Bots），它会拦截第 13 步的 Google 推送。只用定时检查时可以不管；启用推送前要关闭它。

完成标志：用户确认已保存 Tunnel 和 Public Hostname。运行下面的命令，应输出 `530` 或 `502`，表示域名已经指向 Tunnel，只是还没有连接器：

```bash
curl -s -o /dev/null -w '%{http_code}\n' https://gmail.haibo.dev/settings
```

## 第 5 步：上传并安装授权服务

```bash
bash deploy/gcp/push.sh
```

脚本先在本机打包 `server/` 和 `deploy/gcp/`，不包含 `.env`、数据库、依赖和测试，然后上传到虚拟机并运行 `deploy/gcp/setup.sh`。`setup.sh` 会：

- 从 nodejs.org 下载 Node.js，校验通过后安装；
- 安装 cloudflared；
- 加 1 GB 交换空间；
- 创建系统用户 `gmailchecker`，安装依赖；
- 第一次运行时生成 `/etc/gmailchecker/env`，并随机生成其中的 `TOKEN_KEY`；
- 安装 systemd 服务 `gmailchecker` 和配置写入工具 `gmailchecker-set-env`。

第一次运行 `gcloud compute ssh` 会自动生成 SSH 密钥，这是正常现象。整个过程大约几分钟。

完成标志：输出最后一行是「还缺 GOOGLE_CLIENT_ID 和 GOOGLE_CLIENT_SECRET……」。如果配置已经填过，最后一行是「授权服务已运行。」

## 第 6 步：写入 Google 客户端配置

把本机 `server/.env` 里的两项 Google 配置经管道传给服务器，值不会出现在命令行或输出里：

```bash
grep -E '^GOOGLE_CLIENT_(ID|SECRET)=.+' server/.env | \
  gcloud compute ssh gmailchecker --quiet --zone=us-west1-b --command='sudo gmailchecker-set-env'
```

完成标志：

- 输出依次有「已设置 GOOGLE_CLIENT_ID」「已设置 GOOGLE_CLIENT_SECRET」「授权服务已重启。」
- 下面的命令输出 `{"pushKey":null,"mailActions":true}`：

  ```bash
  gcloud compute ssh gmailchecker --quiet --zone=us-west1-b --command='curl -s http://127.0.0.1:8787/settings'
  ```

## 第 7 步【用户】：安装 Tunnel 连接器

请用户在自己的终端运行下面的命令，把「令牌」换成第 4 步保存的那串：

```bash
gcloud compute ssh gmailchecker --zone=us-west1-b --command='sudo cloudflared service install 令牌'
```

完成标志：下面的命令输出 `active`，Cloudflare 控制台里这个 Tunnel 显示为 **Healthy**：

```bash
gcloud compute ssh gmailchecker --quiet --zone=us-west1-b --command='systemctl is-active cloudflared'
```

## 第 8 步：核验公网访问

```bash
curl -s https://gmail.haibo.dev/settings; echo
curl -s -o /dev/null -w '%{http_code}\n' https://gmail.haibo.dev/oauth/page.css
curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' \
  "https://gmail.haibo.dev/oauth/start?challenge=$(printf 'a%.0s' $(seq 43))"
```

完成标志：

- 第一条输出 `{"pushKey":null,"mailActions":true}`；
- 第二条输出 `200`；
- 第三条输出 `302`，跳转地址以 `https://accounts.google.com/o/oauth2/v2/auth` 开头，并且其中的 `redirect_uri` 参数是 `https%3A%2F%2Fgmail.haibo.dev%2Foauth%2Fcallback`。

## 第 9 步【用户】：更新 Google OAuth 设置

请用户在 Google Cloud 控制台（第 1 步选定的项目）→ **Google Auth Platform** 操作：

1. **Clients** → 打开 `server/.env` 里那个 Web 客户端 → **Authorized redirect URIs** 添加 `https://gmail.haibo.dev/oauth/callback`，保存。原有的 `http://localhost:8787/oauth/callback` 保留，本地开发还要用。
2. **Audience** → 如果发布状态是 **Testing**，点 **Publish app** 改为 **In production**，不需要提交审核。处于 Testing 时，Gmail 授权每 7 天就会失效。之后授权页面会显示「Google 尚未验证此应用」，点「高级 → 转至……（不安全）」即可继续，这是自用应用的正常现象。

完成标志：用户确认两项都已保存。重定向地址最终要在第 11 步连接 Gmail 时验证。

## 第 10 步：构建连接新服务器的扩展

```bash
node scripts/build-extension.mjs https://gmail.haibo.dev
```

脚本把 `extension/` 复制到 `dist/GmailChecker/`，并把其中的授权服务地址、网站访问权限和安全策略改为 `https://gmail.haibo.dev`。`extension/` 目录本身保持连接 `http://localhost:8787`，用于本地开发。这和 Chrome 商店无关，`dist/GmailChecker/` 是一个在 `chrome://extensions` 直接加载的扩展目录。

完成标志：

```bash
cat dist/GmailChecker/service-origin.js
node -e 'const m=require("./dist/GmailChecker/manifest.json"); console.log(m.host_permissions.join(" "), "|", m.externally_connectable.matches.join(" "))'
```

第一条输出包含 `"https://gmail.haibo.dev"`；第二条输出包含 `https://gmail.haibo.dev/*`，且不包含 `localhost`。

## 第 11 步【用户】：在 Chrome 中切换到新扩展并连接

两个目录的扩展 ID 相同，同一个 Chrome 个人资料里只能加载其中一个。请用户按顺序操作：

1. 如果当前加载的是 `extension/` 且已经连接过 Gmail：打开扩展弹窗 →「设置」→ 对每个账号点「断开 Gmail」。这会撤销旧的本地授权服务保存的授权。断开前本机的 `npm run dev` 需要在运行。
2. 在 `chrome://extensions` 移除旧的 GmailChecker 卡片。
3. 打开「开发者模式」，点「加载已解压的扩展程序」，选择 `dist/GmailChecker/`。确认卡片上的 ID 是 `modegdfcdmdglhkgiddkbmhkpcibhfhn`。
4. 打开扩展弹窗，点「连接 Gmail」，在 Google 页面完成授权。
5. 回调页显示「Gmail 已连接」，约 1.5 秒后自动关闭。
6. 在弹窗「设置」里重新选择收件箱分类等偏好。
7. 本机的 `npm run dev` 现在可以停止。

完成标志：弹窗显示账号邮箱和未读数，状态为「定时检查」，侧边栏能列出最近邮件。

其他电脑：拉取这个仓库后运行第 10 步的命令，或者直接复制 `dist/GmailChecker/` 目录过去，然后执行上面第 2 到第 6 条。

## 第 12 步【用户】：备份 TOKEN_KEY

`TOKEN_KEY` 加密了数据库里的 Gmail 授权。虚拟机丢失或重建时，有它和数据库备份才能恢复；只丢了它，所有账号都要重新连接。请用户在自己的终端查看，并存进密码管理器：

```bash
ssh gmailchecker 'sudo grep ^TOKEN_KEY= /etc/gmailchecker/env'
```

完成标志：用户确认已保存。

## 第 13 步（可选）：启用即时推送

先询问用户是否需要。不启用时，扩展每分钟检查一次新邮件；启用后，新邮件几秒内就会提醒。用户同意，并已确认第 4 步提到的 Bot Fight Mode 已关闭后，再继续。

创建 Pub/Sub 资源：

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

写入推送配置。`VAPID_SUBJECT` 用用户的联系邮箱，执行前先问用户：

```bash
printf 'PUBSUB_TOPIC=projects/%s/topics/gmailchecker\nPUBSUB_SUBSCRIPTION=projects/%s/subscriptions/gmailchecker-push\nPUBSUB_IDENTITY=gmailchecker-push@%s.iam.gserviceaccount.com\nVAPID_SUBJECT=mailto:用户邮箱\n' \
  "$PROJECT" "$PROJECT" "$PROJECT" | \
  gcloud compute ssh gmailchecker --quiet --zone=us-west1-b --command='sudo gmailchecker-set-env'
```

在服务器上生成 Web Push 密钥，直接写入配置，私钥不会输出：

```bash
gcloud compute ssh gmailchecker --quiet --zone=us-west1-b --command='cd /opt/gmailchecker/server && ./node_modules/.bin/web-push generate-vapid-keys --json | node -e "let s=\"\";process.stdin.on(\"data\",d=>s+=d).on(\"end\",()=>{const k=JSON.parse(s);process.stdout.write(\"VAPID_PUBLIC_KEY=\"+k.publicKey+\"\nVAPID_PRIVATE_KEY=\"+k.privateKey+\"\n\")})" | sudo gmailchecker-set-env'
```

只运行一次。重新生成会换掉密钥，已连接的 Chrome 要重新登记推送。

完成标志：

- 两次写入都输出「授权服务已重启。」；
- `curl -s https://gmail.haibo.dev/settings` 输出中的 `pushKey` 不再是 `null`；
- **【用户】** 在扩展弹窗点「立即检查」，几分钟内状态变为「推送提醒」；给自己发一封邮件，几秒内收到桌面提醒。

## 完成后向用户报告

用一段话说明：

- 每一步的结果，跳过了哪些步骤、为什么；
- 虚拟机名称和区域，公网地址；
- 是否启用了推送；
- 还需要用户做的事，比如其他电脑的安装和 `TOKEN_KEY` 备份。

报告中只写密钥的名称，不写它们的值。

## 参考：日常维护

已配置的开发 Mac 可在任意目录运行 `ssh gmailchecker`。`~/.ssh/config` 中的 `gmailchecker` 别名用 Google Cloud CLI 建立 IAP 通道，再用 `~/.ssh/gmailchecker_ed25519` 登录。该私钥权限为 `600`，对应公钥仅登记在 `gmailchecker` 实例上。虚拟机的 SSH 防火墙只允许 IAP 的 `35.235.240.0/20` 访问 TCP 22。

```bash
ssh gmailchecker 'hostname; systemctl is-active gmailchecker cloudflared'
curl -fsS https://gmail.haibo.dev/settings
```

第一条命令应输出 `gmailchecker` 和两行 `active`。第二条命令验证公网 HTTPS 路径是否能访问授权服务。

在本机，CLI 位于 `~/.local/share/google-cloud-sdk/bin/gcloud`。如果 CLI 登录过期，运行 `~/.local/share/google-cloud-sdk/bin/gcloud auth login`，在浏览器中用有权限的 Google 账号完成授权。也可以在已经授权的 Cloud Shell 中用下面的命令连接。

```bash
gcloud compute ssh gmailchecker --project=gmailchecker-516500 \
  --zone=us-west1-b --tunnel-through-iap
```

| 操作 | 命令 |
|---|---|
| 更新服务器代码 | 推送到 `main` 后由 GitHub Actions 自动部署，见[自动部署](#参考自动部署)。需要手动更新时，按 `deploy/gcp/push.sh` 的打包规则准备源码，通过 `scp` 的 `gmailchecker` 别名上传，再用 SSH 运行第 5 步的 `setup.sh`。在生产环境运行 `push.sh` 前，为脚本中的 `gcloud compute scp` 和 `gcloud compute ssh` 指定项目 `gmailchecker-516500` 并加上 `--tunnel-through-iap`。 |
| 查看服务状态 | `ssh gmailchecker 'systemctl status gmailchecker --no-pager'` |
| 查看服务日志 | `ssh gmailchecker 'sudo journalctl -u gmailchecker -n 100 --no-pager'` |
| 查看隧道状态 | `ssh gmailchecker 'systemctl status cloudflared --no-pager'` |
| 修改配置 | 按第 6 步从标准输入传入配置，远程命令用 `ssh gmailchecker 'sudo gmailchecker-set-env'`。 |
| 系统安全更新 | `ssh gmailchecker 'sudo apt-get update && sudo apt-get -y upgrade'` |

回滚到上一次部署的代码，`push.sh` 每次都会把旧版本保留为 `server.old`：

```bash
ssh gmailchecker 'sudo sh -c "cd /opt/gmailchecker && mv server server.bad && mv server.old server && systemctl restart gmailchecker"'
```

备份数据库。复制一份到虚拟机的 `/tmp`，再下载到本机；文件包含加密后的授权，要和 `TOKEN_KEY` 分开存放：

```bash
ssh gmailchecker 'sudo apt-get install -y -qq sqlite3 && sudo sqlite3 /var/lib/gmailchecker/gmail.sqlite ".backup /tmp/gmail-backup.sqlite" && sudo chown "$USER" /tmp/gmail-backup.sqlite'
scp gmailchecker:/tmp/gmail-backup.sqlite ./gmail-backup.sqlite
```

## 参考：自动部署

`.github/workflows/deploy.yml` 在推送到 `main` 且改动涉及 `server/`、`deploy/gcp/` 或该工作流时运行，也可以在 GitHub 的 Actions 页面手动运行。它先运行全部测试，测试通过后执行以下步骤：

1. 以 GitHub 的 OIDC 令牌通过 Workload Identity Federation 换取服务账号 `gmailchecker-deploy` 的临时凭据。
2. 按 `push.sh` 的规则打包。
3. 经 IAP 通道用部署密钥登录虚拟机上的 `gmailchecker-deploy` 用户。
4. 核验 `https://gmail.haibo.dev`。

权限边界：

- 只有本仓库 `production` 环境在 `main` 上的任务能换到凭据。条件按仓库数字 ID 匹配，仓库改名后依然有效。
- 服务账号只有 `roles/iap.tunnelResourceAccessor` 和 `roles/compute.viewer`，不能修改虚拟机或其他 Google Cloud 资源。
- 部署密钥在 `authorized_keys` 中被限定为只能运行 `sudo gmailchecker-deploy`。该命令从标准输入读取代码包，再调用 `setup.sh`。它不能读取 `/etc/gmailchecker/env`，也不能修改配置。
- 部署密钥只保存在 GitHub 的 `production` 环境密钥 `DEPLOY_SSH_KEY` 中，本机不保留副本。

首次启用时，在已配置的开发 Mac 上从仓库根目录运行一次。需要 gcloud 已登录项目所有者账号、`ssh gmailchecker` 可用，并且 `gh` 已用仓库管理员身份登录：

```bash
bash deploy/gcp/ci-setup.sh
```

脚本可以重复运行。重复运行时，已有资源保持不变，部署密钥会换成新的，可用于定期轮换。部署失败时，先在 Actions 日志中查看失败的步骤。服务已更新但无法正常运行时，按[日常维护](#参考日常维护)中的方法回滚到 `server.old`。

停用自动部署：在 GitHub 删除 `production` 环境，并在虚拟机上运行以下命令：

```bash
ssh gmailchecker 'sudo rm -f /etc/sudoers.d/gmailchecker-deploy && sudo userdel -r gmailchecker-deploy'
```

## 参考：问题排查

| 现象 | 处理 |
|---|---|
| `gcloud` 命令超时 | 按「执行规则」第 5 条检查代理 |
| `https://gmail.haibo.dev` 返回 530 或 1033 | Tunnel 没有连接器在线：检查第 7 步，以及 `cloudflared` 的状态和日志 |
| 返回 502 | Tunnel 正常，但授权服务没运行：查看服务日志 |
| 回调页显示「未能连接扩展」 | 卡片上的扩展 ID 必须是 `modegdfcdmdglhkgiddkbmhkpcibhfhn`，并且加载的是第 10 步构建的 `dist/GmailChecker/` |
| Google 授权页显示 `redirect_uri_mismatch` | 第 9 步的重定向地址没有保存，或者有拼写差异 |
| 弹窗提示「暂时无法连接授权服务」 | 在电脑上打开 `https://gmail.haibo.dev/settings`，看是否返回 JSON |
| 每 7 天需要重新连接一次 | 第 9 步的发布状态还是 Testing |
| 推送不生效，状态一直是「定时检查」 | 检查 Bot Fight Mode 是否关闭，订阅的推送地址和 audience 是否都是 `https://gmail.haibo.dev/pubsub`，以及服务日志里有没有 `/pubsub` 的报错 |

## 参考：拆除

用户决定不再使用时，按顺序：在扩展里断开所有账号，删除虚拟机（`gcloud compute instances delete gmailchecker --zone=us-west1-b`），在 Cloudflare 删除 Tunnel 和 `gmail.haibo.dev` 的 DNS 记录，在 Google Cloud 删除第 13 步创建的 Pub/Sub 资源和服务账号。删除虚拟机会同时删除数据库，执行前先向用户确认。
