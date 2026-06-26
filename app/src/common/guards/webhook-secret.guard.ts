import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, timingSafeEqual } from 'node:crypto';

// Minimal interface to avoid importing fastify directly (nodenext resolution)
interface HttpRequest {
  headers: Readonly<Record<string, string | string[] | undefined>>;
}

/**
 * Outer auth boundary for the WhatsApp API provider webhook (NFR-4 / AC1).
 * Rejects before any DTO, mapping, or downstream work runs.
 * Comparison is constant-time: both sides are hashed to a fixed-length
 * SHA-256 digest before crypto.timingSafeEqual, so the check never leaks
 * the expected secret's byte-length via a short-circuit code path.
 * Header: x-webhook-secret.
 *
 * The WhatsApp API provider forwards this via its webhook `headers` config:
 * POST /webhook/set/<instance> with `"headers":{"x-webhook-secret":"..."}`
 * in the body (confirmed against WhatsApp API provider docs and live-tested).
 */
@Injectable()
export class WebhookSecretGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<HttpRequest>();
    const provided = req.headers['x-webhook-secret'];
    const expected = this.config.getOrThrow<string>('webhookSecret');

    if (typeof provided !== 'string') {
      throw new UnauthorizedException();
    }

    // Hash both sides to a fixed-length SHA-256 digest so timingSafeEqual
    // always receives equal-length inputs regardless of secret or header length.
    // This eliminates the length-check short-circuit that would otherwise leak
    // the expected secret's byte-count via timing.
    const digest = (s: string): Buffer =>
      createHash('sha256').update(s).digest();
    if (!timingSafeEqual(digest(provided), digest(expected))) {
      throw new UnauthorizedException();
    }

    return true;
  }
}
