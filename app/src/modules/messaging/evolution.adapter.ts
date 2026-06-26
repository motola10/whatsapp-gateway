import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ModuleRef } from '@nestjs/core';
import { getQueueToken } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';

import type { AppConfig } from '../../config/configuration';
import { OperatorHealthService } from '../../common/health/operator-health.service';
import { MessagingProvider } from './messaging.provider.port';
import { OUTBOUND_QUEUE } from '../queue/queue.constants';

/**
 * ACL boundary (D1): the only file allowed to know Evolution's REST shape.
 * No service or controller may import this class directly — use MESSAGING_PROVIDER.
 * NFR-6: never log jid, text, or any message content.
 */

export class CircuitOpenError extends Error {
  constructor() {
    super('Evolution circuit-breaker is OPEN');
    this.name = 'CircuitOpenError';
  }
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

@Injectable()
export class EvolutionAdapter
  implements MessagingProvider, OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(EvolutionAdapter.name);

  private cbState: 'closed' | 'open' | 'half_open' = 'closed';
  private cbFailures = 0;
  private cbOpenedAt: number | null = null;
  // Self-arming recovery timer (see armProbe). Held so it can be cleared on
  // close/destroy and re-armed on a failed probe.
  private probeTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly configService: ConfigService<AppConfig, true>,
    private readonly operatorHealthService: OperatorHealthService,
    private readonly moduleRef: ModuleRef,
  ) {}

  /**
   * Boot reconciliation. `queue.pause()` is durable in Redis but circuit state is
   * in-memory: after a restart while the circuit was OPEN, this adapter boots
   * CLOSED while the outbound queue stays paused, with nothing to resume it. On
   * bootstrap (after all modules — including QueueModule — are initialized), resume
   * a queue that is paused. If Evolution is still down the breaker re-trips
   * naturally on the next send. (Resolves the restart-stuck review finding.)
   */
  async onApplicationBootstrap(): Promise<void> {
    try {
      const queue = this.getQueue();
      if (await queue.isPaused()) {
        await queue.resume();
        this.logger.warn({ event: 'evolution.circuit.boot_reconcile_resumed' });
      }
    } catch (err) {
      this.logger.warn({
        event: 'evolution.circuit.boot_reconcile_failed',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  onModuleDestroy(): void {
    this.clearProbe();
  }

  async sendText(jid: string, text: string, instance: string): Promise<void> {
    const cfg = this.configService.get('evolution', { infer: true });

    // Circuit-breaker: OPEN — fast-fail unless the reset window has elapsed.
    // The self-arming timer normally drives OPEN→HALF_OPEN; this inline check is
    // a fallback for direct callers (e.g. ApprovalService bypasses the queue).
    if (this.cbState === 'open') {
      const elapsed = Date.now() - (this.cbOpenedAt ?? 0);
      if (elapsed >= cfg.cbResetTimeoutMs) {
        this.cbState = 'half_open';
        this.logger.log({ event: 'evolution.circuit.half_open' });
      } else {
        throw new CircuitOpenError();
      }
    }

    const wasHalfOpen = this.cbState === 'half_open';
    const url = `${cfg.apiUrl}/message/sendText/${instance}`;
    // A HALF_OPEN probe is a SINGLE attempt — no retry loop. Retrying a probe
    // would burn calls and backoff against a still-down Evolution and slow the
    // OPEN re-trip. (Resolves the full-retry-loop-probe review finding.)
    const retries = wasHalfOpen ? 0 : cfg.maxRetries;

    let lastError: unknown;
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (attempt > 0) {
        await sleep(cfg.retryBaseMs * 2 ** (attempt - 1));
      }
      try {
        const response = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', apikey: cfg.apiKey },
          body: JSON.stringify({ number: jid, text }),
          signal: AbortSignal.timeout(cfg.timeoutMs),
        });

        if (!response.ok) {
          const rawBody = await response.text().catch(() => '');
          const truncated = rawBody.slice(0, 200);
          throw new Error(
            `Evolution sendText failed: HTTP ${response.status} — ${truncated}`,
          );
        }

        // Success path
        if (wasHalfOpen) {
          await this.onCircuitClose();
        } else {
          this.cbFailures = 0;
        }
        // NFR-6: log event + instance only — never jid, text, or message content
        this.logger.log({ event: 'messaging.sent', instance });
        return;
      } catch (err) {
        lastError = err;
        // Don't retry CircuitOpenError (shouldn't happen mid-loop, but guard it)
        if (err instanceof CircuitOpenError) throw err;
      }
    }

    // All retries exhausted
    await this.onEvolutionFailure(wasHalfOpen);
    throw lastError;
  }

  private async onEvolutionFailure(wasHalfOpen: boolean): Promise<void> {
    this.cbFailures++;
    const cfg = this.configService.get('evolution', { infer: true });

    if (wasHalfOpen) {
      this.openCircuit();
      this.logger.warn({ event: 'evolution.circuit.probe_failed' });
      await this.pauseQueue();
      this.armProbe(cfg.cbResetTimeoutMs);
      return;
    }

    if (this.cbState === 'closed' && this.cbFailures >= cfg.cbThreshold) {
      this.openCircuit();
      this.logger.warn({
        event: 'evolution.circuit.opened',
        failures: this.cbFailures,
      });
      this.operatorHealthService.markDegraded('evolution_circuit_open');
      await this.pauseQueue();
      this.armProbe(cfg.cbResetTimeoutMs);
    }
  }

  private openCircuit(): void {
    this.cbState = 'open';
    this.cbOpenedAt = Date.now();
  }

  /**
   * Schedule the recovery probe. After the reset window the timer transitions the
   * circuit to HALF_OPEN and resumes the queue so the next real job acts as the
   * probe. Without this, tripping the circuit pauses the only reliable caller of
   * `sendText` (the outbound worker), so OPEN→HALF_OPEN — which lives inside
   * `sendText` — could never fire and the queue would stay paused forever.
   * (Resolves the recovery-deadlock review finding.)
   */
  private armProbe(resetTimeoutMs: number): void {
    this.clearProbe();
    this.probeTimer = setTimeout(() => {
      this.probeTimer = null;
      void this.enterHalfOpen();
    }, resetTimeoutMs);
    // Don't let the probe timer keep the process alive.
    if (typeof this.probeTimer.unref === 'function') this.probeTimer.unref();
  }

  private clearProbe(): void {
    if (this.probeTimer) {
      clearTimeout(this.probeTimer);
      this.probeTimer = null;
    }
  }

  private async enterHalfOpen(): Promise<void> {
    if (this.cbState !== 'open') return;
    this.cbState = 'half_open';
    this.logger.log({ event: 'evolution.circuit.half_open' });
    // Resume so the worker picks up the next job as the probe. With outbound
    // concurrency=1, exactly one job probes; on failure onEvolutionFailure
    // re-pauses before the next job can start.
    await this.resumeQueue();
  }

  private async onCircuitClose(): Promise<void> {
    this.clearProbe();
    this.cbState = 'closed';
    this.cbFailures = 0;
    this.cbOpenedAt = null;
    this.logger.log({ event: 'evolution.circuit.closed' });
    this.operatorHealthService.clearDegraded('evolution_circuit_open');
    if (this.operatorHealthService.getState().healthy) {
      await this.resumeQueue();
    }
  }

  private getQueue(): Queue {
    return this.moduleRef.get<Queue>(getQueueToken(OUTBOUND_QUEUE), {
      strict: false,
    });
  }

  private async pauseQueue(): Promise<void> {
    try {
      await this.getQueue().pause();
    } catch (err) {
      this.logger.warn({
        event: 'evolution.circuit.queue_pause_failed',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private async resumeQueue(): Promise<void> {
    try {
      await this.getQueue().resume();
    } catch (err) {
      this.logger.warn({
        event: 'evolution.circuit.queue_resume_failed',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}
