#!/usr/bin/env bash
# Exercises scripts/deploy-vps.sh and mcp-server/scripts/deploy-vps.sh against
# stub ssh/docker/podman functions injected through BASH_ENV (PATH lookup is not
# reliable for stub executables on Windows hosts). The remote env staging
# fragment runs locally: logical remote path /opt/fintrack-test maps to $T/remote.
# Mode assertions need a POSIX filesystem (run on Linux or WSL; NTFS ignores chmod).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT

mkdir -p "$T/work" "$T/remote"

cat > "$T/stubs.sh" <<'STUB'
ssh() {
  local cmd="${@: -1}"
  printf '%s\n' "ssh $*" >> "$STUB_LOG"
  if [ -n "${STUB_FAIL_MATCH:-}" ] && [[ "$cmd" == *"$STUB_FAIL_MATCH"* ]]; then
    return 42
  fi
  if [ "$cmd" = "-s" ]; then
    sed "s#/opt/fintrack-test#$STUB_ROOT#g" | bash -s
    return
  fi
  bash -c "${cmd//\/opt\/fintrack-test/$STUB_ROOT}"
}
docker() { printf '%s\n' "docker $*" >> "$STUB_LOG"; }
podman() { printf '%s\n' "podman $*" >> "$STUB_LOG"; }
STUB

KEY="$T/id_test"
printf 'dummy-key\n' > "$KEY"
COMPOSE="$T/compose.yml"
printf 'services: {}\n' > "$COMPOSE"
ENVFILE="$T/env.local"
printf 'SERVICE_ROLE_KEY=value with spaces\nLINE2=two\n' > "$ENVFILE"

fail() { echo "FAIL: $*" >&2; exit 1; }

run_deploy() {
  local script="$1" remote="$2" app_dir="$2"
  if [[ "$remote" == "$T/remote/"* ]]; then
    app_dir="/opt/fintrack-test/${remote#"$T/remote/"}"
  fi
  ( cd "$T/work" && \
    BASH_ENV="$T/stubs.sh" STUB_LOG="$T/log" STUB_ROOT="$T/remote" \
    VM_HOST="vps.invalid" VM_USER="deploy" VPS_PORT="2222" \
    DEPLOY_SSH_KEY="$KEY" REMOTE_APP_DIR="$app_dir" \
    LOCAL_ENV_FILE="$ENVFILE" COMPOSE_FILE="$COMPOSE" \
    bash "$ROOT/$script" )
}

for script in scripts/deploy-vps.sh mcp-server/scripts/deploy-vps.sh; do
  echo "== $script =="
  REMOTE="$T/remote/$(echo "$script" | tr '/' '_')"
  mkdir -p "$REMOTE"
  chmod 755 "$REMOTE"
  printf 'OLD=1\n' > "$REMOTE/.env"
  chmod 644 "$REMOTE/.env"
  rm -f "$T/log"

  if ! run_deploy "$script" "$REMOTE" > "$T/out" 2>&1; then
    cat "$T/out"
    fail "$script deploy failed"
  fi
  [ "$(stat -c %a "$REMOTE")" = "700" ] || fail "$script did not set directory mode 700"
  [ "$(stat -c %a "$REMOTE/.env")" = "600" ] || fail "$script did not set .env mode 600"
  cmp -s "$REMOTE/.env" "$ENVFILE" || fail "$script did not preserve exact .env bytes"
  grep -q 'mktemp .env.XXXXXX' "$T/log" || fail "$script did not stage .env via mktemp"
  grep -q 'mv -fT' "$T/log" || fail "$script did not atomically rename staged .env"
  if grep -Eq "cat > '[^']*/\.env'" "$T/log"; then
    fail "$script wrote directly to final .env"
  fi
  echo "PASS: $script stages .env atomically and enforces 0700/0600"

  printf 'OLD=2\n' > "$REMOTE/.env"
  chmod 644 "$REMOTE/.env"
  rm -f "$T/log"
  if STUB_FAIL_MATCH='chmod 600 "$tmp"' run_deploy "$script" "$REMOTE" > "$T/out" 2>&1; then
    fail "$script succeeded despite failed env upload"
  fi
  [ "$(cat "$REMOTE/.env")" = "OLD=2" ] || fail "$script did not preserve previous .env on failure"
  if ls -a "$REMOTE" | grep -q '^\.env\.'; then
    fail "$script left temporary env file behind on failure"
  fi
  if grep -q 'compose up' "$T/log"; then
    fail "$script restarted deployment after failed env upload"
  fi
  echo "PASS: $script preserves previous .env and skips restart on failure"

  LINK="$T/remote/link-$(echo "$script" | tr '/' '_')"
  ln -s "$T/work" "$LINK"
  rm -f "$T/log"
  if run_deploy "$script" "$LINK" > "$T/out" 2>&1; then
    fail "$script accepted symlink remote directory"
  fi
  [ ! -e "$T/work/.env" ] || fail "$script uploaded into symlink target"
  echo "PASS: $script rejects symlink remote directory"

  for bad in 'opt/relative' '/' "/opt/fintrack'mcp" $'/opt/fin\ttrack'; do
    rm -f "$T/log"
    if run_deploy "$script" "$bad" > "$T/out" 2>&1; then
      fail "$script accepted unsafe remote directory"
    fi
    if [ -f "$T/log" ]; then
      fail "$script contacted remote for unsafe remote directory"
    fi
  done
  echo "PASS: $script rejects unsafe remote directory values before remote calls"
done

echo "All deploy env permission tests passed."
