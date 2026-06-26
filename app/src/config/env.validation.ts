import { z } from 'zod';

/**
 * Environment schema. The single source of truth for which variables the
 * gateway needs and how they must be shaped. Validated once at startup
 * (NODE-NEST-8) so the process fails fast on missing/malformed config.
 *
 * Unknown env vars (PATH, HOME, …) are stripped by default — only the keys
 * below are surfaced to the typed config.
 */
export const envSchema = z.object({
  NODE_ENV: z
    .enum(['development', 'test', 'production'])
    .default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  // Inbound webhook shared secret (consumed by the webhook guard — Story 1.5).
  WEBHOOK_SECRET: z.string().min(16, 'must be at least 16 characters'),
  // Redis connection (idempotency/queues/routing — Story 1.7).
  REDIS_URL: z
    .string()
    .regex(
      /^rediss?:\/\/.+/,
      'must be a valid redis:// or rediss:// URL with host',
    ),
  // WhatsApp API provider (WhatsApp transport — Stories 1.5 / 2.4).
  WHATSAPP_API_URL: z
    .url('must be a valid URL')
    .refine((u) => /^https?:\/\//.test(u), 'must use http:// or https://'),
  WHATSAPP_API_KEY: z.string().min(1, 'must not be empty'),
  // Allowlist of sender jids (comma-separated, verbatim — Story 1.6).
  // Empty = deny all (safe default). Include @lid strings as-is.
  ALLOWED_JIDS: z.string().default(''),
  // Allowlist of group jids (comma-separated, verbatim — Story 4.1).
  // Empty = deny all (safe default). Both this AND ALLOWED_JIDS must match (D3).
  ALLOWED_GROUP_JIDS: z.string().default(''),
  // Gateway's own jid, verbatim (Story 4.2). Comma-list not needed — single jid.
  // Empty = mention-gating inert (safe default): no group message can ever match.
  GATEWAY_OWN_JID: z.string().default(''),
  // Filesystem path to the Project root that the agent's cwd will be scoped to (Story 2.3, D6).
  PROJECT_CWD: z.string().min(1, 'must not be empty').default(process.cwd()),
  // Idempotency record TTL in seconds — must outlive a provider re-pair
  // (Story 1.7, D10). Default 86400 (24h); exact duration is an open question.
  IDEMPOTENCY_TTL_SECONDS: z.coerce
    .number()
    .int()
    .positive()
    .max(604_800)
    .default(86400),
  // Session idle eviction TTL in seconds (Story 2.3, AR-SESSION). Default: 3600 (1 hour).
  SESSION_IDLE_TTL_SECONDS: z.coerce
    .number()
    .int()
    .positive()
    .max(86_400)
    .default(3600),
  // Tool approval timeout in seconds (Story 2.6, D8). Default: 300 (5 min).
  APPROVAL_TIMEOUT_SECONDS: z.coerce
    .number()
    .int()
    .positive()
    .max(3600)
    .default(300),
  // Outbound safety limiter (Story 2.4, D4) — rate limit window
  OUTBOUND_RATE_MAX: z.coerce.number().int().min(1).default(1),
  OUTBOUND_RATE_DURATION_MS: z.coerce.number().int().min(100).default(1000),
  // Hard absolute daily send cap (Story 2.4, D4)
  OUTBOUND_DAILY_CAP: z.coerce.number().int().min(1).default(200),
  // Loop-breaker: trips if more than MAX sends in WINDOW_MS (Story 2.4, D4)
  OUTBOUND_LOOP_BREAKER_MAX: z.coerce.number().int().min(1).default(10),
  OUTBOUND_LOOP_BREAKER_WINDOW_MS: z.coerce
    .number()
    .int()
    .min(1000)
    .default(60000),
  // Heartbeat interval in seconds (Story 3.1, D9). Default: 60s.
  HEARTBEAT_INTERVAL_SECONDS: z.coerce
    .number()
    .int()
    .positive()
    .max(86_400)
    .default(60),
  // WhatsApp API provider resilience (Story 3.2, NFR-1) — per-call timeout, retry, circuit-breaker
  WHATSAPP_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(100)
    .max(30_000)
    .default(5000),
  WHATSAPP_MAX_RETRIES: z.coerce.number().int().min(0).max(10).default(3),
  WHATSAPP_RETRY_BASE_MS: z.coerce
    .number()
    .int()
    .min(100)
    .max(10_000)
    .default(500),
  WHATSAPP_CB_THRESHOLD: z.coerce.number().int().min(1).max(100).default(5),
  WHATSAPP_CB_RESET_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(1000)
    .max(300_000)
    .default(30_000),
  // Claude model the agent SDK uses (e.g. "sonnet", "opus", or a full model id).
  // Optional — omitted means the SDK's own CLI-configured default.
  AGENT_MODEL: z.string().min(1).optional(),
  // Override the SDK's bundled native CLI binary — fixes musl/glibc native-binary
  // mismatches (seen on WSL2 hosts) by pointing at a working system `claude` install.
  AGENT_EXECUTABLE_PATH: z.string().min(1).optional(),
  // Proactive-send recipient aliases — label:jid pairs, comma-separated (Story 5.1).
  // Empty = no aliases (safe default). Format: alice:15551234567@s.whatsapp.net,grp:120363@g.us
  RECIPIENT_ALIASES: z.string().default(''),
  // WhatsApp API instance name for proactive sends (Story 5.2). Required — no default.
  // Matches the instance name that appears in inbound webhook payloads (dto.instance).
  WHATSAPP_INSTANCE_NAME: z.string().min(1, 'must not be empty'),
});

export type Env = z.infer<typeof envSchema>;

/**
 * `@nestjs/config` `validate` hook. Throws an aggregated, readable error
 * listing every offending variable so a misconfigured deploy fails at boot
 * with an actionable message rather than at first use.
 */
export function validate(raw: Record<string, unknown>): Env {
  const result = envSchema.safeParse(raw);
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => {
        const key = issue.path.join('.') || '(root)';
        return `  - ${key}: ${issue.message}`;
      })
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${details}`);
  }
  return result.data;
}
