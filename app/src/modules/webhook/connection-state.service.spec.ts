import type { Queue } from 'bullmq';

import type { OperatorHealthService } from '../../common/health/operator-health.service';
import { ConnectionStateService } from './connection-state.service';

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

function makeService(healthyState = true) {
  const mockHealth = {
    markDegraded: jest.fn(),
    clearDegraded: jest.fn(),
    getState: jest.fn().mockReturnValue({
      healthy: healthyState,
      conditions: healthyState ? [] : ['evolution_circuit_open'],
    }),
  } as unknown as OperatorHealthService;

  const mockQueue = {
    pause: jest.fn().mockResolvedValue(undefined),
    resume: jest.fn().mockResolvedValue(undefined),
  } as unknown as Queue;

  const svc = new ConnectionStateService(mockHealth, mockQueue);

  return { svc, mockHealth, mockQueue };
}

// ---------------------------------------------------------------------------
// Helper to access the private logger
// ---------------------------------------------------------------------------

const loggerOf = (svc: ConnectionStateService) =>
  (svc as unknown as { logger: { log: jest.Mock; warn: jest.Mock } }).logger;

// ---------------------------------------------------------------------------
// AC1 — non-open states pause the queue
// ---------------------------------------------------------------------------

describe('ConnectionStateService — state: connecting (AC1)', () => {
  it('calls markDegraded(wa_link_down) and queue.pause()', async () => {
    const { svc, mockHealth, mockQueue } = makeService();
    await svc.handleConnectionUpdate('connecting');
    expect(mockHealth.markDegraded).toHaveBeenCalledWith('wa_link_down');
    expect(mockQueue.pause).toHaveBeenCalledTimes(1);
    expect(mockQueue.resume).not.toHaveBeenCalled();
  });
});

describe('ConnectionStateService — state: close (AC1)', () => {
  it('calls markDegraded(wa_link_down) and queue.pause()', async () => {
    const { svc, mockHealth, mockQueue } = makeService();
    await svc.handleConnectionUpdate('close');
    expect(mockHealth.markDegraded).toHaveBeenCalledWith('wa_link_down');
    expect(mockQueue.pause).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// AC2 — open state clears and resumes when system healthy
// ---------------------------------------------------------------------------

describe('ConnectionStateService — state: open with healthy system (AC2)', () => {
  it('calls clearDegraded(wa_link_down) and queue.resume()', async () => {
    const { svc, mockHealth, mockQueue } = makeService(true);
    await svc.handleConnectionUpdate('open');
    expect(mockHealth.clearDegraded).toHaveBeenCalledWith('wa_link_down');
    expect(mockQueue.resume).toHaveBeenCalledTimes(1);
    expect(mockQueue.pause).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// AC4 — open while evolution_circuit_open still active: no resume
// ---------------------------------------------------------------------------

describe('ConnectionStateService — state: open while evolution_circuit_open active (AC4)', () => {
  it('calls clearDegraded but does NOT resume queue', async () => {
    const { svc, mockHealth, mockQueue } = makeService(false);
    await svc.handleConnectionUpdate('open');
    expect(mockHealth.clearDegraded).toHaveBeenCalledWith('wa_link_down');
    expect(mockQueue.resume).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// AC5 — missing state field: no state change, no queue operation
// ---------------------------------------------------------------------------

describe('ConnectionStateService — state: undefined (AC5)', () => {
  it('does not call markDegraded or queue.pause, logs state_missing warning', async () => {
    const { svc, mockHealth, mockQueue } = makeService();
    const warnSpy = jest.spyOn(loggerOf(svc), 'warn');
    await svc.handleConnectionUpdate(undefined);
    expect(mockHealth.markDegraded).not.toHaveBeenCalled();
    expect(mockHealth.clearDegraded).not.toHaveBeenCalled();
    expect(mockQueue.pause).not.toHaveBeenCalled();
    expect(mockQueue.resume).not.toHaveBeenCalled();
    const calls = warnSpy.mock.calls.map(
      ([arg]) => arg as Record<string, unknown>,
    );
    expect(calls.some((c) => c['event'] === 'wa.link.state_missing')).toBe(
      true,
    );
  });
});

// ---------------------------------------------------------------------------
// Idempotency — second non-open event still calls pause (queue pause is idempotent)
// ---------------------------------------------------------------------------

describe('ConnectionStateService — second connecting event (idempotency)', () => {
  it('calls markDegraded and queue.pause each time (BullMQ pause is idempotent)', async () => {
    const { svc, mockHealth, mockQueue } = makeService();
    await svc.handleConnectionUpdate('connecting');
    await svc.handleConnectionUpdate('connecting');
    expect(mockHealth.markDegraded).toHaveBeenCalledTimes(2);
    expect(mockQueue.pause).toHaveBeenCalledTimes(2);
  });
});

// ---------------------------------------------------------------------------
// Graceful degradation — queue.pause() throws
// ---------------------------------------------------------------------------

describe('ConnectionStateService — queue.pause() throws', () => {
  it('logs queue_pause_failed and does NOT propagate the error', async () => {
    const { svc, mockQueue } = makeService();
    mockQueue.pause = jest.fn().mockRejectedValue(new Error('Redis down'));
    const warnSpy = jest.spyOn(loggerOf(svc), 'warn');
    await expect(
      svc.handleConnectionUpdate('connecting'),
    ).resolves.toBeUndefined();
    const calls = warnSpy.mock.calls.map(
      ([arg]) => arg as Record<string, unknown>,
    );
    expect(calls.some((c) => c['event'] === 'wa.link.queue_pause_failed')).toBe(
      true,
    );
  });
});

// ---------------------------------------------------------------------------
// Graceful degradation — queue.resume() throws
// ---------------------------------------------------------------------------

describe('ConnectionStateService — queue.resume() throws', () => {
  it('logs queue_resume_failed and does NOT propagate the error', async () => {
    const { svc, mockQueue } = makeService(true);
    mockQueue.resume = jest.fn().mockRejectedValue(new Error('Redis down'));
    const warnSpy = jest.spyOn(loggerOf(svc), 'warn');
    await expect(svc.handleConnectionUpdate('open')).resolves.toBeUndefined();
    const calls = warnSpy.mock.calls.map(
      ([arg]) => arg as Record<string, unknown>,
    );
    expect(
      calls.some((c) => c['event'] === 'wa.link.queue_resume_failed'),
    ).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// NFR-6 — logs carry only event and state, never jid or message content
// ---------------------------------------------------------------------------

describe('ConnectionStateService — NFR-6 no PII in logs', () => {
  it('wa.link.down log carries event + state only', async () => {
    const { svc } = makeService();
    const warnSpy = jest.spyOn(loggerOf(svc), 'warn');
    await svc.handleConnectionUpdate('connecting');
    const linkDownCalls = warnSpy.mock.calls
      .map(([arg]) => arg as Record<string, unknown>)
      .filter((c) => c['event'] === 'wa.link.down');
    expect(linkDownCalls).toHaveLength(1);
    const keys = Object.keys(linkDownCalls[0]!);
    expect(keys).toEqual(expect.arrayContaining(['event', 'state']));
    expect(keys).not.toContain('jid');
    expect(keys).not.toContain('text');
  });

  it('wa.link.up log carries event only', async () => {
    const { svc } = makeService(true);
    const logSpy = jest.spyOn(loggerOf(svc), 'log');
    await svc.handleConnectionUpdate('open');
    const upCalls = logSpy.mock.calls
      .map(([arg]) => arg as Record<string, unknown>)
      .filter((c) => c['event'] === 'wa.link.up');
    expect(upCalls).toHaveLength(1);
    const keys = Object.keys(upCalls[0]!);
    expect(keys).not.toContain('jid');
    expect(keys).not.toContain('text');
  });
});
