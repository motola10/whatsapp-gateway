import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { AppConfig } from '../../config/configuration';
import { HealthCondition } from './health.types';

export interface HealthState {
  healthy: boolean;
  conditions: HealthCondition[];
}

@Injectable()
export class OperatorHealthService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OperatorHealthService.name);
  private readonly active = new Set<HealthCondition>();
  private readonly startedAt = Date.now();
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly configService: ConfigService<AppConfig, true>) {}

  onModuleInit(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    const intervalMs =
      this.configService.get('heartbeatIntervalSeconds', { infer: true }) *
      1000;
    this.heartbeatTimer = setInterval(() => {
      this.emitHeartbeat();
    }, intervalMs);
  }

  onModuleDestroy(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  markDegraded(condition: HealthCondition): void {
    if (this.active.has(condition)) return;
    this.active.add(condition);
    this.logger.log({ event: 'operator.health.degraded', condition });
  }

  clearDegraded(condition: HealthCondition): void {
    if (!this.active.has(condition)) return;
    this.active.delete(condition);
    this.logger.log({ event: 'operator.health.recovered', condition });
  }

  getState(): HealthState {
    const conditions = Array.from(this.active);
    return { healthy: conditions.length === 0, conditions };
  }

  private emitHeartbeat(): void {
    if (this.heartbeatTimer === null) return;
    const { healthy, conditions } = this.getState();
    const uptimeSeconds = Math.floor((Date.now() - this.startedAt) / 1000);
    this.logger.log({
      event: 'heartbeat',
      status: healthy ? 'ok' : 'degraded',
      uptimeSeconds,
      conditions,
    });
  }
}
