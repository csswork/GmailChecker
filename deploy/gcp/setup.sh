#!/usr/bin/env bash
# Install or update the GmailChecker OAuth service on a Debian 12 VM.
# Usage (on the VM): sudo DOMAIN=gmail.haibo.dev bash setup.sh /path/to/server
set -euo pipefail

SRC=${1:?"用法：sudo bash setup.sh <server 目录>"}
DOMAIN=${DOMAIN:-gmail.haibo.dev}
NODE_VERSION=${NODE_VERSION:-v22.13.1}
APP_USER=gmailchecker
APP_DIR=/opt/gmailchecker
DATA_DIR=/var/lib/gmailchecker
ENV_DIR=/etc/gmailchecker
ENV_FILE=$ENV_DIR/env
HERE=$(cd "$(dirname "$0")" && pwd)

[ "$(id -u)" -eq 0 ] || { echo "请用 sudo 运行。" >&2; exit 1; }
[ -f "$SRC/index.js" ] && [ -f "$SRC/package-lock.json" ] || { echo "找不到服务代码：$SRC" >&2; exit 1; }

apt-get update -qq
apt-get install -y -qq ca-certificates curl xz-utils openssl >/dev/null

# e2-micro has 1 GB of memory; swap keeps npm installs from running out.
if ! swapon --show | grep -q .; then
  fallocate -l 1G /swapfile
  chmod 600 /swapfile
  mkswap /swapfile >/dev/null
  swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

# Node.js from nodejs.org, verified against the published checksum.
if [ "$(/usr/local/bin/node -v 2>/dev/null || true)" != "$NODE_VERSION" ]; then
  arch=$(dpkg --print-architecture)
  case "$arch" in amd64) arch=x64 ;; arm64) arch=arm64 ;; *) echo "不支持的架构：$arch" >&2; exit 1 ;; esac
  name=node-$NODE_VERSION-linux-$arch.tar.xz
  tmp=$(mktemp -d)
  curl -fsSL "https://nodejs.org/dist/$NODE_VERSION/$name" -o "$tmp/$name"
  curl -fsSL "https://nodejs.org/dist/$NODE_VERSION/SHASUMS256.txt" -o "$tmp/SHASUMS256.txt"
  (cd "$tmp" && grep " $name\$" SHASUMS256.txt | sha256sum -c -)
  mkdir -p /usr/local/lib/nodejs
  rm -rf "/usr/local/lib/nodejs/node-$NODE_VERSION-linux-$arch"
  tar -xJf "$tmp/$name" -C /usr/local/lib/nodejs
  for bin in node npm npx; do ln -sf "/usr/local/lib/nodejs/node-$NODE_VERSION-linux-$arch/bin/$bin" "/usr/local/bin/$bin"; done
  rm -rf "$tmp"
fi

# cloudflared from Cloudflare's package repository. The tunnel token is installed separately.
if ! command -v cloudflared >/dev/null; then
  install -d -m 0755 /usr/share/keyrings
  curl -fsSL https://pkg.cloudflare.com/cloudflare-main.gpg -o /usr/share/keyrings/cloudflare-main.gpg
  echo 'deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main' \
    > /etc/apt/sources.list.d/cloudflared.list
  apt-get update -qq
  apt-get install -y -qq cloudflared >/dev/null
fi

id "$APP_USER" >/dev/null 2>&1 || useradd --system --home-dir "$DATA_DIR" --shell /usr/sbin/nologin "$APP_USER"
install -d -o "$APP_USER" -g "$APP_USER" -m 0700 "$DATA_DIR"
install -d -o root -g root -m 0755 "$APP_DIR"

# Replace the code; the database and configuration live elsewhere and are kept.
rm -rf "$APP_DIR/server.new"
cp -a "$SRC" "$APP_DIR/server.new"
rm -rf "$APP_DIR/server.new/node_modules" "$APP_DIR/server.new"/.env* "$APP_DIR/server.new"/*.sqlite*
(cd "$APP_DIR/server.new" && npm ci --omit=dev --no-audit --no-fund --loglevel=error)
chown -R root:root "$APP_DIR/server.new"
rm -rf "$APP_DIR/server.old"
[ -d "$APP_DIR/server" ] && mv "$APP_DIR/server" "$APP_DIR/server.old"
mv "$APP_DIR/server.new" "$APP_DIR/server"

# First install: write a configuration with a fresh token key. Existing files are never overwritten.
install -d -o root -g "$APP_USER" -m 0750 "$ENV_DIR"
if [ ! -f "$ENV_FILE" ]; then
  umask 077
  cat > "$ENV_FILE" <<EOF
PUBLIC_ORIGIN=https://$DOMAIN
EXTENSION_ID=modegdfcdmdglhkgiddkbmhkpcibhfhn
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
TOKEN_KEY=$(openssl rand -base64 32)
DATABASE=$DATA_DIR/gmail.sqlite
HOST=127.0.0.1
PORT=8787
# 推送（可选），见部署指南第 8 步
# PUBSUB_TOPIC=
# PUBSUB_SUBSCRIPTION=
# PUBSUB_IDENTITY=
# VAPID_SUBJECT=
# VAPID_PUBLIC_KEY=
# VAPID_PRIVATE_KEY=
EOF
  chown root:"$APP_USER" "$ENV_FILE"
  chmod 0640 "$ENV_FILE"
  echo "已生成 $ENV_FILE，其中 TOKEN_KEY 已随机生成，请备份。"
fi

install -m 0644 "$HERE/gmailchecker.service" /etc/systemd/system/gmailchecker.service
install -m 0755 "$HERE/gmailchecker-set-env" /usr/local/sbin/gmailchecker-set-env
install -m 0755 "$HERE/gmailchecker-deploy" /usr/local/sbin/gmailchecker-deploy
systemctl daemon-reload
systemctl enable gmailchecker >/dev/null 2>&1

if grep -Eq '^GOOGLE_CLIENT_(ID|SECRET)=$' "$ENV_FILE"; then
  echo "还缺 GOOGLE_CLIENT_ID 和 GOOGLE_CLIENT_SECRET。用 gmailchecker-set-env 写入后服务会自动启动，见部署手册第 6 步。"
  exit 0
fi
systemctl restart gmailchecker
sleep 2
if curl -fsS http://127.0.0.1:8787/settings >/dev/null; then
  echo "授权服务已运行。"
else
  echo "授权服务没有正常启动，查看日志：sudo journalctl -u gmailchecker -n 50" >&2
  exit 1
fi
