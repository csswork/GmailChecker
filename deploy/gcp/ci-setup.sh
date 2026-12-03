#!/usr/bin/env bash
# One-time setup for .github/workflows/deploy.yml. Run on the configured development Mac, in the repository root.
# Needs: gcloud logged in with owner rights on the project, `ssh gmailchecker` working, and `gh` logged in as a repo admin.
# Safe to run again: existing resources are kept, and the deploy key is replaced.
set -euo pipefail

PROJECT=${PROJECT:-gmailchecker-516500}
REPO=${REPO:-csswork/GmailChecker}
VM=${VM:-gmailchecker}
ENVIRONMENT=production
POOL=github
PROVIDER=github-actions
SA_NAME=gmailchecker-deploy
SA=$SA_NAME@$PROJECT.iam.gserviceaccount.com
DEPLOY_USER=gmailchecker-deploy
HERE=$(cd "$(dirname "$0")" && pwd)
command -v gcloud >/dev/null || PATH=$HOME/.local/share/google-cloud-sdk/bin:$PATH
g() { gcloud --project="$PROJECT" --quiet "$@"; }

NUMBER=$(g projects describe "$PROJECT" --format='value(projectNumber)')
REPO_ID=$(gh api "repos/$REPO" --jq .id)

echo "== Google Cloud：Workload Identity Federation 和部署服务账号"
g services enable iamcredentials.googleapis.com sts.googleapis.com iap.googleapis.com
g iam workload-identity-pools describe "$POOL" --location=global >/dev/null 2>&1 ||
  g iam workload-identity-pools create "$POOL" --location=global --display-name="GitHub Actions"
# Only the production environment of this repository (pinned by numeric ID, which survives renames) on main.
# Match the environment claim, not sub: sub's format changes with the repo's OIDC settings (e.g. immutable subjects).
CONDITION="assertion.repository_id=='$REPO_ID' && assertion.ref=='refs/heads/main' && assertion.environment=='$ENVIRONMENT'"
if g iam workload-identity-pools providers describe "$PROVIDER" --location=global --workload-identity-pool="$POOL" >/dev/null 2>&1; then
  g iam workload-identity-pools providers update-oidc "$PROVIDER" --location=global --workload-identity-pool="$POOL" \
    --attribute-condition="$CONDITION"
else
  g iam workload-identity-pools providers create-oidc "$PROVIDER" --location=global --workload-identity-pool="$POOL" \
    --issuer-uri=https://token.actions.githubusercontent.com \
    --attribute-mapping="google.subject=assertion.sub,attribute.repository_id=assertion.repository_id,attribute.ref=assertion.ref" \
    --attribute-condition="$CONDITION"
fi
g iam service-accounts describe "$SA" >/dev/null 2>&1 ||
  g iam service-accounts create "$SA_NAME" --display-name="GmailChecker GitHub deploy"
g iam service-accounts add-iam-policy-binding "$SA" --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/projects/$NUMBER/locations/global/workloadIdentityPools/$POOL/attribute.repository_id/$REPO_ID" >/dev/null
# Open an IAP tunnel to the VM's SSH port, and look the VM up. Nothing else.
for role in roles/iap.tunnelResourceAccessor roles/compute.viewer; do
  g projects add-iam-policy-binding "$PROJECT" --member="serviceAccount:$SA" --role="$role" --condition=None >/dev/null
done

echo "== 虚拟机：部署专用用户，只能运行 sudo gmailchecker-deploy"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
ssh-keygen -q -t ed25519 -N "" -C "github-actions@$REPO" -f "$work/key"
ssh "$VM" 'sudo tee /usr/local/sbin/gmailchecker-deploy >/dev/null && sudo chmod 0755 /usr/local/sbin/gmailchecker-deploy' \
  < "$HERE/gmailchecker-deploy"
{ printf 'restrict,command="sudo -n /usr/local/sbin/gmailchecker-deploy" '; cat "$work/key.pub"; } |
  ssh "$VM" "set -e
id $DEPLOY_USER >/dev/null 2>&1 || sudo useradd --create-home --shell /bin/bash $DEPLOY_USER
sudo install -d -o $DEPLOY_USER -g $DEPLOY_USER -m 0700 /home/$DEPLOY_USER/.ssh
sudo tee /home/$DEPLOY_USER/.ssh/authorized_keys >/dev/null
sudo chown $DEPLOY_USER:$DEPLOY_USER /home/$DEPLOY_USER/.ssh/authorized_keys
sudo chmod 0600 /home/$DEPLOY_USER/.ssh/authorized_keys
echo '$DEPLOY_USER ALL=(root) NOPASSWD: /usr/local/sbin/gmailchecker-deploy' | sudo tee /etc/sudoers.d/$DEPLOY_USER.new >/dev/null
sudo chmod 0440 /etc/sudoers.d/$DEPLOY_USER.new
sudo visudo -cqf /etc/sudoers.d/$DEPLOY_USER.new
sudo mv /etc/sudoers.d/$DEPLOY_USER.new /etc/sudoers.d/$DEPLOY_USER"
KNOWN_HOSTS="$VM $(ssh "$VM" 'cat /etc/ssh/ssh_host_ed25519_key.pub' | cut -d' ' -f1-2)"

echo "== GitHub：production 环境（只允许 main）、变量和部署密钥"
gh api -X PUT "repos/$REPO/environments/$ENVIRONMENT" --input - >/dev/null <<EOF
{"deployment_branch_policy": {"protected_branches": false, "custom_branch_policies": true}}
EOF
gh api "repos/$REPO/environments/$ENVIRONMENT/deployment-branch-policies" --jq '.branch_policies[].name' | grep -qx main ||
  gh api -X POST "repos/$REPO/environments/$ENVIRONMENT/deployment-branch-policies" -f name=main -f type=branch >/dev/null
gh variable set GCP_WORKLOAD_PROVIDER --repo "$REPO" --env "$ENVIRONMENT" \
  --body "projects/$NUMBER/locations/global/workloadIdentityPools/$POOL/providers/$PROVIDER"
gh variable set GCP_DEPLOY_SERVICE_ACCOUNT --repo "$REPO" --env "$ENVIRONMENT" --body "$SA"
gh variable set DEPLOY_KNOWN_HOSTS --repo "$REPO" --env "$ENVIRONMENT" --body "$KNOWN_HOSTS"
gh secret set DEPLOY_SSH_KEY --repo "$REPO" --env "$ENVIRONMENT" < "$work/key"

echo "完成。在 GitHub Actions 里手动运行一次 Deploy 工作流，或推送到 main 验证。"
