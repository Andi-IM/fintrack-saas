#!/usr/bin/env bash
# ==============================================================================
# Script: deploy-vps.sh
# Description: Automated deployment script for FinTrack MCP Server to remote VPS
#              using SSH key authentication and Docker Compose.
# ==============================================================================

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

# Load environment configuration if .env.deploy exists in current dir or repo root
if [ -f ".env.deploy" ]; then
  echo "Loading deployment configuration from .env.deploy..."
  # shellcheck disable=SC1091
  source .env.deploy
elif [ -f "$REPO_ROOT/.env.deploy" ]; then
  echo "Loading deployment configuration from $REPO_ROOT/.env.deploy..."
  # shellcheck disable=SC1091
  source "$REPO_ROOT/.env.deploy"
fi

# Detect default files
DEFAULT_COMPOSE="$REPO_ROOT/mcp-server/docker-compose.vps.yml"
DEFAULT_ENV="$REPO_ROOT/mcp-server/.env.local"
if [ ! -f "$DEFAULT_ENV" ]; then
  DEFAULT_ENV="$REPO_ROOT/mcp-server/.env"
fi

# Configuration variables (supports both VM_* and VPS_* naming)
VM_HOST="${VM_HOST:-${VPS_HOST:-}}"
VM_USER="${VM_USER:-${VPS_USER:-root}}"
VPS_PORT="${VPS_PORT:-22}"
DEPLOY_SSH_KEY="${DEPLOY_SSH_KEY:-${SSH_KEY_PATH:-~/.ssh/id_ed25519}}"
REMOTE_APP_DIR="${REMOTE_APP_DIR:-/opt/fintrack-mcp}"
LOCAL_ENV_FILE="${LOCAL_ENV_FILE:-$DEFAULT_ENV}"
COMPOSE_FILE="${COMPOSE_FILE:-$DEFAULT_COMPOSE}"
GHCR_USER="${GHCR_USER:-}"
GHCR_PAT="${GHCR_PAT:-}"

# Expand tilde in key path if present
DEPLOY_SSH_KEY="${DEPLOY_SSH_KEY/#\~/$HOME}"

# Validate required variables
if [ -z "$VM_HOST" ]; then
  echo "Error: VM_HOST (or VPS_HOST) is required."
  echo "Example: VM_HOST=123.45.67.89 ./scripts/deploy-vps.sh"
  exit 1
fi

if [ -z "$REMOTE_APP_DIR" ] || [ "${REMOTE_APP_DIR:0:1}" != "/" ] || [ -z "${REMOTE_APP_DIR//\/}" ] \
  || [[ "$REMOTE_APP_DIR" == *"'"* ]] || [[ "$REMOTE_APP_DIR" =~ [[:cntrl:]] ]]; then
  echo "Error: REMOTE_APP_DIR must be an absolute non-root path without single quotes or control characters."
  exit 1
fi

if [ ! -f "$DEPLOY_SSH_KEY" ]; then
  if [ -f "$HOME/.ssh/id_rsa" ]; then
    DEPLOY_SSH_KEY="$HOME/.ssh/id_rsa"
  else
    echo "Error: SSH private key not found at '$DEPLOY_SSH_KEY'."
    exit 1
  fi
fi

if [ ! -f "$LOCAL_ENV_FILE" ]; then
  echo "Error: Local environment file not found at '$LOCAL_ENV_FILE'."
  exit 1
fi

if [ ! -f "$COMPOSE_FILE" ]; then
  echo "Error: Docker compose file not found at '$COMPOSE_FILE'."
  exit 1
fi

SSH_OPTS=(-i "$DEPLOY_SSH_KEY" -p "$VPS_PORT" -o StrictHostKeyChecking=yes)

ssh_vps() {
  ssh "${SSH_OPTS[@]}" "${VM_USER}@${VM_HOST}" "$@"
}

echo "=========================================================="
echo " Starting Deployment to VPS: ${VM_USER}@${VM_HOST}:${VPS_PORT}"
echo " Remote Directory: $REMOTE_APP_DIR"
echo " SSH Key: $DEPLOY_SSH_KEY"
echo " Compose File: $COMPOSE_FILE"
echo " Env File: $LOCAL_ENV_FILE"
echo "=========================================================="

# 1. Test SSH connectivity
echo "Step 1/5: Testing SSH connection..."
ssh_vps "echo 'SSH connection successful. Host: \$(hostname)'"

# 2. Ensure remote directory exists and Docker is available
echo "Step 2/5: Checking remote Docker installation and preparing directory..."
ssh_vps bash -s <<EOF
set -eu
if ! command -v docker > /dev/null 2>&1; then
  echo "Error: Docker is not installed on remote VPS. Please install Docker first." >&2
  exit 1
fi
if [ -L '$REMOTE_APP_DIR' ]; then
  echo "Error: remote app directory must not be a symlink." >&2
  exit 1
fi
umask 077
mkdir -p -- '$REMOTE_APP_DIR'
chmod 700 -- '$REMOTE_APP_DIR'
if [ -L '$REMOTE_APP_DIR' ]; then
  echo "Error: remote app directory must not be a symlink." >&2
  exit 1
fi
if [ -L '$REMOTE_APP_DIR/.env' ]; then
  :
elif [ -e '$REMOTE_APP_DIR/.env' ]; then
  if [ -f '$REMOTE_APP_DIR/.env' ]; then
    chmod 600 -- '$REMOTE_APP_DIR/.env'
  else
    echo "Error: existing remote .env is not a regular file." >&2
    exit 1
  fi
fi
EOF

# 3. Transfer compose and environment files (via cat over ssh, bypassing scp)
echo "Step 3/5: Transferring configuration files to VPS..."
ssh_vps "cat > '$REMOTE_APP_DIR/docker-compose.yml'" < "$COMPOSE_FILE"
ssh_vps "set -eu; umask 077; cd -- '$REMOTE_APP_DIR'; tmp=\$(mktemp .env.XXXXXX); trap 'rm -f -- \"\$tmp\"' EXIT; cat > \"\$tmp\"; chmod 600 \"\$tmp\"; mv -fT -- \"\$tmp\" .env; trap - EXIT; test \"\$(stat -c %a .env)\" = 600; test \"\$(stat -c %a .)\" = 700" < "$LOCAL_ENV_FILE"

# 4. Pull latest image and restart service (podman or docker)
echo "Step 4/5: Pulling latest image and restarting container..."
ssh_vps "podman pull ghcr.io/andi-im/fintrack-saas-mcp:latest 2>/dev/null || docker pull ghcr.io/andi-im/fintrack-saas-mcp:latest"
ssh_vps "cd '$REMOTE_APP_DIR' && (podman compose down --remove-orphans 2>/dev/null || docker compose down --remove-orphans 2>/dev/null || true) && (podman compose up -d 2>/dev/null || docker compose up -d)"

# 5. Verify deployment
echo "Step 5/5: Verifying container status..."
ssh_vps "cd '$REMOTE_APP_DIR' && (podman compose ps 2>/dev/null || docker compose ps)"

echo "=========================================================="
echo " Deployment completed successfully!"
echo " Container is running on ${VM_USER}@${VM_HOST}"
echo "=========================================================="
