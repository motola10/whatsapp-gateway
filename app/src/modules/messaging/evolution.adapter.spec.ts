import { ModuleRef } from '@nestjs/core';
import type { ConfigService } from '@nestjs/config';

import type { AppConfig } from '../../config/configuration';
import type { OperatorHealthService } from '../../common/health/operator-health.service';
import { CircuitOpenError, EvolutionAdapter } from './evolution.adapter';

// ---------------------------------------------------------------------------
// Config used in all tests
// ---------------------------------------------------------------------------

const DEFAULT_CFG = {
  apiUrl: 'http://evolution.test',
  apiKey: 'test-key',
  timeoutMs: 5000,
  maxRetries: 2, // 1 initial + 2 retries = 3 fetch calls per (non-probe) sendText
  retryBaseMs: 100, // backoff sum = 100 + 200 = 300ms (< FLUSH_MS, << reset)
  cbThreshold: 3, // 3 failing sendText calls to trip circuit
  cbResetTimeoutMs: 30_000,
};

// Advance enough to flush retry-backoff sleeps but NOT the cbResetTimeoutMs probe
// timer, so a trip leaves the circuit OPEN (not auto-probed) unless a test
// explicitly advances by cbResetTimeoutMs.
const FLUSH_MS = 5_000;

// ---------------------------------------------------------------------------
// Factories
// ---------------------------------------------------------------------------

function makeMockQueue() {
  return {
    pause: jest.fn().mockResolvedValue(undefined),
    resume: jest.fn().mockResolvedValue(undefined),
    isPaused: jest.fn().mockResolvedValue(false),
  };
}

function makeAdapter(mockQueue = makeMockQueue()) {
  const configService = {
    get: jest.fn().mockImplementation((key: string) => {
      if (key === 'evolution') return DEFAULT_CFG;
      return undefined;
    }),
  } as unknown as ConfigService<AppConfig, true>;

  const operatorHealthService = {
    markDegraded: jest.fn(),
    clearDegraded: jest.fn(),
    getState: jest.fn().mockReturnValue({ healthy: true, conditions: [] }),
  } as unknown as OperatorHealthService;

  const moduleRef = {
    get: jest.fn().mockReturnValue(mockQueue),
  } as unknown as ModuleRef;

  const adapter = new EvolutionAdapter(
    configService,
    operatorHealthService,
    moduleRef,
  );

  return {
    adapter,
    configService,
    operatorHealthService,
    moduleRef,
    mockQueue,
  };
}

// ---------------------------------------------------------------------------
// Fetch mock helpers — reuse a single spy and reconfigure between behaviors
// ---------------------------------------------------------------------------

let fetchSpy: jest.SpyInstance;

const ok = () => {
  fetchSpy.mockReset();
  fetchSpy.mockResolvedValue(new Response(null, { status: 200 }));
  return fetchSpy;
};

// Each call gets a fresh Response so the body isn't consumed twice
const fail = (status = 503, body = '') => {
  fetchSpy.mockReset();
  fetchSpy.mockImplementation(() =>
    Promise.resolve(new Response(body, { status })),
  );
  return fetchSpy;
};

const failReject = (err: unknown = new TypeError('Network error')) => {
  fetchSpy.mockReset();
  fetchSpy.mockRejectedValue(err);
  return fetchSpy;
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// Run sendText to completion under fake timers, flushing backoff sleeps but not
// the recovery probe timer. Attaches the rejection handler BEFORE advancing
// timers to avoid an unhandled rejection.
async function run(p: Promise<void>, expectFail?: string): Promise<void> {
  if (expectFail !== undefined) {
    const assertion = expect(p).rejects.toThrow(expectFail);
    await jest.advanceTimersByTimeAsync(FLUSH_MS);
    await assertion;
  } else {
    await jest.advanceTimersByTimeAsync(FLUSH_MS);
    await p;
  }
}

// Trip the circuit: call sendText `cbThreshold` times, each exhausting retries.
// Leaves the circuit OPEN (probe timer armed but not fired).
async function tripCircuit(
  adapter: EvolutionAdapter,
  threshold = DEFAULT_CFG.cbThreshold,
): Promise<void> {
  fail(503);
  for (let i = 0; i < threshold; i++) {
    await run(adapter.sendText('jid', 'msg', 'inst'), 'HTTP 503');
  }
}

const loggerOf = (adapter: EvolutionAdapter) =>
  (adapter as unknown as { logger: { log: jest.Mock; warn: jest.Mock } })
    .logger;

// ---------------------------------------------------------------------------
// Test lifecycle
// ---------------------------------------------------------------------------

beforeEach(() => {
  jest.useFakeTimers();
  fetchSpy = jest.spyOn(global, 'fetch');
  // Prevent AbortSignal.timeout from registering real timers that interfere
  // with timer advancement — in unit tests we control only the retry-backoff
  // sleeps and the recovery probe timer, not the per-call HTTP timeout.
  jest
    .spyOn(AbortSignal, 'timeout')
    .mockImplementation(() => new AbortController().signal);
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// CLOSED — successful send
// ---------------------------------------------------------------------------

describe('EvolutionAdapter — CLOSED, success', () => {
  it('calls fetch with correct URL, method, headers, and body', async () => {
    const { adapter } = makeAdapter();
    ok();

    await run(adapter.sendText('123@s.whatsapp.net', 'hi', 'inst'));

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://evolution.test/message/sendText/inst');
    expect(init.method).toBe('POST');
    const headers = init.headers as Record<string, string>;
    expect(headers['apikey']).toBe('test-key');
    expect(headers['Content-Type']).toBe('application/json');
    expect(JSON.parse(init.body as string)).toEqual({
      number: '123@s.whatsapp.net',
      text: 'hi',
    });
  });

  it('does not call queue.pause or resume on success', async () => {
    const { adapter, mockQueue } = makeAdapter();
    ok();
    await run(adapter.sendText('jid', 'msg', 'inst'));
    expect(mockQueue.pause).not.toHaveBeenCalled();
    expect(mockQueue.resume).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// AC1 — retry with exponential backoff
// ---------------------------------------------------------------------------

describe('EvolutionAdapter — retry with backoff', () => {
  it('retries maxRetries times on failure then succeeds', async () => {
    const { adapter } = makeAdapter();
    // fail twice, then succeed
    fetchSpy.mockReset();
    fetchSpy
      .mockImplementationOnce(() =>
        Promise.resolve(new Response('', { status: 503 })),
      )
      .mockImplementationOnce(() =>
        Promise.resolve(new Response('', { status: 503 })),
      )
      .mockImplementation(() =>
        Promise.resolve(new Response(null, { status: 200 })),
      );

    await run(adapter.sendText('jid', 'msg', 'inst'));
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });

  it('throws the last error when all retries are exhausted', async () => {
    const { adapter } = makeAdapter();
    fail(503);
    await run(adapter.sendText('jid', 'msg', 'inst'), 'HTTP 503');
  });

  it('retries on network rejection (timeout/abort-style) and surfaces it', async () => {
    const { adapter } = makeAdapter();
    failReject(new TypeError('fetch failed'));
    await run(adapter.sendText('jid', 'msg', 'inst'), 'fetch failed');
    // 1 initial + maxRetries
    expect(fetchSpy).toHaveBeenCalledTimes(DEFAULT_CFG.maxRetries + 1);
  });
});

// ---------------------------------------------------------------------------
// AC2 — circuit trips to OPEN
// ---------------------------------------------------------------------------

describe('EvolutionAdapter — circuit trips to OPEN', () => {
  it('trips after cbThreshold failing calls and calls markDegraded + queue.pause', async () => {
    const { adapter, operatorHealthService, mockQueue } = makeAdapter();
    await tripCircuit(adapter);

    expect(operatorHealthService.markDegraded).toHaveBeenCalledTimes(1);
    expect(operatorHealthService.markDegraded).toHaveBeenCalledWith(
      'evolution_circuit_open',
    );
    expect(mockQueue.pause).toHaveBeenCalledTimes(1);
  });

  it('does not call markDegraded if threshold not yet reached', async () => {
    const { adapter, operatorHealthService } = makeAdapter();
    fail(503);
    // Only do threshold-1 calls
    for (let i = 0; i < DEFAULT_CFG.cbThreshold - 1; i++) {
      await run(adapter.sendText('jid', 'msg', 'inst'), 'HTTP 503');
    }
    expect(operatorHealthService.markDegraded).not.toHaveBeenCalled();
  });

  it('emits evolution.circuit.opened log exactly once on trip', async () => {
    const { adapter } = makeAdapter();
    const warnSpy = jest.spyOn(loggerOf(adapter), 'warn');
    await tripCircuit(adapter);

    const openedCalls = warnSpy.mock.calls.filter(
      ([arg]) =>
        (arg as Record<string, unknown>)['event'] ===
        'evolution.circuit.opened',
    );
    expect(openedCalls).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// AC3 — OPEN circuit fast-fails
// ---------------------------------------------------------------------------

describe('EvolutionAdapter — OPEN circuit fast-fail', () => {
  it('throws CircuitOpenError without calling fetch', async () => {
    const { adapter } = makeAdapter();
    await tripCircuit(adapter);

    ok();
    const callsBefore = fetchSpy.mock.calls.length;
    await expect(adapter.sendText('jid', 'msg', 'inst')).rejects.toBeInstanceOf(
      CircuitOpenError,
    );
    expect(fetchSpy.mock.calls.length).toBe(callsBefore);
  });
});

// ---------------------------------------------------------------------------
// AC3 — self-arming recovery probe (deadlock fix)
// ---------------------------------------------------------------------------

describe('EvolutionAdapter — self-arming recovery probe', () => {
  it('resumes the queue after cbResetTimeoutMs WITHOUT any sendText call', async () => {
    const { adapter, mockQueue } = makeAdapter();
    await tripCircuit(adapter);
    mockQueue.resume.mockClear();

    // No caller invokes sendText — the timer alone must drive recovery.
    await jest.advanceTimersByTimeAsync(DEFAULT_CFG.cbResetTimeoutMs);

    expect(mockQueue.resume).toHaveBeenCalledTimes(1);
  });

  it('after the timer fires, the next send is a HALF_OPEN probe that can close the circuit', async () => {
    const { adapter, operatorHealthService } = makeAdapter();
    await tripCircuit(adapter);

    await jest.advanceTimersByTimeAsync(DEFAULT_CFG.cbResetTimeoutMs);

    ok();
    await run(adapter.sendText('jid', 'msg', 'inst'));
    expect(operatorHealthService.clearDegraded).toHaveBeenCalledWith(
      'evolution_circuit_open',
    );
  });
});

// ---------------------------------------------------------------------------
// AC3/AC4 — HALF_OPEN probe outcomes
// ---------------------------------------------------------------------------

describe('EvolutionAdapter — HALF_OPEN probe', () => {
  async function tripAndOpenHalf(adapter: EvolutionAdapter) {
    await tripCircuit(adapter);
    // Probe timer fires → HALF_OPEN + resume.
    await jest.advanceTimersByTimeAsync(DEFAULT_CFG.cbResetTimeoutMs);
  }

  it('probe is a SINGLE fetch — no retry loop', async () => {
    const { adapter } = makeAdapter();
    await tripAndOpenHalf(adapter);

    const probeSpy = fail(503); // probe fails
    await run(adapter.sendText('jid', 'msg', 'inst'), 'HTTP 503');

    // A probe must not run the full retry loop (would be maxRetries+1 = 3).
    expect(probeSpy).toHaveBeenCalledTimes(1);
  });

  it('probe success → CLOSED, clearDegraded called, queue resumed', async () => {
    const { adapter, operatorHealthService, mockQueue } = makeAdapter();
    await tripAndOpenHalf(adapter);

    ok();
    await run(adapter.sendText('jid', 'msg', 'inst'));

    expect(operatorHealthService.clearDegraded).toHaveBeenCalledWith(
      'evolution_circuit_open',
    );
    expect(mockQueue.resume).toHaveBeenCalled();
  });

  it('probe failure → back to OPEN, queue.pause called again', async () => {
    const { adapter, mockQueue } = makeAdapter();
    await tripAndOpenHalf(adapter);

    const pauseCountBeforeProbe = mockQueue.pause.mock.calls.length;
    fail(503);
    await run(adapter.sendText('jid', 'msg', 'inst'), 'HTTP 503');

    expect(mockQueue.pause.mock.calls.length).toBeGreaterThan(
      pauseCountBeforeProbe,
    );
  });

  it('circuit closes while wa_link_down active: clearDegraded called but queue NOT resumed (AC4)', async () => {
    const { adapter, operatorHealthService, mockQueue } = makeAdapter();
    await tripAndOpenHalf(adapter);

    // Override getState to simulate wa_link_down still active after clearing evolution_circuit_open
    (operatorHealthService.getState as jest.Mock).mockReturnValue({
      healthy: false,
      conditions: ['wa_link_down'],
    });

    // Reset resume after the enterHalfOpen probe-resume so the assertion below
    // isolates onCircuitClose's getState().healthy guard (not the probe resume).
    mockQueue.resume.mockClear();

    ok();
    await run(adapter.sendText('jid', 'msg', 'inst'));

    expect(operatorHealthService.clearDegraded).toHaveBeenCalledWith(
      'evolution_circuit_open',
    );
    // onCircuitClose must NOT resume the queue because wa_link_down is still active.
    expect(mockQueue.resume).not.toHaveBeenCalled();
  });

  it('probe success resets cbFailures — next trip needs a full threshold again', async () => {
    const { adapter, operatorHealthService } = makeAdapter();
    await tripAndOpenHalf(adapter);

    // Close the circuit via probe success
    ok();
    await run(adapter.sendText('jid', 'msg', 'inst'));

    // Fail again below threshold — markDegraded should NOT be called a 2nd time
    fail(503);
    for (let i = 0; i < DEFAULT_CFG.cbThreshold - 1; i++) {
      await run(adapter.sendText('jid', 'msg', 'inst'), 'HTTP 503');
    }
    expect(operatorHealthService.markDegraded).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// Boot reconciliation (restart-stuck fix)
// ---------------------------------------------------------------------------

describe('EvolutionAdapter — onApplicationBootstrap reconcile', () => {
  it('resumes a queue that is paused at startup', async () => {
    const mockQueue = makeMockQueue();
    mockQueue.isPaused.mockResolvedValue(true);
    const { adapter } = makeAdapter(mockQueue);

    await adapter.onApplicationBootstrap();

    expect(mockQueue.resume).toHaveBeenCalledTimes(1);
  });

  it('leaves an unpaused queue alone at startup', async () => {
    const mockQueue = makeMockQueue();
    mockQueue.isPaused.mockResolvedValue(false);
    const { adapter } = makeAdapter(mockQueue);

    await adapter.onApplicationBootstrap();

    expect(mockQueue.resume).not.toHaveBeenCalled();
  });

  it('does not throw if queue resolution fails at startup', async () => {
    const { adapter, moduleRef } = makeAdapter();
    (moduleRef.get as jest.Mock).mockImplementation(() => {
      throw new Error('Queue not found');
    });

    await expect(adapter.onApplicationBootstrap()).resolves.toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// AC5 — error body in thrown error
// ---------------------------------------------------------------------------

describe('EvolutionAdapter — AC5 error body', () => {
  it('includes truncated response body in the error message', async () => {
    const { adapter } = makeAdapter();
    fail(404, 'instance not found');
    await run(adapter.sendText('jid', 'msg', 'inst'), 'instance not found');
  });

  it('truncates body to 200 chars', async () => {
    const { adapter } = makeAdapter();
    const longBody = 'x'.repeat(500);
    fail(500, longBody);

    let caught: Error | undefined;
    const p = adapter.sendText('jid', 'msg', 'inst').catch((e: Error) => {
      caught = e;
    });
    await jest.advanceTimersByTimeAsync(FLUSH_MS);
    await p;

    expect(caught).toBeDefined();
    const bodyPart = caught!.message.split('— ')[1] ?? '';
    expect(bodyPart.length).toBeLessThanOrEqual(200);
  });
});

// ---------------------------------------------------------------------------
// NFR-6 — no PII in any log call
// ---------------------------------------------------------------------------

describe('EvolutionAdapter — NFR-6 no message content in logs', () => {
  it('does not log jid or text on success', async () => {
    const { adapter } = makeAdapter();
    const logSpy = jest.spyOn(loggerOf(adapter), 'log');
    ok();
    await run(adapter.sendText('secret-jid', 'secret-text', 'inst'));

    const all = JSON.stringify(logSpy.mock.calls);
    expect(all).not.toContain('secret-jid');
    expect(all).not.toContain('secret-text');
  });

  it('does not log jid or text when circuit trips', async () => {
    const { adapter } = makeAdapter();
    const warnSpy = jest.spyOn(loggerOf(adapter), 'warn');
    fail(503);
    for (let i = 0; i < DEFAULT_CFG.cbThreshold; i++) {
      await run(
        adapter.sendText('secret-jid', 'secret-text', 'inst'),
        'HTTP 503',
      );
    }

    const all = JSON.stringify(warnSpy.mock.calls);
    expect(all).not.toContain('secret-jid');
    expect(all).not.toContain('secret-text');
  });
});

// ---------------------------------------------------------------------------
// Safe degradation — queue resolution failure
// ---------------------------------------------------------------------------

describe('EvolutionAdapter — queue resolution failure is safe', () => {
  it('does not propagate if moduleRef.get throws when circuit trips', async () => {
    const { adapter, moduleRef } = makeAdapter();
    (moduleRef.get as jest.Mock).mockImplementation(() => {
      throw new Error('Queue not found');
    });

    fail(503);
    for (let i = 0; i < DEFAULT_CFG.cbThreshold; i++) {
      // Should reject with the Evolution HTTP error, not the queue resolution error
      await run(adapter.sendText('jid', 'msg', 'inst'), 'HTTP 503');
    }
  });
});
