import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { WebhookSecretGuard } from './webhook-secret.guard';

const VALID_SECRET = 'test-webhook-secret-0123456789';

function makeContext(
  headerValue: string | string[] | undefined,
): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => ({
        headers: { 'x-webhook-secret': headerValue },
      }),
    }),
  } as unknown as ExecutionContext;
}

function makeGuard(secret: string = VALID_SECRET): WebhookSecretGuard {
  const config = { getOrThrow: () => secret } as unknown as ConfigService;
  return new WebhookSecretGuard(config);
}

describe('WebhookSecretGuard', () => {
  it('allows a request with the correct secret', () => {
    const guard = makeGuard();
    expect(guard.canActivate(makeContext(VALID_SECRET))).toBe(true);
  });

  it('rejects when the header is missing (undefined)', () => {
    const guard = makeGuard();
    expect(() => guard.canActivate(makeContext(undefined))).toThrow(
      UnauthorizedException,
    );
  });

  it('rejects when the header is an array (multi-value)', () => {
    const guard = makeGuard();
    expect(() =>
      guard.canActivate(makeContext([VALID_SECRET, VALID_SECRET])),
    ).toThrow(UnauthorizedException);
  });

  it('rejects when the secret is wrong', () => {
    const guard = makeGuard();
    expect(() =>
      guard.canActivate(makeContext('wrong-secret-value-xxxx')),
    ).toThrow(UnauthorizedException);
  });

  it('rejects when lengths differ (constant-time path)', () => {
    const guard = makeGuard();
    expect(() => guard.canActivate(makeContext('short'))).toThrow(
      UnauthorizedException,
    );
  });

  it('rejects when the header is the correct length but wrong value', () => {
    const guard = makeGuard();
    // Same byte-length as VALID_SECRET, different chars. Both sides are hashed
    // to SHA-256 digests before timingSafeEqual, so value equality is the only check.
    const sameLength = 'X'.repeat(VALID_SECRET.length);
    expect(() => guard.canActivate(makeContext(sameLength))).toThrow(
      UnauthorizedException,
    );
  });
});
