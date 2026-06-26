# Runbook — Story 1.4 spike: capture real WhatsApp provider webhook payloads

**Who runs this:** Tomy (Operator). The dev agent built the stack + capture
listener and is paused waiting for the raw captures this runbook produces.

**What you need:**
- Docker Desktop running.
- A **spare WhatsApp number** to pair into WhatsApp provider (the "gateway" number — treat
  as ban-riskable; this is the unofficial-client risk).
- A **second phone** (your normal WhatsApp) to send a DM *to* the spare number.
- ~10 minutes.

**What you'll produce:** raw `MESSAGES_UPSERT` + `CONNECTION_UPDATE` JSON files in
`app/deploy/captured/`. Hand them back to the agent (just say "captured") and it
will sanitize them into fixtures + write the field-shape note.

---

> **The agent already validated the whole stack** (image, capture pipeline,
> Provider↔capture delivery, QR generation) and fixed two gotchas baked into the
> compose/scripts: a Baileys version override (older one wouldn't generate a QR)
> and per-instance webhook registration (the global-webhook env didn't deliver in
> v2.2.3). So this should be smooth.

## 1. Start the stack

From the repo root:

```bash
docker compose -f app/deploy/docker-compose.dev.yml up
```

Wait until WhatsApp provider is up (DB migrations run on first boot — ~30–60s). You
should see `capture` log: `[capture] listening on :3001 ...`. Leave this terminal
running to watch captures.

> Local API key (in the compose): `spike-1-4-local-dev-key`.

## 2. Get the QR (one command) and pair the spare number

Open a **second terminal** at the repo root:

```bash
bash app/scripts/capture/start-capture.sh
```

This (re)creates a QR-mode instance, registers the capture webhook, fetches the
pairing QR, and **opens it on screen**. On the **spare phone**: WhatsApp →
**Settings → Linked Devices → Link a Device** → scan it.

➡️ On connect, WhatsApp provider fires **`connection.update`** (state `open`) → a file
lands in `app/deploy/captured/`. ✅ (AC1 event #1)

> The QR refreshes every ~20–60s. If it expires before you scan, just re-run
> `bash app/scripts/capture/start-capture.sh` for a fresh one.
> (`QRCODE_UPDATED` events also land in captured/ — ignore them, just a pairing aid.)

## 3. Send a real DM to trigger MESSAGES_UPSERT

From your **second (normal) phone**, send a plain **text** message to the spare
(paired) number — e.g. "hello spike test".

➡️ WhatsApp provider fires **`MESSAGES_UPSERT`**. You'll see it in the capture logs and a
new file in `app/deploy/captured/`. ✅ (AC1 event #2)

> Send just one or two messages. One text DM is enough. (A second short one is a
> useful spare in case the first is odd.)

## 4. Verify the captures landed

```bash
ls -1 app/deploy/captured/
```

You should see at least (filenames use the provider's lowercase-dotted event names):
- `connection.update.<timestamp>.json`
- `messages.upsert.<timestamp>.json`
- (also several `qrcode.updated.<timestamp>.json` — fine to ignore)

Open the `messages.upsert` file and sanity-check it contains your message. These
files contain **real PII** (your number, push name, message text — and the
envelope even carries the WhatsApp provider `apikey`) — that's why `app/deploy/captured/`
is gitignored. The agent will sanitize before committing.

## 5. Tear down

```bash
docker compose -f app/deploy/docker-compose.dev.yml down
# add -v to also wipe the WhatsApp pairing + DB volume:
# docker compose -f app/deploy/docker-compose.dev.yml down -v
```

## 6. Hand back to the agent

Tell the agent **"captured"** (or paste the filenames). It will:
- sanitize the raw payloads → `app/test/fixtures/messages-upsert.dm.json` +
  `connection-update.json`,
- write the field-shape note (`app/test/fixtures/README.md`) that gates the
  Story 1.5 DTO,
- re-verify the build gate and mark the story for review.

---

### Troubleshooting

- **`start-capture.sh` ran but no QR opened:** Baileys can take up to ~60s to mint
  the first QR after a recreate; the script polls 80s. If it still fails, check
  `docker compose -f app/deploy/docker-compose.dev.yml logs whatsapp-provider` and re-run.
- **No webhooks arriving in capture logs:** `start-capture.sh` registers the
  webhook per-instance (the global-webhook env is unreliable in v2.2.3). Re-running
  the script re-registers it. To check what's set: `curl -s http://localhost:8080/webhook/find/spike -H 'apikey: spike-1-4-local-dev-key'`.
- **Endless "connecting", never a QR:** that's the Baileys version block — already
  fixed via `CONFIG_SESSION_PHONE_VERSION` in the compose. If it recurs, the pinned
  web version has gone stale; bump it (current value from
  WhiskeySockets/Baileys `baileys-version.json`).
- **Don't create the instance with a phone `number`** — that switches WhatsApp provider to
  pairing-code mode and no QR renders. `start-capture.sh` deliberately omits it.
- **WhatsApp provider won't start / DB errors:** give Postgres a few seconds (API waits on
  its healthcheck); if wedged, `down -v` then `up` to start clean.
