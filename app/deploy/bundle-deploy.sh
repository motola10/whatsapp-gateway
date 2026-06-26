#!/usr/bin/env bash
# Run the gateway from a pre-built deploy-bundle/ (see build-bundle.sh at repo
# root). dist/ is already built; node_modules is installed fresh on first run
# (not shipped in the bundle — pnpm's symlinks don't survive a cross-machine
# copy). Uses ambient ~/.claude auth (host mode) — no API key needed.
#
# Usage (from inside the extracted bundle dir):
#   ./deploy.sh up     # installs deps if needed, WhatsApp provider+Redis, gateway in background
#   ./deploy.sh down   # stop gateway process + wa-gateway-redis + dev stack
set -euo pipefail

BUNDLE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COMPOSE="$BUNDLE_DIR/docker-compose.dev.yml"
PID_FILE="$BUNDLE_DIR/.gateway.pid"
LOG_FILE="$BUNDLE_DIR/.gateway.log"

ensure_deps() {
  # Re-installs if node_modules is missing OR a real dependency fails to
  # resolve (e.g. dangling symlinks from a botched copy/sync onto this machine).
  if ! (cd "$BUNDLE_DIR" && node -e "require.resolve('@fastify/helmet')" 2>/dev/null); then
    echo "[deploy] dependencies missing or broken on this machine — running npm install"
    (cd "$BUNDLE_DIR" && npm install --omit=dev)
  fi
}

up() {
  if [ ! -f "$BUNDLE_DIR/.env" ]; then
    echo "[deploy] ERROR: missing .env — cp .env.sample .env and fill it in first" >&2
    exit 1
  fi

  ensure_deps

  docker compose -f "$COMPOSE" up -d
  docker start wa-gateway-redis 2>/dev/null \
    || docker run -d --name wa-gateway-redis -p 6379:6379 redis:7-alpine

  # No subshell wrapper around the backgrounded command — nesting it in `( ... &)`
  # let node fork to a PID one or two past the one $! captured, leaving an
  # untracked orphan on `down`. Backgrounding directly here keeps $! == node's PID.
  cd "$BUNDLE_DIR"
  nohup node --enable-source-maps dist/main >"$LOG_FILE" 2>&1 &
  echo $! >"$PID_FILE"

  echo "[deploy] started (pid $(cat "$PID_FILE")), logs: $LOG_FILE"
  echo "[deploy] check: curl localhost:3000/v1/health/live"
  echo "[deploy] one-time WhatsApp pairing + webhook registration — see Whatsapp-Gateway-operator-guideline.md §7"
}

down() {
  if [ -f "$PID_FILE" ]; then
    kill "$(cat "$PID_FILE")" 2>/dev/null || true
    rm -f "$PID_FILE"
  else
    echo "[deploy] no $PID_FILE — gateway process not running, skipping"
  fi
  pkill -f "node.*dist/main" 2>/dev/null || true  # ponytail: orphan safety net if PID tracking ever drifts again
  docker stop wa-gateway-redis 2>/dev/null || true
  docker compose -f "$COMPOSE" down

  sleep 1
  local ok=true
  if lsof -i :3000 >/dev/null 2>&1; then
    echo "[deploy] FAIL: something is still listening on port 3000" >&2
    ok=false
  fi
  if pgrep -f "node.*dist/main" >/dev/null 2>&1; then
    echo "[deploy] FAIL: a dist/main process is still running" >&2
    ok=false
  fi
  if [ -n "$(docker compose -f "$COMPOSE" ps -q)" ]; then
    echo "[deploy] FAIL: dev-stack containers still running" >&2
    ok=false
  fi
  if [ "$(docker inspect -f '{{.State.Running}}' wa-gateway-redis 2>/dev/null)" = "true" ]; then
    echo "[deploy] FAIL: wa-gateway-redis still running" >&2
    ok=false
  fi
  if [ "$ok" = true ]; then
    echo "[deploy] confirmed down: port 3000 free, no dist/main process, all containers stopped"
  else
    exit 1
  fi
}

case "${1:-}" in
  up) up ;;
  down) down ;;
  *)
    echo "Usage: $0 {up|down}" >&2
    exit 1
    ;;
esac
