import { Global, Inject, Module, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

import { AppConfig } from '../../config/configuration';
import { REDIS_CLIENT } from './redis.constants';

/**
 * Shared ioredis client, reused by both repos (e.g. IdempotencyRepository)
 * and BullMQ (modules/queue). maxRetriesPerRequest: null is required once a
 * BullMQ Worker shares this client (Epic 2) — set now to avoid a footgun.
 */
@Global()
@Module({
  providers: [
    {
      provide: REDIS_CLIENT,
      useFactory: (configService: ConfigService<AppConfig, true>) => {
        const client = new Redis(
          configService.get('redis.url', { infer: true }),
          { maxRetriesPerRequest: null },
        );
        // Prevent Node.js from crashing on unhandled EventEmitter 'error'
        // events. ioredis reconnects automatically; we surface errors to stderr
        // since the application logger may not be ready when this fires.
        client.on('error', (err: Error) => {
          console.error('[RedisModule] Redis client error:', err.message);
        });
        return client;
      },
      inject: [ConfigService],
    },
  ],
  exports: [REDIS_CLIENT],
})
export class RedisModule implements OnModuleDestroy {
  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  async onModuleDestroy(): Promise<void> {
    await this.redis.quit();
  }
}
