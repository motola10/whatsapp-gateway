#!/usr/bin/env bash
# =============================================================================
# Story 1.4 [SPIKE] — capture helper. Creates a QR-mode WhatsApp API provider instance,
# points its webhook at the in-network capture listener, fetches the pairing QR
# and opens it so you can scan with the spare phone. Idempotent: re-run anytime
# to get a fresh QR.
#
# Prereqs: the dev stack is already up:
#   docker compose -f app/deploy/docker-compose.dev.yml up
#
# Usage (from repo root):
#   bash app/scripts/capture/start-capture.sh
# =============================================================================
set -euo pipefail

BASE="${WHATSAPP_PROVIDER_BASE:-http://localhost:8080}"
KEY="${WHATSAPP_API_KEY:-spike-1-4-local-dev-key}"
INST="${INSTANCE:-spike}"
CAP_URL="http://capture:3001/webhook"   # in-network; Provider -> capture container
QR_PNG="${TMPDIR:-/tmp}/wa-qr.png"

say() { printf '\n\033[1;36m%s\033[0m\n' "$*"; }

say "1/4 Waiting for WhatsApp provider at $BASE ..."
for i in $(seq 1 30); do
  if curl -s -m 5 -o /dev/null -w '%{http_code}' "$BASE/" 2>/dev/null | grep -q 200; then break; fi
  sleep 2
  [ "$i" = 30 ] && { echo "WhatsApp provider not responding — is the stack up?"; exit 1; }
done

say "2/4 (Re)creating QR-mode instance '$INST' (no phone number = QR, not pairing-code) ..."
curl -s -m 15 -X DELETE "$BASE/instance/delete/$INST" -H "apikey: $KEY" -o /dev/null || true
sleep 1
curl -s -m 25 -X POST "$BASE/instance/create" -H "apikey: $KEY" -H 'content-type: application/json' \
  -d "{\"instanceName\":\"$INST\",\"integration\":\"WHATSAPP-BAILEYS\",\"qrcode\":true}" \
  -o /dev/null -w "   create HTTP %{http_code}\n"

say "3/4 Pointing the instance webhook at the capture listener ..."
# NOTE: the global webhook env (WEBHOOK_GLOBAL_*) does NOT reliably deliver in
# The provider, so we set webhook per-instance here (wrapped {webhook:{...}}).
curl -s -m 15 -X POST "$BASE/webhook/set/$INST" -H "apikey: $KEY" -H 'content-type: application/json' \
  -d "{\"webhook\":{\"enabled\":true,\"url\":\"$CAP_URL\",\"byEvents\":false,\"base64\":false,\"events\":[\"QRCODE_UPDATED\",\"CONNECTION_UPDATE\",\"MESSAGES_UPSERT\"]}}" \
  -o /dev/null -w "   webhook/set HTTP %{http_code}\n"

say "4/4 Fetching the pairing QR (Baileys can take ~30-60s to mint the first one) ..."
ok=""
CJ="${TMPDIR:-/tmp}/connect.json"
for i in $(seq 1 40); do
  curl -s -m 15 "$BASE/instance/connect/$INST" -H "apikey: $KEY" -o "$CJ"
  if CJ="$CJ" QR="$QR_PNG" node -e '
    const fs=require("fs");
    const d=JSON.parse(fs.readFileSync(process.env.CJ,"utf8"));
    const b=d.base64||"";
    if(b){fs.writeFileSync(process.env.QR, Buffer.from(b.replace(/^data:image\/\w+;base64,/,""),"base64")); process.exit(0);} process.exit(1);
  ' 2>/dev/null; then ok=1; break; fi
  sleep 2
done
[ -z "$ok" ] && { echo "   Could not fetch QR — check: docker compose -f app/deploy/docker-compose.dev.yml logs whatsapp-provider"; exit 1; }

command -v open >/dev/null && open "$QR_PNG" || echo "   QR saved to $QR_PNG (open it manually)"

cat <<EOF

✅ QR is open ($QR_PNG).
   • Scan it with the SPARE phone: WhatsApp → Linked Devices → Link a Device.
     → fires connection.update (captured).
   • Then from your NORMAL phone, send a text DM to the spare number.
     → fires messages.upsert (captured).
   • The QR refreshes every ~20–60s; if it expires, just re-run this script.

   Watch captures land:  ls -1 app/deploy/captured/
   When you see connection.update.*.json AND messages.upsert.*.json, tell the agent "captured".
EOF
