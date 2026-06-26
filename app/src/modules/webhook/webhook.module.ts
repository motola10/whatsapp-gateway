import { Logger, Module } from '@nestjs/common';

import { AuthorizationModule } from '../authorization/authorization.module';
import { IdempotencyModule } from '../idempotency/idempotency.module';
import { QueueModule } from '../queue/queue.module';
import { AgentModule } from '../agent/agent.module';
import { HealthModule } from '../../common/health/health.module';
import { WebhookSecretGuard } from '../../common/guards/webhook-secret.guard';
import { WebhookController } from './webhook.controller';
import { WebhookService } from './webhook.service';
import { ConnectionStateService } from './connection-state.service';

@Module({
  imports: [
    AuthorizationModule,
    IdempotencyModule,
    QueueModule,
    AgentModule,
    HealthModule,
  ],
  controllers: [WebhookController],
  providers: [
    WebhookSecretGuard,
    WebhookService,
    ConnectionStateService,
    { provide: Logger, useValue: new Logger(WebhookService.name) },
  ],
})
export class WebhookModule {}
