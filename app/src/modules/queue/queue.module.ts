import {
  Inject,
  Logger,
  Module,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BullModule } from '@nestjs/bullmq';
import type Redis from 'ioredis';
import { Worker } from 'bullmq';

import { RedisModule } from '../../common/redis/redis.module';
import { REDIS_CLIENT } from '../../common/redis/redis.constants';
import { MessagingModule } from '../messaging/messaging.module';
import { AgentModule } from '../agent/agent.module';
import { IdempotencyModule } from '../idempotency/idempotency.module';
import type { AppConfig } from '../../config/configuration';
import {
  EXECUTION_QUEUE,
  INBOUND_WORKER,
  OUTBOUND_QUEUE,
  OUTBOUND_WORKER,
} from './queue.constants';
import { OutboundService } from './outbound.service';
import { OutboundProcessor } from './outbound.processor';
import { InboundProcessor } from './inbound.processor';
import { CatchUpService } from './catch-up.service';
import { SendMessageJob } from './send-message.job';
import type { ProcessInboundJob } from './process-inbound.job';

/**
 * Registers `execution` and `outbound` BullMQ queues.
 * BullModule.forRootAsync lives in AppModule (DF-QM migration — moved from here
 * when OutboundProcessor, the first processor, was added).
 *
 * Both Workers are created manually so that `concurrency` and `limiter`
 * can read config values from DI (decorator-time registration cannot access
 * runtime config from ConfigService).
 */
@Module({
  imports: [
    RedisModule,
    BullModule.registerQueue({ name: EXECUTION_QUEUE }),
    BullModule.registerQueue({ name: OUTBOUND_QUEUE }),
    MessagingModule,
    AgentModule,
    IdempotencyModule,
  ],
  providers: [
    OutboundService,
    OutboundProcessor,
    InboundProcessor,
    CatchUpService,
    {
      provide: OUTBOUND_WORKER,
      useFactory: (
        redis: Redis,
        config: ConfigService<AppConfig, true>,
        processor: OutboundProcessor,
      ): Worker<SendMessageJob> => {
        const cfg = config.get('outbound', { infer: true });
        return new Worker<SendMessageJob>(
          OUTBOUND_QUEUE,
          (job) => processor.process(job),
          {
            connection: redis,
            concurrency: 1,
            limiter: { max: cfg.rateMax, duration: cfg.rateDurationMs },
          },
        );
      },
      inject: [REDIS_CLIENT, ConfigService, OutboundProcessor],
    },
    {
      provide: INBOUND_WORKER,
      useFactory: (
        redis: Redis,
        processor: InboundProcessor,
      ): Worker<ProcessInboundJob> => {
        return new Worker<ProcessInboundJob>(
          EXECUTION_QUEUE,
          (job) => processor.process(job),
          { connection: redis, concurrency: 1 },
        );
      },
      inject: [REDIS_CLIENT, InboundProcessor],
    },
  ],
  exports: [BullModule, OutboundService],
})
export class QueueModule implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(QueueModule.name);

  constructor(
    @Inject(OUTBOUND_WORKER)
    private readonly outboundWorker: Worker<SendMessageJob>,
    @Inject(INBOUND_WORKER)
    private readonly inboundWorker: Worker<ProcessInboundJob>,
  ) {}

  onModuleInit(): void {
    this.outboundWorker.on('error', (err) =>
      this.logger.error(
        { event: 'outbound.worker.error', message: err.message },
        QueueModule.name,
      ),
    );
    this.inboundWorker.on('error', (err) =>
      this.logger.error(
        { event: 'inbound.worker.error', message: err.message },
        QueueModule.name,
      ),
    );
    this.inboundWorker.on('failed', (job, err) =>
      this.logger.warn(
        {
          event: 'inbound.job.failed',
          providerMsgId: job?.data?.message?.providerMsgId,
          projectId: job?.data?.projectId,
          message: err.message,
        },
        QueueModule.name,
      ),
    );
  }

  async onModuleDestroy(): Promise<void> {
    const results = await Promise.allSettled([
      this.outboundWorker.close(),
      this.inboundWorker.close(),
    ]);
    for (const result of results) {
      if (result.status === 'rejected') {
        this.logger.error(
          {
            event: 'worker.close.error',
            message:
              result.reason instanceof Error
                ? result.reason.message
                : String(result.reason),
          },
          QueueModule.name,
        );
      }
    }
  }
}
