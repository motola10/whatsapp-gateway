import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

import type { Params } from 'nestjs-pino';

/**
 * Redaction paths (defence in depth). The primary rule is that callers never
 * pass message bodies or secrets to the logger; this censors them structurally
 * if they ever slip through (NFR-6). Auth headers are also dropped by the `req`
 * serializer below.
 */
const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'messageBody',
  '*.messageBody',
  'text',
  '*.text',
  'WEBHOOK_SECRET',
  '*.WEBHOOK_SECRET',
  'WHATSAPP_API_KEY',
  '*.WHATSAPP_API_KEY',
  'apiKey',
  '*.apiKey',
  'apikey', // WhatsApp API wire format uses lowercase; pino redaction is case-sensitive
  '*.apikey',
  'password',
  '*.password',
];

interface ReqLike {
  id?: string | number;
  method?: string;
  url?: string;
}

interface ResLike {
  statusCode?: number;
}

/**
 * Pure factory for the nestjs-pino options. Pretty (human) output only in
 * local development; `production` and `test` emit raw structured JSON to stdout
 * (test stays raw so logs are machine-assertable).
 */
export function buildPinoOptions(nodeEnv: string): Params {
  const isProduction = nodeEnv === 'production';
  const usePretty = nodeEnv === 'development';

  return {
    pinoHttp: {
      // 'silent' in test keeps CI output clean; 'debug' only in development.
      level: isProduction ? 'info' : nodeEnv === 'test' ? 'silent' : 'debug',
      // Reuse a safe, upstream-supplied correlation id when present.
      // Reject anything that isn't a simple word/hyphen token (max 128 chars)
      // to prevent CRLF log-injection via a crafted x-request-id header.
      genReqId: (req: IncomingMessage): string => {
        const headerId = req.headers['x-request-id'];
        if (typeof headerId === 'string' && /^[\w-]{1,128}$/.test(headerId)) {
          return headerId;
        }
        return randomUUID();
      },
      redact: { paths: REDACT_PATHS, censor: '[Redacted]' },
      serializers: {
        // Drop ALL headers + body — guarantees the webhook-secret/auth headers
        // (Story 1.5) can never be logged, even before we know their names.
        req: (req: ReqLike) => ({
          id: req.id,
          method: req.method,
          url: req.url,
        }),
        res: (res: ResLike) => ({ statusCode: res.statusCode }),
      },
      ...(usePretty
        ? {
            transport: { target: 'pino-pretty', options: { singleLine: true } },
          }
        : {}),
    },
  };
}
