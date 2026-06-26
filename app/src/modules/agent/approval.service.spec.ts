import type { ConfigService } from '@nestjs/config';
import type Redis from 'ioredis';

import type { AppConfig } from '../../config/configuration';
import { ApprovalService } from './approval.service';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const jid = 'operator@s.whatsapp.net';
const instance = 'test-instance';
const toolName = 'Edit';
const input: Record<string, unknown> = { file_path: 'src/index.ts' };

function makeRecord(state: 'pending' | 'approved' | 'denied', id = 'uuid-1') {
  return JSON.stringify({ state, approvalId: id, jid, toolName });
}

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const mockRedis = { get: jest.fn(), set: jest.fn() };
const mockMessaging = { sendText: jest.fn() };
const mockConfig = { get: jest.fn() };
const mockLogger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };

function makeService(): ApprovalService {
  const svc = new ApprovalService(
    mockRedis as unknown as Redis,
    mockMessaging,
    mockConfig as unknown as ConfigService<AppConfig, true>,
  );
  Object.assign(svc, { logger: mockLogger });
  return svc;
}

beforeEach(() => {
  jest.resetAllMocks();
  mockConfig.get.mockReturnValue(300);
  mockRedis.set.mockResolvedValue('OK');
  mockMessaging.sendText.mockResolvedValue(undefined);
});

// ---------------------------------------------------------------------------
// requestApproval
// ---------------------------------------------------------------------------

describe('ApprovalService.requestApproval', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('writes approval:{uuid} with correct structure to Redis', async () => {
    mockRedis.get.mockResolvedValue(null); // key expires immediately → timeout

    const prom = makeService().requestApproval(jid, instance, toolName, input);
    await jest.runAllTimersAsync();
    await prom;

    expect(mockRedis.set).toHaveBeenCalledWith(
      expect.stringMatching(/^approval:[0-9a-f-]{36}$/),
      expect.stringContaining('"state":"pending"'),
      'EX',
      300,
    );
    const raw = mockRedis.set.mock.calls[0]?.[1] as string;
    const record = JSON.parse(raw) as {
      state: string;
      jid: string;
      toolName: string;
      approvalId: string;
    };
    expect(record.state).toBe('pending');
    expect(record.jid).toBe(jid);
    expect(record.toolName).toBe(toolName);
    expect(typeof record.approvalId).toBe('string');
  });

  it('calls messaging.sendText with jid and instance', async () => {
    mockRedis.get.mockResolvedValue(null);

    const prom = makeService().requestApproval(jid, instance, toolName, input);
    await jest.runAllTimersAsync();
    await prom;

    expect(mockMessaging.sendText).toHaveBeenCalledWith(
      jid,
      expect.any(String),
      instance,
    );
  });

  it('prompt includes toolName and file_path from input', async () => {
    mockRedis.get.mockResolvedValue(null);

    const prom = makeService().requestApproval(jid, instance, toolName, input);
    await jest.runAllTimersAsync();
    await prom;

    const promptArg = mockMessaging.sendText.mock.calls[0]?.[1] as string;
    expect(promptArg).toContain('Edit');
    expect(promptArg).toContain('src/index.ts');
    expect(promptArg).toContain('/approve');
    expect(promptArg).toContain('/deny');
  });

  it('returns "approved" when Redis GET yields state: approved', async () => {
    const pendingJson = makeRecord('pending');
    const approvedJson = makeRecord('approved');
    mockRedis.get
      .mockResolvedValueOnce(pendingJson)
      .mockResolvedValue(approvedJson);

    const prom = makeService().requestApproval(jid, instance, toolName, input);
    await jest.runAllTimersAsync();
    expect(await prom).toBe('approved');
  });

  it('returns "denied" when Redis GET yields state: denied', async () => {
    const deniedJson = makeRecord('denied');
    mockRedis.get.mockResolvedValue(deniedJson);

    const prom = makeService().requestApproval(jid, instance, toolName, input);
    await jest.runAllTimersAsync();
    expect(await prom).toBe('denied');
  });

  it('returns "timeout" when Redis GET returns null (key expired)', async () => {
    mockConfig.get.mockReturnValue(1); // 1s → 2 polls
    mockRedis.get.mockResolvedValue(null); // key expired

    const prom = makeService().requestApproval(jid, instance, toolName, input);
    await jest.runAllTimersAsync();
    expect(await prom).toBe('timeout');
  });

  it('returns "timeout" when poll count exhausted without state change', async () => {
    mockConfig.get.mockReturnValue(1); // small window
    mockRedis.get.mockResolvedValue(makeRecord('pending')); // always pending

    const prom = makeService().requestApproval(jid, instance, toolName, input);
    await jest.runAllTimersAsync();
    expect(await prom).toBe('timeout');
  });

  it('returns "timeout" and logs approval.record.corrupt when Redis value is not valid JSON (P3)', async () => {
    mockRedis.get.mockResolvedValue('{corrupt json'); // SyntaxError on parse

    const prom = makeService().requestApproval(jid, instance, toolName, input);
    await jest.runAllTimersAsync();

    expect(await prom).toBe('timeout');
    expect(mockLogger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'approval.record.corrupt' }),
      ApprovalService.name,
    );
  });

  it('NFR-6: no input contents in any log call', async () => {
    const sensitiveInput: Record<string, unknown> = {
      file_path: 'src/secret.ts',
      content: 'TOP SECRET',
    };
    mockRedis.get.mockResolvedValue(null);

    const prom = makeService().requestApproval(
      jid,
      instance,
      toolName,
      sensitiveInput,
    );
    await jest.runAllTimersAsync();
    await prom;

    const allCalls = [
      ...mockLogger.log.mock.calls,
      ...mockLogger.warn.mock.calls,
      ...mockLogger.error.mock.calls,
    ];
    for (const args of allCalls) {
      const serialized = JSON.stringify(args);
      expect(serialized).not.toContain('TOP SECRET');
    }
  });
});

// ---------------------------------------------------------------------------
// resolveApproval
// ---------------------------------------------------------------------------

describe('ApprovalService.resolveApproval', () => {
  it('returns true and writes updated state for valid pending approval matching jid', async () => {
    mockRedis.get.mockResolvedValue(makeRecord('pending', 'id-1'));

    const svc = makeService();
    const result = await svc.resolveApproval('id-1', 'approved', jid);

    expect(result).toBe(true);
    expect(mockRedis.set).toHaveBeenCalledWith(
      'approval:id-1',
      expect.stringContaining('"state":"approved"'),
      'EX',
      300,
    );
  });

  it('returns false and logs approval.record.corrupt when Redis value is not valid JSON (P2)', async () => {
    mockRedis.get.mockResolvedValue('{corrupt json'); // SyntaxError on parse

    const result = await makeService().resolveApproval(
      'bad-id',
      'approved',
      jid,
    );

    expect(result).toBe(false);
    expect(mockRedis.set).not.toHaveBeenCalled();
    expect(mockLogger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'approval.record.corrupt' }),
      ApprovalService.name,
    );
  });

  it('returns false when Redis key does not exist (not found)', async () => {
    mockRedis.get.mockResolvedValue(null);

    const result = await makeService().resolveApproval(
      'unknown-id',
      'approved',
      jid,
    );

    expect(result).toBe(false);
    expect(mockRedis.set).not.toHaveBeenCalled();
  });

  it('returns false for wrong resolverJid — AC7 security check; redis.set NOT called', async () => {
    mockRedis.get.mockResolvedValue(makeRecord('pending', 'id-2'));

    const result = await makeService().resolveApproval(
      'id-2',
      'approved',
      'other@s.whatsapp.net',
    );

    expect(result).toBe(false);
    expect(mockRedis.set).not.toHaveBeenCalled();
  });

  it('returns false when state is already approved (idempotent no-op)', async () => {
    mockRedis.get.mockResolvedValue(makeRecord('approved', 'id-3'));

    const result = await makeService().resolveApproval('id-3', 'approved', jid);

    expect(result).toBe(false);
    expect(mockRedis.set).not.toHaveBeenCalled();
  });

  it('NFR-6: no sensitive record fields in any log call during resolveApproval', async () => {
    mockRedis.get.mockResolvedValue(makeRecord('pending', 'id-4'));

    await makeService().resolveApproval('id-4', 'approved', jid);

    const allCalls = [
      ...mockLogger.log.mock.calls,
      ...mockLogger.warn.mock.calls,
      ...mockLogger.error.mock.calls,
    ];
    for (const args of allCalls) {
      const serialized = JSON.stringify(args);
      // jid and toolName from the record must not appear verbatim in log output
      expect(serialized).not.toContain(jid);
      expect(serialized).not.toContain(toolName);
    }
  });
});
