# WhatsApp Gateway (WA Engine) — Operator Guideline

How to deploy, configure, and operate the MVP WhatsApp→Claude Code gateway so an authorized phone can drive an AI agent over WhatsApp DMs. All claims below were verified against the codebase (commit `12aa9f1`).

---

## 1. What it is & the core constraint

* **Purpose:** Bridges WhatsApp DMs to **Claude Code** (the agentic CLI via `@anthropic-ai/claude-agent-sdk`) — not the Messages API. An allowlisted phone chats in natural language; the agent reads/edits a target repo and replies.
* **One instance = one project = one WhatsApp number.** The agent is scoped to a single repo via `PROJECT_CWD`. To serve another project, point `PROJECT_CWD` at it (and use a separate number/instance). Multi-project routing from one number is **post-MVP (Epic 6)**, not built.
* **Reactive only (MVP).** It replies to inbound DMs. Proactive/scheduled sending is post-MVP (Epic 5).

> The agent runs **inside the gateway process** scoped to `PROJECT_CWD`. That repo must be reachable at that path (bind-mounted in the container deploy).

---

## 2. Prerequisites

* **A spare WhatsApp number** — never your main number (ban risk).
* **Claude Code credentials** available to the gateway (see §4 — this is a real gotcha for containers).
* **Docker + Docker Compose** (for WhatsApp provider + Redis, and the production stack).
* **Production only:** a VPS + a domain pointed at it (for Caddy automatic TLS).

---

## 3. Configuration reference

`app/.env` (gateway runtime) — copy from `app/.env.sample`, never commit it.

| Variable | Purpose |
| :--- | :--- |
| `PROJECT_CWD` | Absolute path to the target git repo the agent operates on |
| `ALLOWED_JIDS` | Comma-separated sender jids allowed to use the agent (verbatim, as WhatsApp provider reports them) |
| `WEBHOOK_SECRET` | Shared secret for the inbound webhook guard (≥16 chars) |
| `WHATSAPP_API_URL` | WhatsApp provider base URL (`http://localhost:8080` host mode / `http://whatsapp-provider:8080` prod) |
| `WHATSAPP_API_KEY` | Must match WhatsApp provider's `AUTHENTICATION_API_KEY` |
| `REDIS_URL` | `redis://localhost:6379` host mode / `redis://redis:6379` prod |
| `SESSION_IDLE_TTL_SECONDS` | Session idle eviction (default `3600` = 1h) |
| `APPROVAL_TIMEOUT_SECONDS` | Window to reply `/approve` (default `300`; bump to `600` for manual phone tests) |
| `HEARTBEAT_INTERVAL_SECONDS` | Out-of-band liveness log cadence (default `60`) |
| `OUTBOUND_DAILY_CAP` | Hard daily send cap, ban-risk kill-switch (default `200`) |

> **The `jid` format varies by sender** — DMs can arrive as either `<number>@s.whatsapp.net` (phone form) or `<digits>@lid` (WhatsApp's Linked ID privacy form; the digits are an internal id, not the phone number). Both are valid DM senders — don't assume one. Set `ALLOWED_JIDS` to exactly the value seen in the gateway log's `webhook.inbound` event (or the `unauthorized` warning log if the sender isn't allowlisted yet).

---

## 4. Agent credentials (REQUIRED — known gap)

* **The adapter uses ambient Claude Code auth.** There is **no** `ANTHROPIC_API_KEY` in the env schema, `.env.sample`, or the compose.
* **Host mode:** works automatically from your existing `~/.claude` login (verified — the live test ran with no API key set).
* **Container/production mode (canonical):** set **`ANTHROPIC_API_KEY=...`** in `app/.env` (passed into the gateway container). Per the Agent SDK docs, the supported auth methods are `ANTHROPIC_API_KEY` (or Bedrock/Vertex/Foundry via `CLAUDE_CODE_USE_*`); **subscription/OAuth login is not a supported SDK auth path**, so prefer the API key for containers.
* **Alternative:** mounting your `~/.claude` into the container carries your own login and works, but `ANTHROPIC_API_KEY` is the documented method.

> This is the one piece the deploy stack does not wire up. Set `ANTHROPIC_API_KEY` before relying on a containerized deploy.

---

## 5. Deploy — Path A: local/host mode (quickest)

Best when the target repo is on your machine and "runs while my machine is on" is acceptable.

**Recommended: `app/deploy/gateway.sh`** — wraps every step below into one up/down pair (live-verified end-to-end, including the idempotent `wa-gateway-redis` create-or-resume and teardown of the background gateway process):

```bash
bash app/deploy/gateway.sh up dev      # containers + wa-gateway-redis + build + run (detached)
bash app/deploy/gateway.sh down dev    # stop gateway process + wa-gateway-redis + dev stack (no -v — keeps WA pairing)
```

> Fill `app/.env` first (§3) — `up dev` fails fast if it's missing. The gateway runs via `nohup`; PID tracked at `app/deploy/.gateway.pid`, logs at `app/deploy/.gateway.log`. Re-running `up dev` resumes `wa-gateway-redis` (`docker start`) rather than recreating it.

Manual steps (what the script automates — use this if you need to run a step individually):

```bash
# 1. WhatsApp provider (holds the WhatsApp connection) + Postgres + Redis
docker compose -f app/deploy/docker-compose.dev.yml up -d
docker start wa-gateway-redis          # gateway's own Redis on :6379

# 2. Fill app/.env (PROJECT_CWD, ALLOWED_JIDS, WEBHOOK_SECRET, WHATSAPP_API_URL=http://localhost:8080,
#    WHATSAPP_API_KEY, REDIS_URL=redis://localhost:6379). Claude creds via ~/.claude.

# 3. Build + run the gateway
cd app && pnpm install --frozen-lockfile && pnpm run build
node --enable-source-maps dist/main
```

Then pair + register the webhook (§7) using `http://host.docker.internal:3000/v1/webhook` as the target.

---

## 5b. Deploy — shipping to a different machine (pre-built bundle)

Use `build-bundle.sh` (repo root) + `app/deploy/bundle-deploy.sh` instead of Path A when the gateway will run on a **different machine** than the one with the target repo's checkout. `build-bundle.sh` builds locally and assembles `deploy-bundle/` (no `node_modules` — pnpm's symlinks don't survive a cross-machine copy; `deploy.sh up` installs fresh via `npm install --omit=dev` on first run instead). Copy `deploy-bundle/` to the target, `cp .env.sample .env` and fill it in, then `./deploy.sh up` / `./deploy.sh down`.

> Two gotchas hit live deploying to a WSL2 target: **(1)** `NODE_ENV` must be `production` — `development` triggers pino's `pino-pretty` transport, a devDependency `--omit=dev` never installs, crashing the process on boot. `.env.sample` now defaults to `production`. **(2)** `host.docker.internal` in the webhook URL (§7) didn't route back into the bare host-mode process — WhatsApp provider could resolve the name but the gateway never received the call. Fix: get the container's bridge gateway IP instead and use that in the webhook URL: `docker exec <whatsapp-provider-container> ip route | grep default`. That IP isn't guaranteed stable across a `docker compose down`/`up` that recreates the network — re-check and re-register if webhooks silently stop arriving.

---

## 6. Deploy — Path B: production VPS (unattended)

Uses the committed `app/deploy/docker-compose.yml` (5 services: gateway, WhatsApp provider v2.3.7 digest-pinned, Redis, Postgres, Caddy) — only Caddy binds host 80/443; `restart: always` + healthchecks on all.

> **Verification status:** Path A (host mode) was live-tested end-to-end on real WhatsApp. Path B has been validated in parts — compose config + interpolation, WhatsApp provider healthcheck → `healthy`, the `PROJECT_CWD` bind-mount, and the password single-source — but the **full production bring-up (gateway image build, Caddy TLS issuance, agent running inside the container) has not yet been run end-to-end.** Treat the first prod deploy as a shakedown; confirm `ANTHROPIC_API_KEY` (§4) and watch all services reach `(healthy)`.

| File | Set |
| :--- | :--- |
| `app/deploy/.env` | `POSTGRES_PASSWORD=...` and `PROJECT_CWD=/abs/path/to/project` (compose-interpolation file — NOT a container env_file) |
| `app/.env` | prod values (service-name URLs) **plus `ANTHROPIC_API_KEY`** (§4) |
| `app/deploy/whatsapp-provider/.env` | `AUTHENTICATION_API_KEY` (the DB URI is auto-injected from `POSTGRES_PASSWORD`) |
| `Caddyfile` | replace `example.com` with your real domain |

**Recommended: `app/deploy/gateway.sh`** — thin wrapper around the same two commands below, plus a fail-fast guard for the three required env files. Not separately live-verified beyond syntax (see verification status above — needs a real VPS/domain run):

```bash
bash app/deploy/gateway.sh up prod      # docker compose up -d, then ps (watch for all healthy)
bash app/deploy/gateway.sh down prod    # docker compose down
```

Manual steps (what the script automates):

```bash
# The target repo must exist on the VPS at PROJECT_CWD (bind-mounted into the gateway).
docker compose -f app/deploy/docker-compose.yml up -d
docker compose -f app/deploy/docker-compose.yml ps   # wait for all (healthy)
```

> `POSTGRES_PASSWORD` is a single source of truth: it drives both Postgres and WhatsApp provider's DB connection. Put it only in `app/deploy/.env`. An unset value fails fast (`up` aborts).

---

## 7. Pairing & webhook registration

> **Not actually one-time — two distinct failure modes to check after any re-pair:**
>
> 1. **Missing webhook (new instance).** Re-pairing (re-scanning the QR after a disconnect/logout) can create a **new WhatsApp provider instance with a new name** — webhook config does not carry over from the old instance. Symptom: gateway receives **no inbound POSTs at all**. Check: `curl -H "apikey: $WHATSAPP_API_KEY" http://localhost:8080/instance/fetchInstances` for the current instance name and `connectionStatus`, then `curl -H "apikey: $WHATSAPP_API_KEY" http://localhost:8080/webhook/find/<instance>` — `null` means re-run the registration below against the new name. Seen live: the same gateway went through instance names `spike` → `wa-ito` → `wg-ito` across three re-pairs in one session.
> 2. **Wrong secret (webhook exists, but rejected).** `webhook/find/<instance>` returns a config, but its `headers.x-webhook-secret` doesn't match the current `WEBHOOK_SECRET` in `.env` — e.g. `.env` still has the `.env.sample` placeholder `replace-with-a-long-random-secret`, or the secret was rotated on one side only. Symptom: gateway logs show `401` on every inbound POST — the request *arrives*, it just fails the guard. Fix: either edit `.env`'s `WEBHOOK_SECRET` to match what's already registered, or re-run the registration below with the value you want and restart the gateway so it picks up the same value.

* **Pair (host mode):** open `http://localhost:8080/manager` (WhatsApp provider Manager UI — bare `http://localhost:8080` only returns a JSON welcome message, not the UI), scan the QR with the spare phone.
* **Pair (production):** WhatsApp provider's 8080 is bound loopback-only — SSH-tunnel it: `ssh -L 8080:127.0.0.1:8080 <vps>`, then open `http://localhost:8080/manager` and scan.
* **Register the webhook** (run where `localhost:8080` is reachable — the host in either mode):

```bash
curl -X POST http://localhost:8080/webhook/set/<instance> \
  -H "apikey: $WHATSAPP_API_KEY" -H "Content-Type: application/json" \
  -d '{"webhook":{"url":"https://<domain>/v1/webhook","enabled":true,"headers":{"x-webhook-secret":"<value-of-WEBHOOK_SECRET-in-app/.env>"},"events":["MESSAGES_UPSERT","CONNECTION_UPDATE"]}}'
```

> `WEBHOOK_GLOBAL_*` env vars are unreliable — **per-instance registration is the only reliable path.** `enabled:true` is required — WhatsApp provider 400s without it. `headers` is how `WEBHOOK_SECRET` (§3) actually reaches the gateway's guard; omit it and every webhook call gets a 401. Use `host.docker.internal` in the url for host mode, `https://<domain>` for production — but see §5b if that doesn't route through on your target machine.

---

## 8. Using it — chatting with the agent

* **DM the paired number** from an allowlisted phone, in natural language.
* **Read-only requests run immediately:** "What does the auth module do?" → the agent uses `Read`/`Grep`/`Glob` and replies.
* **Edits require approval:** an edit request sends a `🔐 Approval required` prompt with a UUID to your phone. Reply within `APPROVAL_TIMEOUT_SECONDS`:

| Command | Effect |
| :--- | :--- |
| `/approve <uuid>` | Apply the pending tool call |
| `/deny <uuid>` | Reject it |

> These are the **only** two commands. There is no `/new`, `/fork`, `/switch`, or `/reset`.

---

## 9. Session & context model

* **One session per sender jid** (`route:{jid} → { projectId, sessionId }` in Redis). Same number = same continuous session, resumed each message; different numbers = independent sessions.
* **It is a genuine Claude Code session.** The gateway stores only the `sessionId` pointer and resumes via native `options.resume`. Conversation history, **context-window management, and auto-compaction are owned by Claude Code** — identical to a CLI session. Verified to survive a gateway restart.
* **Idle eviction:** after `SESSION_IDLE_TTL_SECONDS` of silence the route expires — the **next** message starts a fresh session (the gateway loses the resume pointer; it cannot reattach to a prior session in the MVP).
* **Manual reset:** `docker exec wa-gateway-redis redis-cli DEL "route:<jid>"` forces the next message into a new session.

> You cannot inspect context usage (token %/compaction) over WhatsApp — only the final text reply is returned. Context is *managed* like a CLI session, not *reported*.

---

## 10. Reliability behavior (verified live)

| Behavior | What happens |
| :--- | :--- |
| **Idempotency (D10)** | A redelivered message (same provider id) is dropped (`webhook.duplicate`) — one turn, one reply |
| **WhatsApp link down (3.3)** | `connection.update` non-`open` → degrade + **pause outbound queue**; `open` → resume |
| **WhatsApp provider down (3.2)** | Circuit breaker opens after 5 failures → pause outbound + self-probe every 30s → close + flush on recovery |
| **Hard crash (3.4)** | Job stuck `processing` is re-driven on restart (stalled-job recovery); idempotency prevents a double-send → exactly-once |
| **Health** | `/v1/health/live` (no deps), `/v1/health/ready` (Redis + operator health), heartbeat log every 60s reporting `ok`/`degraded` |

> **Known limitation:** during a prolonged WhatsApp provider outage, replies whose BullMQ `attempts:3` exhaust *before* the breaker pauses the queue land in `bull:outbound:failed` and are **lost** (sender gets no reply). Only still-pending jobs flush on recovery. Tracked in `deferred-work.md`.

---

## 11. Operations

| Task | Command |
| :--- | :--- |
| Liveness | `curl localhost:3000/v1/health/live` |
| Readiness (Redis + WA link) | `curl localhost:3000/v1/health/ready` (503 when degraded) |
| Watch for "process dead" | grep gateway logs for the 60s `heartbeat` event; its absence = process down |
| Backup WhatsApp provider DB | `bash app/deploy/backup.sh` → timestamped `.sql.gz` (run while stack is up) |
| Connection state | `curl -H "apikey: $KEY" localhost:8080/instance/connectionState/<instance>` |

---

## 12. Security & limits

* **Gate before agent.** Inbound passes `webhook-secret guard → allowlist gate → idempotency` before any agent call. Unauthorized jids get no reply.
* **Allowed tools: `Read`, `Edit`, `Grep`, `Glob` only.** No `Bash`, no `Write` — deny-by-default for everything else. `Edit` is the only mutating tool and always needs `/approve`.
* **Path containment:** file-tool paths must resolve inside `PROJECT_CWD`. (Residual: under `permissionMode: 'default'` the SDK auto-allows read tools without the containment check — accepted MVP risk DRT-6.)
* **Outbound safety:** sequential sends + rate limiter + hard daily cap (`OUTBOUND_DAILY_CAP`) as a ban-risk kill-switch.
* **Never log message bodies or secrets** (NFR-6). **Never commit `.env`** — only `.env.sample` (a pre-write hook enforces this).

---

## 13. Troubleshooting

| Symptom | Likely cause / fix |
| :--- | :--- |
| Inbound returns 401 | Wrong/missing `x-webhook-secret` — must match `WEBHOOK_SECRET` |
| Authorized but no reply | Sender jid not in `ALLOWED_JIDS` (must be verbatim — check the `webhook.inbound` log for the exact jid) |
| Webhook 404 | Missing `/v1` prefix in the registered url |
| Agent turn fails (container) | Missing Claude credentials — set `ANTHROPIC_API_KEY` (§4) |
| `inbound.job.failed`: "Claude Code native binary ... failed to launch" (musl/glibc mismatch) | Seen on WSL2 hosts — the SDK's bundled native binary doesn't match the host's libc. Fix: set `AGENT_EXECUTABLE_PATH` in `.env` to a working system `claude` install (`which claude`) |
| Reply not delivered | WhatsApp provider instance not `open` (re-pair), or circuit breaker open (check `/v1/health/ready`) |
| Agent "remembers" stale context | Resumed session — `DEL route:<jid>` to start fresh |
| Stack won't come up (prod) | `POSTGRES_PASSWORD` unset in `app/deploy/.env` (fail-fast guard) |

---

## 14. Known gaps (MVP)

* **No multi-project / session switching** from one number (Epic 6).
* **No proactive/scheduled sending** (Epic 5).
* **Agent credentials not wired** into the container stack — set `ANTHROPIC_API_KEY` manually (§4).
* **Pre-trip outbound reply loss** during a long WhatsApp provider outage (§10).

---

## 15. Understanding — lessons from live debugging

Three things learned operating this gateway against a real WhatsApp account (2026-06-20/21) that aren't obvious from the code alone.

### 15.1 A torn-down spike isn't torn down until the compose file says so

* **What happened:** Story 1.4's dev stack used `WEBHOOK_GLOBAL_ENABLED` pointed at an unauthenticated `capture` listener to grab sample payloads. It was meant to be a ~10-minute spike (per `RUNBOOK.spike-1.4.md`) but was never removed — it ran for days, forwarding **every** event the spare WhatsApp account saw (including unrelated chats) to plaintext JSON in `app/deploy/captured/`.
* **Fix:** deleted the `capture` service and the entire `WEBHOOK_GLOBAL_*` block from `docker-compose.dev.yml` outright, rather than just stopping the container — so it cannot be brought back by a routine `up` in this or any cloned project.

> **Rule:** Never run `WEBHOOK_GLOBAL_*` + a generic capture listener past the lifetime of the spike that needed it. Per-instance webhook registration (§7) is the only delivery path that should run long-term.

### 15.2 When WhatsApp provider's payload 400s after a version bump, read the vendored image — don't capture live traffic

* **Symptom:** after a `connecting` → `open` reconnect, the `connection.update` webhook 400'd. The gateway never learned the link recovered, `operator_health` stayed `degraded`/`wa_link_down`, the outbound queue stayed paused, and replies sat enqueued (`outbound.enqueued`/`turn.done` logged, no `outbound.sent`) even though WhatsApp provider's own `connectionState` already reported `open`.
* **Root cause:** WhatsApp provider v2.3.7's `connection.update: "open"` payload is `{instance, wuid, profileName, profilePictureUrl, state, statusReason}`. `profileName` is new and wasn't declared on `WhatsAppEventDataDto`, so the global `ValidationPipe` (`forbidNonWhitelisted: true`) rejected it.
* **What `wuid` / `profileName` / `sender` actually identify:** all three describe the gateway's **own paired number** — `connection.update` is about the link itself, not a conversation with someone else, so there's no "other party" to report.

  | Field | Location | What it is | Source |
  | :--- | :--- | :--- | :--- |
  | `wuid` | `data.wuid` | The bot's own WhatsApp ID (`<number>@s.whatsapp.net`) | `wuid: this.instance.wuid` |
  | `profileName` | `data.profileName` | The bot's own WhatsApp profile/display name | `profileName: await this.getProfileName()` |
  | `sender` | top-level envelope | Duplicates `wuid` — same own-account number, repeated as envelope metadata | confirmed in `connection-update.json` fixture: `data.wuid` === top-level `sender` |

  Don't confuse this with `messages.upsert`, where the analogous fields (`data.key.remoteJid`, `data.pushName`) identify the **other party** — the chat partner who sent that message, not the bot itself.
* **How it was found — without capturing live PII:** `docker cp` the relevant compiled service file out of the pinned `whatsapp-provider` image and grep it for the webhook-sending call:

```bash
docker cp <whatsapp-provider-container>:/app/dist/api/integrations/channel/whatsapp/whatsapp.baileys.service.js /tmp/baileys.service.js
grep -oE 'sendDataWebhook\("connection\.update",\{[^}]{0,400}' /tmp/baileys.service.js
```

* **Fix:** declared `profileName?: string` on `WhatsAppEventDataDto`, refreshed the stale fixture, ran `webhook.e2e-spec.ts` as the regression check, then rebuilt + restarted the gateway — boot-time reconcile detected WhatsApp provider was already `open` and flushed the stuck replies immediately.

> **Rule:** Don't stand up a new HTTP listener to capture a live payload for diagnosis — that recreates the exact pattern from §15.1, and Claude Code's own auto-mode permission classifier will block it as a recognized PII-leak shape. Reading the vendored, digest-pinned image's own compiled JS is faster, safer, and needs no live traffic.

### 15.3 `PROJECT_CWD` is a per-call SDK option, not the gateway's OS working directory

* **The gateway process itself never `cd`s anywhere** — it stays wherever it was launched (e.g. `app/`). `PROJECT_CWD` is instead passed as an explicit `cwd` option on every Agent SDK call (`claude-agent.adapter.ts`).
* The SDK uses that declared `cwd` — not the host process's real working directory — to resolve the whole project context (Skills/CLAUDE.md loading, tool sandboxing) and to pick which `~/.claude/projects/<sanitized-path>/` bucket the session transcript lands in.
* **Practical effect:** a WA-bot session's transcript lives under the *target* project's directory, not the gateway repo's. `/resume` only ever scopes to your terminal's actual launch cwd — it has no override — so running `/resume` from the gateway repo will never list a WA-bot session.

> **Rule:** To resume a WA-bot session interactively, launch `claude` with cwd set to the same path as `PROJECT_CWD` (or pass `--resume <sessionId>` from there) — not from the gateway repo.

---

## Key Resources

| Resource | Path |
| :--- | :--- |
| Up/down script (dev + prod) | `app/deploy/gateway.sh` |
| Cross-machine bundle builder | `build-bundle.sh` |
| Bundle up/down script (source) | `app/deploy/bundle-deploy.sh` |
| Production stack | `app/deploy/docker-compose.yml` |
| Dev stack (WhatsApp provider + Redis) | `app/deploy/docker-compose.dev.yml` |
| Env template | `app/.env.sample` |
| TLS reverse-proxy | `app/deploy/Caddyfile` |
| DB backup script | `app/deploy/backup.sh` |
| Project rules for AI agents | `_bmad-output/project-context.md` |
| Deferred items / known issues | `_bmad-output/implementation-artifacts/deferred-work.md` |
