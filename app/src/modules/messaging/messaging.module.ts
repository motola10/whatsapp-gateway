import { Module } from '@nestjs/common';

import { HealthModule } from '../../common/health/health.module';
import { EvolutionAdapter } from './evolution.adapter';
import { MESSAGING_PROVIDER } from './messaging.provider.port';

/**
 * Provides `MESSAGING_PROVIDER → EvolutionAdapter` (ACL D1 boundary).
 * ConfigModule is global — no import needed here.
 * HealthModule is imported so OperatorHealthService is injectable in EvolutionAdapter (Story 3.2).
 * Do NOT import QueueModule — QueueModule imports this module; circular dependency would result.
 */
@Module({
  imports: [HealthModule],
  providers: [{ provide: MESSAGING_PROVIDER, useClass: EvolutionAdapter }],
  exports: [MESSAGING_PROVIDER],
})
export class MessagingModule {}
