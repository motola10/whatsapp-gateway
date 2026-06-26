import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { BullModule } from '@nestjs/bullmq';
import type Redis from 'ioredis';

import { HealthModule } from './common/health/health.module';
import { LoggingModule } from './common/logging/logging.module';
import { RedisModule } from './common/redis/redis.module';
import { REDIS_CLIENT } from './common/redis/redis.constants';
import { configuration } from './config/configuration';
import { validate } from './config/env.validation';
import { AgentModule } from './modules/agent/agent.module';
import { MessagingModule } from './modules/messaging/messaging.module';
import { SendModule } from './modules/send/send.module';
import { WebhookModule } from './modules/webhook/webhook.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      load: [configuration],
      validate,
    }),
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 100 }]),
    LoggingModule,
    RedisModule,
    // BullModule.forRootAsync lives here (canonical NestJS BullMQ pattern — DF-QM).
    // Must be imported before any module that calls BullModule.registerQueue.
    BullModule.forRootAsync({
      useFactory: (redisClient: Redis) => ({ connection: redisClient }),
      inject: [REDIS_CLIENT],
    }),
    HealthModule,
    WebhookModule,
    SendModule,
    AgentModule,
    MessagingModule,
  ],
  providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class AppModule {}
