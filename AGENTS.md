# GmailChecker 项目指南

## 目录

- `extension/` 是 Chrome 扩展的源码目录。开发时在 `chrome://extensions` 加载此目录。
- `server/` 是 Node.js OAuth 授权服务。修改授权、令牌或推送流程时，保留账号和安装之间的隔离。
- `tests/` 存放扩展测试。`server/local-browser.test.mjs` 使用隔离的 Chrome 和模拟 Gmail 联调。
- `dist/GmailChecker/` 由构建脚本生成。修改源码后重新构建发行包。

## 运行、测试和构建

使用 Node.js 22.13 或更新版本。在仓库根目录执行以下命令。

```bash
npm ci --prefix server
npm run dev
node --test tests/*.test.mjs server/broker.test.js
```

安装测试用 Chromium 后，执行 `npm --prefix server run test:browser`。也可以用 `CHROME_BIN` 指定 Chrome for Testing。用模拟 Gmail 测试发信和回复。

构建发行包时，执行 `node scripts/build-extension.mjs https://oauth.example.com`，并换成实际服务源。服务端 `EXTENSION_ID` 必须与扩展 ID 一致。`extension/manifest.json` 的 `key` 固定了这个 ID，不要修改或删除它。

本机 OAuth 配置见 [本地配置指南](docs/local-setup.html)，生产环境变量见 [授权服务文档](server/README.md)。部署或更新服务器上的授权服务，按 [部署手册](deploy/gcp/README.md) 执行。将 `server/.env`、OAuth 密钥、令牌和 SQLite 文件留在本地或部署环境。

## 接手线上服务

- 线上服务是 `https://gmail.haibo.dev`。虚拟机 `gmailchecker` 位于 Google Cloud 项目 `gmailchecker-516500` 的 `us-west1-b`，通过 Cloudflare Tunnel 对公网提供 HTTPS。
- 在已配置的开发 Mac 上运行 `ssh gmailchecker`。该别名通过 Google Cloud IAP 连接，使用本机 `~/.ssh/gmailchecker_ed25519` 中的专用私钥。公钥登记在该虚拟机上，22 端口只允许 IAP 流量。
- 推送到 `main` 且改动涉及 `server/` 或 `deploy/gcp/` 时，GitHub Actions 会自动测试并部署，见[部署手册的自动部署](deploy/gcp/README.md#参考自动部署)。
- 接手排查时先运行 `ssh gmailchecker 'systemctl is-active gmailchecker cloudflared'`。两行 `active` 代表授权服务和隧道进程都在运行。公网核验和备用登录方式见[部署手册的日常维护](deploy/gcp/README.md#参考日常维护)。
- 私钥留在 `~/.ssh`，不要读取到工具输出、复制到仓库或上传到服务器。若本机 CLI 登录过期，请用户重新完成 Google 授权。
