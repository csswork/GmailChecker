#!/usr/bin/env bash
# Upload the service code from this checkout to the VM and install or update it.
# Usage (on your computer, in the repository root): VM=gmailchecker ZONE=us-west1-b bash deploy/gcp/push.sh
set -euo pipefail

VM=${VM:-gmailchecker}
ZONE=${ZONE:-us-west1-b}
DOMAIN=${DOMAIN:-gmail.haibo.dev}
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

# Secrets, local databases, dependencies and browser tests stay on this computer.
COPYFILE_DISABLE=1 tar --no-xattrs -C "$ROOT" -czf "$TMP/gmailchecker.tgz" \
  --exclude node_modules --exclude '.env' --exclude '.env.*' \
  --exclude '*.sqlite' --exclude '*.sqlite-*' --exclude '*.test.*' --exclude .DS_Store \
  server deploy/gcp

gcloud compute scp --quiet --zone "$ZONE" "$TMP/gmailchecker.tgz" "$VM":/tmp/gmailchecker.tgz
gcloud compute ssh "$VM" --quiet --zone "$ZONE" --command "set -e
rm -rf /tmp/gmailchecker && mkdir /tmp/gmailchecker
tar -xzf /tmp/gmailchecker.tgz -C /tmp/gmailchecker
sudo DOMAIN='$DOMAIN' bash /tmp/gmailchecker/deploy/gcp/setup.sh /tmp/gmailchecker/server
rm -rf /tmp/gmailchecker /tmp/gmailchecker.tgz"
