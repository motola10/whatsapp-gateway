# WhatsApp Gateway

NestJS service that bridges WhatsApp (via WhatsApp API provider) to a Claude Code agentic loop. Inbound DMs or group @mentions become agent turns scoped to a configured git repo; the agent's response is returned over WhatsApp. Also supports outbound messaging — commanded, autonomous, or scheduled.

**Stack:** Node.js 22, NestJS 11 on Fastify, TypeScript (strict), pnpm, Jest, Docker

## What it does

- Receives WhatsApp webhooks (WhatsApp API provider), validates sender allowlist
- Routes each message into a Claude Code agent session tied to a repo
- Streams the agent's output back to WhatsApp
- Supports scheduled/autonomous outbound messages via Redis queue

## Quick start

```bash
cd app
cp .env.sample .env          # fill in required vars
nvm use                      # Node 22 (pinned in .nvmrc)
corepack enable && pnpm install --frozen-lockfile
pnpm run start:dev           # http://localhost:3000
curl http://localhost:3000/v1/health  # {"status":"ok"}
```

See [`app/README.md`](app/README.md) for full setup, scripts, and CI details.

## Project structure

```
app/          # NestJS application (run all pnpm commands here)
├── src/      # Source
├── test/     # E2E tests
└── ...
```

## Related

Part of a broader agentic HR automation and AI assistant platform — see CV for context on the production system serving 2 enterprise clients.
