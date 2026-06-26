import { Injectable, Inject, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type Redis from 'ioredis';
import { Job, UnrecoverableError } from 'bullmq';

import type { AppConfig } from '../../config/configuration';
import { REDIS_CLIENT } from '../../common/redis/redis.constants';
import { MESSAGING_PROVIDER } from '../messaging/messaging.provider.port';
import type { MessagingProvider } from '../messaging/messaging.provider.port';
import { SendMessageJob } from './send-message.job';

/**
 * Processes `outbound` queue jobs sequentially (concurrency=1, set on the Worker
 * in QueueModule). Enforces the daily cap and loop-breaker safety limits (AC4).
 * Worker is registered manually in QueueModule so rate-limiter options can be
 * config-driven (decorators run before DI; @Processor cannot receive runtime values).
 *
 * NFR-6: never log jid, text, or any message content.
 */
@Injectable()
export class OutboundProcessor {
  private readonly logger = new Logger(OutboundProcessor.name);

  constructor(
    @Inject(MESSAGING_PROVIDER) private readonly messaging: MessagingProvider,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly configService: ConfigService<AppConfig, true>,
  ) {}

  async process(job: Job<SendMessageJob>): Promise<void> {
    const { jid, text, instance, projectId } = job.data;
    const cfg = this.configService.get('outbound', { infer: true });

    // 1. Loop-breaker check — bucket by current time / windowMs
    const bucket = Math.floor(Date.now() / cfg.loopBreakerWindowMs);
    const loopKey = `outbound:loop:${bucket}`;
    const loopTtl = Math.ceil(cfg.loopBreakerWindowMs / 1000) + 1;
    const loopCount = await this.incrWithTtl(loopKey, loopTtl);
    if (loopCount > cfg.loopBreakerMax) {
      this.logger.warn(
        { event: 'outbound.loop_breaker', instance },
        OutboundProcessor.name,
      );
      throw new UnrecoverableError('LOOP_BREAKER_TRIGGERED');
    }

    // 2. Daily cap check (UTC date)
    const today = new Date().toISOString().slice(0, 10);
    const dailyKey = `outbound:daily:${today}`;
    const dailyCount = await this.incrWithTtl(dailyKey, 90000); // 25 h
    if (dailyCount > cfg.dailyCap) {
      this.logger.warn(
        { event: 'outbound.daily_cap', instance },
        OutboundProcessor.name,
      );
      throw new UnrecoverableError('DAILY_CAP_EXCEEDED');
    }

    // 3. Send — compensate the daily AND loop-breaker counters on failure so
    // BullMQ job retries (attempts:3, Story 3.2 AC6) don't inflate them: a single
    // failing message must not count 3× toward either safety limit. DECR is
    // wrapped so a Redis blip here doesn't mask the original provider send error.
    try {
      await this.messaging.sendText(jid, text, instance);
    } catch (err) {
      try {
        await Promise.all([
          this.redis.decr(dailyKey),
          this.redis.decr(loopKey),
        ]);
      } catch {
        // NFR-6: log event + instance only — never jid, text, or content
        this.logger.error(
          { event: 'outbound.decr.failed', instance },
          OutboundProcessor.name,
        );
      }
      // NFR-6: log event + instance only — never jid, text, or content
      this.logger.error(
        { event: 'outbound.send.failed', instance },
        OutboundProcessor.name,
      );
      throw err;
    }

    // NFR-6: log event, instance, projectId — never jid or text
    this.logger.log(
      { event: 'outbound.sent', instance, projectId },
      OutboundProcessor.name,
    );
  }

  // Atomic INCR + conditional EXPIRE via Lua — prevents immortal keys when EXPIRE
  // would otherwise fail independently after a successful INCR.
  private async incrWithTtl(key: string, ttlSeconds: number): Promise<number> {
    const result = await this.redis.eval(
      'local v = redis.call("INCR", KEYS[1]); if v == 1 then redis.call("EXPIRE", KEYS[1], ARGV[1]) end; return v',
      1,
      key,
      String(ttlSeconds),
    );
    return result as number;
  }
}
