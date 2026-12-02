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

本机 OAuth 配置见 [本地配置指南](docs/local-setup.html)，生产环境变量见 [授权服务文档](server/README.md)。部署到 Google Cloud 虚拟机见 [部署指南](deploy/gcp/README.md)。将 `server/.env`、OAuth 密钥、令牌和 SQLite 文件留在本地或部署环境。
