import { Controller, Get } from '@nestjs/common';
import { HealthCheck, HealthCheckService } from '@nestjs/terminus';

import { OperatorHealthIndicator } from './operator-health.indicator';
import { RedisHealthIndicator } from './redis.health-indicator';

@Controller('health')
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly redisIndicator: RedisHealthIndicator,
    private readonly operatorIndicator: OperatorHealthIndicator,
  ) {}

  /** Liveness alias — preserved for existing probes pointing at /v1/health. */
  @Get()
  live(): { status: 'ok' } {
    return { status: 'ok' };
  }

  /** Liveness — process is alive; independent of downstream degraded state. */
  @Get('live')
  liveExplicit(): { status: 'ok' } {
    return { status: 'ok' };
  }

  /** Readiness — Redis reachable AND no active degraded conditions (D9, AC2). */
  @Get('ready')
  @HealthCheck()
  ready() {
    return this.health.check([
      () => this.redisIndicator.isHealthy('redis'),
      () => this.operatorIndicator.isHealthy('operator_health'),
    ]);
  }
}
