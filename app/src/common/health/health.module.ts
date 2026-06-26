import { Module } from '@nestjs/common';
import { TerminusModule } from '@nestjs/terminus';

import { HealthController } from './health.controller';
import { OperatorHealthIndicator } from './operator-health.indicator';
import { OperatorHealthService } from './operator-health.service';
import { RedisHealthIndicator } from './redis.health-indicator';

@Module({
  imports: [TerminusModule],
  controllers: [HealthController],
  providers: [
    OperatorHealthService,
    RedisHealthIndicator,
    OperatorHealthIndicator,
  ],
  exports: [OperatorHealthService],
})
export class HealthModule {}
