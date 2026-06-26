#!/usr/bin/env bash
# Backup WhatsApp provider's Postgres database (WhatsApp auth/session store).
# Run manually or schedule as a VPS cron: 0 3 * * * /path/to/backup.sh
# Requires: docker compose stack running at app/deploy/docker-compose.yml
set -euo pipefail

BACKUP_DIR="${BACKUP_DIR:-./backups}"
TIMESTAMP=$(date +%Y%m%dT%H%M%S)
OUTFILE="${BACKUP_DIR}/whatsapp-provider-${TIMESTAMP}.sql.gz"
TMPFILE="${OUTFILE}.partial"
COMPOSE_FILE="$(dirname "$0")/docker-compose.yml"

# Never leave a half-written dump behind: clean the .partial on any exit (after a
# successful mv it no longer exists, so this is a harmless no-op on success).
trap 'rm -f "$TMPFILE"' EXIT

mkdir -p "$BACKUP_DIR"

# Fail clearly if postgres isn't running, instead of a cryptic `exec` error mid-cron.
# Use `ps -q` + command substitution (not a pipe to grep): under `set -o pipefail`,
# `grep -q` closing the pipe early can surface a spurious SIGPIPE failure from `ps`.
if [ -z "$(docker compose -f "$COMPOSE_FILE" ps --status running -q postgres)" ]; then
  echo "[backup] ERROR: postgres service is not running — start the stack first." >&2
  exit 1
fi

# Dump to a .partial file first; only promote to the final name on full success, so a
# failed/truncated dump (set -o pipefail catches pg_dump) never looks like a valid backup.
docker compose -f "$COMPOSE_FILE" \
  exec -T postgres \
  pg_dump -U gateway gateway \
  | gzip > "$TMPFILE"

mv "$TMPFILE" "$OUTFILE"

echo "[backup] Written: $OUTFILE"
ls -lh "$OUTFILE"
