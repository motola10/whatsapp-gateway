import { Inject, Injectable } from '@nestjs/common';
import type Redis from 'ioredis';

import { REDIS_CLIENT } from '../../common/redis/redis.constants';
import { IdempotencyState } from './idempotency.types';

const SEEN: IdempotencyState = 'seen';

/**
 * Redis-backed idempotency store. Key: idemp:{providerMsgId} (D10).
 */
@Injectable()
export class IdempotencyRepository {
  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  /**
   * Atomically claims the `seen` state for providerMsgId via SET ... EX ... NX.
   * Returns true if this is the first time providerMsgId has been seen,
   * false if a record already exists (redelivery/duplicate).
   */
  async markSeenIfNew(
    providerMsgId: string,
    ttlSeconds: number,
  ): Promise<boolean> {
    // F10: ioredis RESP bulk-string encoding is safe for all characters (spaces,
    // colons, etc.) — the key is transmitted as a length-prefixed binary string,
    // not parsed by whitespace. Provider key.id values are hex-style in practice.
    const key = `idemp:${providerMsgId}`;
    const result = await this.redis.set(key, SEEN, 'EX', ttlSeconds, 'NX');
    return result === 'OK';
  }

  /**
   * Compensating delete — removes the `seen` claim so that the next WhatsApp provider
   * redelivery can re-claim the key cleanly (F9 race fix: called only when
   * queue.add() throws after markSeenIfNew() succeeded).
   */
  async deleteSeen(providerMsgId: string): Promise<void> {
    await this.redis.del(`idemp:${providerMsgId}`);
  }

  /** Transitions to `processing` state — unconditional overwrite (no NX), allows stall re-delivery (D10/AC4). */
  async markProcessing(
    providerMsgId: string,
    ttlSeconds: number,
  ): Promise<void> {
    await this.redis.set(
      `idemp:${providerMsgId}`,
      'processing',
      'EX',
      ttlSeconds,
    );
  }

  /** Transitions to `done` state — unconditional overwrite (no NX). */
  async markDone(providerMsgId: string, ttlSeconds: number): Promise<void> {
    await this.redis.set(`idemp:${providerMsgId}`, 'done', 'EX', ttlSeconds);
  }
}
