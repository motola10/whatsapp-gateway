import { validate } from './env.validation';

/**
 * Structured, namespaced application config. Modules read from this shape
 * (e.g. `config.get('redis.url')`) and never touch raw env names or
 * `process.env` directly (NODE-NEST-8).
 */
export interface AppConfig {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  webhookSecret: string;
  allowedJids: string[]; // verbatim sender jids (Story 1.6); empty = deny all
  recipientAliases: Record<string, string>; // label→jid map for proactive sends (Story 5.1); empty = no aliases
  allowedGroupJids: string[]; // verbatim group jids (Story 4.1); empty = deny all
  gatewayOwnJid: string; // verbatim own jid for mention-gating (Story 4.2); empty = mention-gating inert
  projectCwd: string; // D6: agent session cwd — all file-tool paths must resolve within this
  idempotencyTtlSeconds: number; // idemp:{providerMsgId} TTL (Story 1.7, D10)
  sessionIdleTtlSeconds: number; // AR-SESSION: idle eviction TTL; route:{jid} key expires after this many seconds
  approvalTimeoutSeconds: number; // D8: operator must reply /approve or /deny within this window
  heartbeatIntervalSeconds: number; // D9: idle heartbeat interval (Story 3.1)
  evolutionInstanceName: string; // Evolution instance name for proactive sends (Story 5.2)
  agentModel?: string; // Claude model for the agent SDK; undefined = SDK's own default
  agentExecutablePath?: string; // override SDK's bundled native CLI binary; undefined = use built-in
  redis: { url: string };
  evolution: {
    apiUrl: string;
    apiKey: string;
    timeoutMs: number;
    maxRetries: number;
    retryBaseMs: number;
    cbThreshold: number;
    cbResetTimeoutMs: number;
  };
  outbound: {
    rateMax: number;
    rateDurationMs: number;
    dailyCap: number;
    loopBreakerMax: number;
    loopBreakerWindowMs: number;
  };
}

/**
 * `@nestjs/config` `load` factory. Reads `process.env` exactly once — this
 * is the single sanctioned boundary where env is read — through the validated
 * schema, and maps it into the namespaced {@link AppConfig}.
 */
export function configuration(): AppConfig {
  const env = validate(process.env);
  return {
    nodeEnv: env.NODE_ENV,
    port: env.PORT,
    webhookSecret: env.WEBHOOK_SECRET,
    recipientAliases: (() => {
      const raw = env.RECIPIENT_ALIASES.trim();
      if (!raw) return {};
      const map: Record<string, string> = {};
      for (const entry of raw.split(',')) {
        const idx = entry.indexOf(':');
        if (idx < 1) {
          console.warn(
            `[config] RECIPIENT_ALIASES: skipping malformed entry "${entry.trim()}" (no colon)`,
          );
          continue;
        }
        const label = entry.slice(0, idx).trim();
        const jid = entry.slice(idx + 1).trim();
        if (label && jid) map[label] = jid;
      }
      return map;
    })(),
    allowedJids: (() => {
      const jids = env.ALLOWED_JIDS.split(',')
        .map((j) => j.trim())
        .filter((j) => j.length > 0);
      if (env.ALLOWED_JIDS.trim().length > 0 && jids.length === 0) {
        console.warn(
          '[config] ALLOWED_JIDS is set but contains no valid entries after parsing — all senders will be denied.',
        );
      }
      return jids;
    })(),
    allowedGroupJids: (() => {
      const jids = env.ALLOWED_GROUP_JIDS.split(',')
        .map((j) => j.trim())
        .filter((j) => j.length > 0);
      if (env.ALLOWED_GROUP_JIDS.trim().length > 0 && jids.length === 0) {
        console.warn(
          '[config] ALLOWED_GROUP_JIDS is set but contains no valid entries after parsing — all groups will be denied.',
        );
      }
      return jids;
    })(),
    gatewayOwnJid: (() => {
      const jid = env.GATEWAY_OWN_JID.trim();
      if (jid.length === 0) {
        console.warn(
          '[config] GATEWAY_OWN_JID is not set — group @mentions will never be detected; the gateway will stay silent in all groups.',
        );
      }
      return jid;
    })(),
    projectCwd: env.PROJECT_CWD,
    idempotencyTtlSeconds: env.IDEMPOTENCY_TTL_SECONDS,
    sessionIdleTtlSeconds: env.SESSION_IDLE_TTL_SECONDS,
    approvalTimeoutSeconds: env.APPROVAL_TIMEOUT_SECONDS,
    heartbeatIntervalSeconds: env.HEARTBEAT_INTERVAL_SECONDS,
    evolutionInstanceName: env.EVOLUTION_INSTANCE_NAME,
    ...(env.AGENT_MODEL !== undefined && { agentModel: env.AGENT_MODEL }),
    ...(env.AGENT_EXECUTABLE_PATH !== undefined && {
      agentExecutablePath: env.AGENT_EXECUTABLE_PATH,
    }),
    redis: { url: env.REDIS_URL },
    evolution: {
      apiUrl: env.EVOLUTION_API_URL,
      apiKey: env.EVOLUTION_API_KEY,
      timeoutMs: env.EVOLUTION_TIMEOUT_MS,
      maxRetries: env.EVOLUTION_MAX_RETRIES,
      retryBaseMs: env.EVOLUTION_RETRY_BASE_MS,
      cbThreshold: env.EVOLUTION_CB_THRESHOLD,
      cbResetTimeoutMs: env.EVOLUTION_CB_RESET_TIMEOUT_MS,
    },
    outbound: {
      rateMax: env.OUTBOUND_RATE_MAX,
      rateDurationMs: env.OUTBOUND_RATE_DURATION_MS,
      dailyCap: env.OUTBOUND_DAILY_CAP,
      loopBreakerMax: env.OUTBOUND_LOOP_BREAKER_MAX,
      loopBreakerWindowMs: env.OUTBOUND_LOOP_BREAKER_WINDOW_MS,
    },
  };
}
