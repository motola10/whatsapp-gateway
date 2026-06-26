import { ConfigService } from '@nestjs/config';
import type Redis from 'ioredis';
import type { Job } from 'bullmq';
import { UnrecoverableError } from 'bullmq';

import type { AppConfig } from '../../config/configuration';
import type { MessagingProvider } from '../messaging/messaging.provider.port';
import { OutboundProcessor } from './outbound.processor';
import type { SendMessageJob } from './send-message.job';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

interface OutboundConfig {
  rateMax: number;
  rateDurationMs: number;
  dailyCap: number;
  loopBreakerMax: number;
  loopBreakerWindowMs: number;
}

const DEFAULT_CFG: OutboundConfig = {
  rateMax: 1,
  rateDurationMs: 1000,
  dailyCap: 200,
  loopBreakerMax: 10,
  loopBreakerWindowMs: 60000,
};

function makeJob(overrides: Partial<SendMessageJob> = {}): Job<SendMessageJob> {
  return {
    data: {
      jid: 'user@s.whatsapp.net',
      text: 'hello',
      instance: 'inst-1',
      projectId: 'proj-1',
      ...overrides,
    },
  } as unknown as Job<SendMessageJob>;
}

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const mockMessaging: jest.Mocked<MessagingProvider> = { sendText: jest.fn() };
const mockRedis = {
  // incrWithTtl uses redis.eval for atomicity (F1 fix)
  eval: jest.fn(),
  decr: jest.fn(),
};
const mockConfig = { get: jest.fn() };
const mockLogger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };

function makeProcessor(): OutboundProcessor {
  const proc = new OutboundProcessor(
    mockMessaging,
    mockRedis as unknown as Redis,
    mockConfig as unknown as ConfigService<AppConfig, true>,
  );
  Object.assign(proc, { logger: mockLogger });
  return proc;
}

beforeEach(() => {
  jest.resetAllMocks();
  mockConfig.get.mockReturnValue(DEFAULT_CFG);
  // Default: first write of each key (count=1, within all limits)
  mockRedis.eval.mockResolvedValue(1);
  mockRedis.decr.mockResolvedValue(0);
  mockMessaging.sendText.mockResolvedValue(undefined);
});

// ---------------------------------------------------------------------------
// Test: within-cap — normal path
// ---------------------------------------------------------------------------

describe('OutboundProcessor.process — within-cap normal path', () => {
  it('calls messaging.sendText with correct jid, text, instance', async () => {
    await makeProcessor().process(
      makeJob({ jid: 'u@s.whatsapp.net', text: 'hi', instance: 'inst-x' }),
    );

    expect(mockMessaging.sendText).toHaveBeenCalledWith(
      'u@s.whatsapp.net',
      'hi',
      'inst-x',
    );
  });

  it('calls redis.eval twice — once for loop key, once for daily key', async () => {
    await makeProcessor().process(makeJob());

    expect(mockRedis.eval).toHaveBeenCalledTimes(2);
    const keys = mockRedis.eval.mock.calls.map(
      ([, , k]: [unknown, unknown, string]) => k,
    );
    expect(keys.some((k) => k.startsWith('outbound:loop:'))).toBe(true);
    expect(keys.some((k) => k.startsWith('outbound:daily:'))).toBe(true);
  });

  it('passes the correct TTL (90000) to incrWithTtl for the daily key', async () => {
    await makeProcessor().process(makeJob());

    const calls = mockRedis.eval.mock.calls as [
      unknown,
      unknown,
      string,
      string,
    ][];
    const dailyCall = calls.find(([, , k]) => k.startsWith('outbound:daily:'));
    expect(dailyCall).toBeDefined();
    expect(dailyCall?.[3]).toBe('90000');
  });

  it('allows exactly dailyCap sends (count === cap passes through)', async () => {
    mockConfig.get.mockReturnValue({ ...DEFAULT_CFG, dailyCap: 3 });
    // loop→1, daily→3 (at cap, should NOT throw)
    mockRedis.eval.mockResolvedValueOnce(1).mockResolvedValueOnce(3);

    await expect(makeProcessor().process(makeJob())).resolves.toBeUndefined();
    expect(mockMessaging.sendText).toHaveBeenCalledTimes(1);
  });

  it('allows exactly loopBreakerMax sends (count === max passes through)', async () => {
    mockConfig.get.mockReturnValue({ ...DEFAULT_CFG, loopBreakerMax: 5 });
    // loop→5 (at max, should NOT throw)
    mockRedis.eval.mockResolvedValueOnce(5).mockResolvedValueOnce(1);

    await expect(makeProcessor().process(makeJob())).resolves.toBeUndefined();
    expect(mockMessaging.sendText).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// Test: daily cap exceeded
// ---------------------------------------------------------------------------

describe('OutboundProcessor.process — daily cap exceeded', () => {
  it('throws UnrecoverableError with DAILY_CAP_EXCEEDED when cap is exceeded', async () => {
    mockConfig.get.mockReturnValue({ ...DEFAULT_CFG, dailyCap: 3 });
    // loop→1 (ok), daily→4 (exceeds cap of 3)
    mockRedis.eval.mockResolvedValueOnce(1).mockResolvedValueOnce(4);

    const err = await makeProcessor()
      .process(makeJob())
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UnrecoverableError);
    expect((err as Error).message).toBe('DAILY_CAP_EXCEEDED');
  });

  it('does NOT call messaging.sendText when daily cap is exceeded', async () => {
    mockConfig.get.mockReturnValue({ ...DEFAULT_CFG, dailyCap: 3 });
    mockRedis.eval.mockResolvedValueOnce(1).mockResolvedValueOnce(4);

    try {
      await makeProcessor().process(makeJob());
    } catch {
      // expected
    }

    expect(mockMessaging.sendText).not.toHaveBeenCalled();
  });

  it('logs outbound.daily_cap warn when cap is exceeded', async () => {
    mockConfig.get.mockReturnValue({ ...DEFAULT_CFG, dailyCap: 3 });
    mockRedis.eval.mockResolvedValueOnce(1).mockResolvedValueOnce(4);

    try {
      await makeProcessor().process(makeJob({ instance: 'inst-cap' }));
    } catch {
      // expected
    }

    expect(mockLogger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'outbound.daily_cap',
        instance: 'inst-cap',
      }),
      expect.any(String),
    );
  });
});

// ---------------------------------------------------------------------------
// Test: loop-breaker tripped
// ---------------------------------------------------------------------------

describe('OutboundProcessor.process — loop-breaker tripped', () => {
  it('throws UnrecoverableError with LOOP_BREAKER_TRIGGERED when breaker trips', async () => {
    mockConfig.get.mockReturnValue({ ...DEFAULT_CFG, loopBreakerMax: 5 });
    // loop-breaker key → count=6 (exceeds max of 5)
    mockRedis.eval.mockResolvedValueOnce(6);

    const err = await makeProcessor()
      .process(makeJob())
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UnrecoverableError);
    expect((err as Error).message).toBe('LOOP_BREAKER_TRIGGERED');
  });

  it('does NOT call messaging.sendText when loop-breaker trips', async () => {
    mockConfig.get.mockReturnValue({ ...DEFAULT_CFG, loopBreakerMax: 5 });
    mockRedis.eval.mockResolvedValueOnce(6);

    try {
      await makeProcessor().process(makeJob());
    } catch {
      // expected
    }

    expect(mockMessaging.sendText).not.toHaveBeenCalled();
  });

  it('calls redis.eval exactly once when loop-breaker trips (daily key never incremented)', async () => {
    mockConfig.get.mockReturnValue({ ...DEFAULT_CFG, loopBreakerMax: 5 });
    mockRedis.eval.mockResolvedValueOnce(6);

    try {
      await makeProcessor().process(makeJob());
    } catch {
      // expected
    }

    expect(mockRedis.eval).toHaveBeenCalledTimes(1);
    const [[, , key]] = mockRedis.eval.mock.calls as [
      [unknown, unknown, string, string],
    ];
    expect(key).toMatch(/^outbound:loop:/);
  });

  it('logs outbound.loop_breaker warn when breaker trips', async () => {
    mockConfig.get.mockReturnValue({ ...DEFAULT_CFG, loopBreakerMax: 5 });
    mockRedis.eval.mockResolvedValueOnce(6);

    try {
      await makeProcessor().process(makeJob({ instance: 'inst-2' }));
    } catch {
      // expected
    }

    expect(mockLogger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'outbound.loop_breaker',
        instance: 'inst-2',
      }),
      expect.any(String),
    );
  });
});

// ---------------------------------------------------------------------------
// Test: Evolution send failure — compensating decr
// ---------------------------------------------------------------------------

describe('OutboundProcessor.process — Evolution send failure', () => {
  it('compensates BOTH daily and loop-breaker counters and rethrows when sendText fails', async () => {
    const sendError = new Error('network error');
    mockMessaging.sendText.mockRejectedValue(sendError);

    await expect(makeProcessor().process(makeJob())).rejects.toThrow(
      'network error',
    );

    // Both counters decremented so BullMQ job retries (attempts:3) don't inflate them.
    expect(mockRedis.decr).toHaveBeenCalledTimes(2);
    const decrKeys = mockRedis.decr.mock.calls.map(([k]) => k as string);
    expect(decrKeys.some((k) => k.startsWith('outbound:daily:'))).toBe(true);
    expect(decrKeys.some((k) => k.startsWith('outbound:loop:'))).toBe(true);
  });

  it('decrements the same keys that were incremented for the daily and loop counters', async () => {
    mockMessaging.sendText.mockRejectedValue(new Error('fail'));

    await expect(makeProcessor().process(makeJob())).rejects.toThrow('fail');

    const evalCalls = mockRedis.eval.mock.calls as [
      unknown,
      unknown,
      string,
      string,
    ][];
    const dailyEvalKey = evalCalls.find(([, , k]) =>
      k.startsWith('outbound:daily:'),
    )?.[2];
    const loopEvalKey = evalCalls.find(([, , k]) =>
      k.startsWith('outbound:loop:'),
    )?.[2];
    const decrKeys = mockRedis.decr.mock.calls.map(([k]) => k as string);

    expect(dailyEvalKey).toBeDefined();
    expect(loopEvalKey).toBeDefined();
    expect(decrKeys).toContain(dailyEvalKey);
    expect(decrKeys).toContain(loopEvalKey);
  });
});

// ---------------------------------------------------------------------------
// Test: NFR-6 — no log call contains text or jid content
// ---------------------------------------------------------------------------

describe('OutboundProcessor — NFR-6 no message content in logs', () => {
  it('does not log text or jid in any log call on success', async () => {
    await makeProcessor().process(
      makeJob({ jid: 'secret-jid', text: 'secret-text' }),
    );

    const allCalls = [
      ...mockLogger.log.mock.calls,
      ...mockLogger.warn.mock.calls,
      ...mockLogger.error.mock.calls,
    ];

    for (const args of allCalls) {
      const serialized = JSON.stringify(args);
      expect(serialized).not.toContain('secret-jid');
      expect(serialized).not.toContain('secret-text');
    }
  });

  it('does not log text or jid in any log call on send failure', async () => {
    mockMessaging.sendText.mockRejectedValue(new Error('fail'));

    try {
      await makeProcessor().process(
        makeJob({ jid: 'secret-jid', text: 'secret-text' }),
      );
    } catch {
      // expected
    }

    const allCalls = [
      ...mockLogger.log.mock.calls,
      ...mockLogger.warn.mock.calls,
      ...mockLogger.error.mock.calls,
    ];

    for (const args of allCalls) {
      const serialized = JSON.stringify(args);
      expect(serialized).not.toContain('secret-jid');
      expect(serialized).not.toContain('secret-text');
    }
  });
});
