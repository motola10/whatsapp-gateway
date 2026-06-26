/**
 * Jest setup: provide dummy-but-valid environment so booting `AppModule`
 * (which now requires validated config) works in unit + e2e tests without a
 * real `.env`. These are non-secret placeholders; real values come from the
 * environment in dev/prod. Wired via `setupFiles` in both jest configs.
 */
process.env['NODE_ENV'] = 'test';
process.env['WEBHOOK_SECRET'] = 'test-webhook-secret-0123456789';
process.env['REDIS_URL'] = 'redis://localhost:6379';
process.env['EVOLUTION_API_URL'] = 'http://localhost:8080';
process.env['EVOLUTION_API_KEY'] = 'test-evolution-api-key';
// PORT intentionally omitted -> schema default (3000).
// Allowlist: fixture sender jids so e2e tests pass through the gate (Story 1.6).
// - 100000000000001@lid → v2.2.3 LID-form DM fixture (messages-upsert.dm.json)
// - 15550002222@s.whatsapp.net → v2.3.x phone-form DM fixture (messages-upsert.dm.v2_3.json)
process.env['ALLOWED_JIDS'] = '100000000000001@lid,15550002222@s.whatsapp.net';
