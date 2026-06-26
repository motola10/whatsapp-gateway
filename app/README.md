# WhatsApp Gateway

Backend service that lets an authorized operator **drive Claude Code (the agentic CLI) from WhatsApp**. An inbound WhatsApp message (DM or group @mention) becomes a turn in a Claude Code agent Session scoped to a specific git repo; the agent's output is returned over WhatsApp. The service can also send messages outward (commanded, autonomous, or scheduled).

There is **no UI** — the operator interface is WhatsApp itself; configuration is a file/CLI.

> **Status:** greenfield. This is the Story 1.1 scaffold — a NestJS-on-Fastify skeleton with a health endpoint and CI. Authorization, the agent loop, messaging transport, Redis, and queues are built in later stories (see `../_bmad-output/planning-artifacts/epics.md`).

## Repository layout

This NestJS app lives in the **`app/` subdirectory**, not the repository root. The repo root also holds planning/tooling (`_bmad/`, `_bmad-output/`, `docs/`). Practical consequences:

- Run all `pnpm` commands from `app/`.
- CI (`.github/workflows/ci.yml`) runs with `working-directory: app`.
- Config files (`.env`, `.env.sample`) live under `app/` — `@nestjs/config` resolves them from the process working directory (added in Story 1.2).

## Prerequisites

- **Node.js 22 or 24 LTS** (`engines.node: ">=22 <25"`). An `.nvmrc` pins **22** — run `nvm use`.
- **pnpm 10.12.1** (pinned via `packageManager`). Enable with `corepack enable` (recommended) or install pnpm manually.

## Getting started

```bash
cd app
pnpm install --frozen-lockfile   # install exact, committed versions
pnpm run start:dev               # watch mode on http://localhost:3000
```

Verify it's up:

```bash
curl http://localhost:3000/v1/health
# {"status":"ok"}
```

The server binds `0.0.0.0` (required so the reverse proxy / container can reach it) and serves all routes under the `/v1` URI version prefix.

## Scripts

| Command | Purpose |
|---------|---------|
| `pnpm run start` / `start:dev` | Run (once / watch mode) |
| `pnpm run build` | Compile to `dist/` (`nest build`) |
| `pnpm run typecheck` | `tsc --noEmit` (strict via `@tsconfig/strictest`) |
| `pnpm run lint` / `lint:fix` | ESLint (flat config, type-checked) |
| `pnpm run test` | Unit tests (Jest, `src/**/*.spec.ts`) |
| `pnpm run test:e2e` | E2E tests (boots Fastify, `test/`) |
| `pnpm run test:cov` | Unit tests with coverage |

## Continuous integration

`.github/workflows/ci.yml` runs on push/PR with a frozen-lockfile install, then **lint → typecheck → unit tests → e2e tests → build**. All must pass green.

## Tech stack

- **Runtime/framework:** Node 22/24 LTS · NestJS 11 on the **Fastify** adapter (`@nestjs/platform-fastify`) — never Express.
- **Language:** TypeScript (strict, `@tsconfig/strictest` + `noUncheckedIndexedAccess`).
- **Validation:** `class-validator` / `class-transformer` via a global `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`, `transform`).
- **Tests:** Jest (unit + e2e).

Coming in later stories: typed config + startup secrets validation (1.2), structured no-PII logging (1.3), the WhatsApp provider webhook ingress + allowlist gate + Redis idempotency (1.5–1.7), and the Claude agent loop (Epic 2). The authoritative design lives in `../_bmad-output/planning-artifacts/architecture.md` and `../_bmad-output/project-context.md`.
