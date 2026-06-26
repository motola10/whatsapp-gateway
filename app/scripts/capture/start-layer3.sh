#!/usr/bin/env bash
# =============================================================================
# Epic 1 Layer 3 smoke test — registers the per-instance WhatsApp API webhook
# pointing at the local Nest app (host.docker.internal:3000) with the shared
# secret header, then fetches the pairing QR so you can scan with the spare phone.
#
# Prereqs:
#   1. WhatsApp provider compose stack running:
#      docker compose -f app/deploy/docker-compose.dev.yml up postgres redis whatsapp-provider -d
#   2. Nest-app Redis running:
#      docker run -d --name wa-gateway-redis-layer3 -p 6380:6379 redis:7-alpine ...
#   3. Nest app started (see agent output for the inline env-var command)
#
# Usage (from repo root):
#   bash app/scripts/capture/start-layer3.sh
# =============================================================================
set -euo pipefail

BASE="${WHATSAPP_PROVIDER_BASE:-http://localhost:8080}"
KEY="${WHATSAPP_API_KEY:-spike-1-4-local-dev-key}"
INST="${INSTANCE:-spike}"
NEST_SECRET="${WEBHOOK_SECRET:-layer3-test-secret-01234567890}"
NEST_URL="http://host.docker.internal:3000/v1/webhook"
QR_PNG="${TMPDIR:-/tmp}/wa-qr-layer3.png"

say() { printf '\n\033[1;36m%s\033[0m\n' "$*"; }

say "1/4 Waiting for WhatsApp provider at $BASE ..."
for i in $(seq 1 30); do
  if curl -s -m 5 -o /dev/null -w '%{http_code}' "$BASE/" 2>/dev/null | grep -q 200; then break; fi
  sleep 2
  [ "$i" = 30 ] && { echo "WhatsApp provider not responding — is the stack up?"; exit 1; }
done

say "2/4 (Re)creating QR-mode instance '$INST' ..."
curl -s -m 15 -X DELETE "$BASE/instance/delete/$INST" -H "apikey: $KEY" -o /dev/null || true
sleep 1
curl -s -m 25 -X POST "$BASE/instance/create" \
  -H "apikey: $KEY" -H 'content-type: application/json' \
  -d "{\"instanceName\":\"$INST\",\"integration\":\"WHATSAPP-BAILEYS\",\"qrcode\":true}" \
  -o /dev/null -w "   create HTTP %{http_code}\n"

say "3/4 Registering webhook → Nest app at $NEST_URL (with x-webhook-secret header) ..."
WEBHOOK_RESP=$(curl -s -m 15 -X POST "$BASE/webhook/set/$INST" \
  -H "apikey: $KEY" -H 'content-type: application/json' \
  -d "{
    \"webhook\": {
      \"enabled\": true,
      \"url\": \"$NEST_URL\",
      \"headers\": {\"x-webhook-secret\": \"$NEST_SECRET\"},
      \"byEvents\": false,
      \"base64\": false,
      \"events\": [\"CONNECTION_UPDATE\", \"MESSAGES_UPSERT\"]
    }
  }")
echo "   webhook/set response: $WEBHOOK_RESP"

say "3b/4 Verifying webhook registration ..."
curl -s "$BASE/webhook/find/$INST" -H "apikey: $KEY" | \
  node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{
    const w=JSON.parse(d); console.log("   url:", w.url||w.webhook?.url);
    console.log("   headers:", JSON.stringify(w.headers||w.webhook?.headers));
    console.log("   enabled:", w.enabled??w.webhook?.enabled);
  })'

say "4/4 Fetching pairing QR (may take 30-60s on first start) ..."
ok=""
CJ="${TMPDIR:-/tmp}/connect-layer3.json"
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

command -v open >/dev/null && open "$QR_PNG" || echo "   QR saved to $QR_PNG — open it manually"

cat <<EOF

✅ QR is open ($QR_PNG).

── WHAT TO DO NOW ──────────────────────────────────────────────
  1. Scan the QR with your SPARE phone:
     WhatsApp → Settings → Linked Devices → Link a Device

  2. Once paired, send a plain text DM to the spare number
     from your NORMAL phone (e.g. "hello layer3 test")

── WHAT TO VERIFY (agent will check for you) ───────────────────
  • Nest app logs show: event=webhook.inbound
  • Redis has: idemp:{providerMsgId}  and  bull:execution:* job
  • Tell the agent "paired and sent" when done

  QR refreshes every ~20-60s. If expired, re-run this script.
EOF
