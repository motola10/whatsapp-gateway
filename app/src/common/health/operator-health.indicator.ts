import { Injectable } from '@nestjs/common';
import { HealthIndicatorService } from '@nestjs/terminus';

import { OperatorHealthService } from './operator-health.service';

@Injectable()
export class OperatorHealthIndicator {
  constructor(
    private readonly operatorHealthService: OperatorHealthService,
    private readonly healthIndicatorService: HealthIndicatorService,
  ) {}

  isHealthy(key: string) {
    const indicator = this.healthIndicatorService.check(key);
    const { healthy, conditions } = this.operatorHealthService.getState();
    if (!healthy) {
      return indicator.down({ operator_health: 'degraded', conditions });
    }
    return indicator.up();
  }
}
