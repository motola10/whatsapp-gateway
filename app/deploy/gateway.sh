#!/usr/bin/env bash
# Turn the WhatsApp Gateway on/off. Wraps the commands documented in
# Whatsapp-Gateway-operator-guideline.md — does not replace one-time setup
# (env files, WhatsApp pairing, webhook registration); see the guideline.
#
# Usage:
#   gateway.sh up dev     # WhatsApp provider+Postgres+Redis containers + gateway built & run in background
#   gateway.sh down dev   # stop gateway process + wa-gateway-redis + dev compose stack
#   gateway.sh up prod    # docker compose -f docker-compose.yml up -d, wait for healthy
#   gateway.sh down prod  # docker compose -f docker-compose.yml down
set -euo pipefail

DEPLOY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(dirname "$DEPLOY_DIR")"
DEV_COMPOSE="$DEPLOY_DIR/docker-compose.dev.yml"
PROD_COMPOSE="$DEPLOY_DIR/docker-compose.yml"
PID_FILE="$DEPLOY_DIR/.gateway.pid"
LOG_FILE="$DEPLOY_DIR/.gateway.log"

require_file() {
  if [ ! -f "$1" ]; then
    echo "[gateway] ERROR: missing $1 — see Whatsapp-Gateway-operator-guideline.md" >&2
    exit 1
  fi
}

up_dev() {
  require_file "$APP_DIR/.env"

  docker compose -f "$DEV_COMPOSE" up -d
  docker start wa-gateway-redis 2>/dev/null \
    || docker run -d --name wa-gateway-redis -p 6379:6379 redis:7-alpine

  (cd "$APP_DIR" && pnpm install --frozen-lockfile && pnpm run build)

  # cwd must be $APP_DIR — NestJS ConfigModule reads .env from process.cwd().
  # No subshell wrapper around the backgrounded command — `(cd dir && cmd & echo $!)`
  # captures the subshell's pid, not node's, leaving an untracked orphan on `down`.
  cd "$APP_DIR"
  nohup node --enable-source-maps dist/main >"$LOG_FILE" 2>&1 &
  echo $! >"$PID_FILE"

  echo "[gateway] started (pid $(cat "$PID_FILE")), logs: $LOG_FILE"
  echo "[gateway] check: curl localhost:3000/v1/health/live"
  echo "[gateway] one-time webhook registration (if not already done) — see guideline §7"
}

down_dev() {
  if [ -f "$PID_FILE" ]; then
    kill "$(cat "$PID_FILE")" 2>/dev/null || true
    rm -f "$PID_FILE"
  else
    echo "[gateway] no $PID_FILE — gateway process not started by this script, skipping"
  fi
  pkill -f "node.*dist/main" 2>/dev/null || true  # orphan safety net if PID tracking ever drifts
  docker stop wa-gateway-redis 2>/dev/null || true
  docker compose -f "$DEV_COMPOSE" down
}

up_prod() {
  require_file "$APP_DIR/.env"
  require_file "$DEPLOY_DIR/.env"
  require_file "$DEPLOY_DIR/whatsapp-provider/.env"

  docker compose -f "$PROD_COMPOSE" up -d
  docker compose -f "$PROD_COMPOSE" ps
}

down_prod() {
  docker compose -f "$PROD_COMPOSE" down
}

case "${1:-}/${2:-}" in
  up/dev) up_dev ;;
  down/dev) down_dev ;;
  up/prod) up_prod ;;
  down/prod) down_prod ;;
  *)
    echo "Usage: $0 {up|down} {dev|prod}" >&2
    exit 1
    ;;
esac
