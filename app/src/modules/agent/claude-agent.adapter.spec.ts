import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type Redis from 'ioredis';

import type { AppConfig } from '../../config/configuration';
import { ClaudeAgentAdapter } from './claude-agent.adapter';
import type { ApprovalService } from './approval.service';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function* makeMessages(...messages: unknown[]) {
  for (const msg of messages) yield await Promise.resolve(msg);
}

function initMsg(sessionId: string) {
  return { type: 'system', subtype: 'init', session_id: sessionId };
}

function resultMsg(text: string) {
  return { result: text };
}

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const mockQuery = jest.fn();
const mockRedis = {
  get: jest.fn(),
  set: jest.fn(),
  expire: jest.fn(),
};
const mockConfig = { get: jest.fn() };
const mockLogger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
const mockApprovalService = { requestApproval: jest.fn() };

function makeAdapter(): ClaudeAgentAdapter {
  return new ClaudeAgentAdapter(
    mockQuery,
    mockRedis as unknown as Redis,
    mockConfig as unknown as ConfigService<AppConfig, true>,
    mockLogger as unknown as Logger,
    mockApprovalService as unknown as ApprovalService,
  );
}

beforeEach(() => {
  jest.resetAllMocks();
  mockConfig.get.mockImplementation((key: string) => {
    if (key === 'projectCwd') return '/project';
    if (key === 'sessionIdleTtlSeconds') return 3600;
    return undefined;
  });
  mockRedis.set.mockResolvedValue('OK');
  mockRedis.expire.mockResolvedValue(1);
});

// ---------------------------------------------------------------------------
// Test: new session creation (route:{jid} absent)
// ---------------------------------------------------------------------------

describe('ClaudeAgentAdapter.runTurn — new session creation', () => {
  it('calls query without options.resume when no route entry exists', async () => {
    mockRedis.get.mockResolvedValue(null);
    mockQuery.mockReturnValue(
      makeMessages(initMsg('sess-new'), resultMsg('hello')),
    );

    const result = await makeAdapter().runTurn(
      'user@s.whatsapp.net',
      'hi',
      'test-instance',
    );

    expect(mockQuery).toHaveBeenCalledTimes(1);
    const callOptions = mockQuery.mock.calls[0][0].options as Record<
      string,
      unknown
    >;
    expect(callOptions['resume']).toBeUndefined();
    expect(result).toBe('hello');
  });

  it('stores route:{jid} in Redis with correct shape, EX flag, and TTL', async () => {
    mockRedis.get.mockResolvedValue(null);
    mockQuery.mockReturnValue(
      makeMessages(initMsg('sess-new'), resultMsg('hello')),
    );

    await makeAdapter().runTurn('user@s.whatsapp.net', 'hi', 'test-instance');

    expect(mockRedis.set).toHaveBeenCalledTimes(1);
    const [key, value, flag, ttl] = mockRedis.set.mock.calls[0] as [
      string,
      string,
      string,
      number,
    ];
    expect(key).toBe('route:user@s.whatsapp.net');
    const parsed = JSON.parse(value) as {
      projectId: string;
      sessionId: string;
    };
    expect(parsed.sessionId).toBe('sess-new');
    expect(flag).toBe('EX');
    expect(ttl).toBe(3600);
  });

  it('sets cwd and permissionMode: default on new session query', async () => {
    mockRedis.get.mockResolvedValue(null);
    mockQuery.mockReturnValue(makeMessages(initMsg('s'), resultMsg('r')));

    await makeAdapter().runTurn('jid', 'msg', 'test-instance');

    const opts = mockQuery.mock.calls[0][0].options as Record<string, unknown>;
    expect(opts['cwd']).toBe('/project');
    expect(opts['permissionMode']).toBe('default');
    expect(opts['forkSession']).toBeUndefined();
  });

  it('omits model when AGENT_MODEL is not configured', async () => {
    mockRedis.get.mockResolvedValue(null);
    mockQuery.mockReturnValue(makeMessages(initMsg('s'), resultMsg('r')));

    await makeAdapter().runTurn('jid', 'msg', 'test-instance');

    const opts = mockQuery.mock.calls[0][0].options as Record<string, unknown>;
    expect(opts['model']).toBeUndefined();
  });

  it('passes the configured model on new session query', async () => {
    mockConfig.get.mockImplementation((key: string) => {
      if (key === 'projectCwd') return '/project';
      if (key === 'sessionIdleTtlSeconds') return 3600;
      if (key === 'agentModel') return 'sonnet';
      return undefined;
    });
    mockRedis.get.mockResolvedValue(null);
    mockQuery.mockReturnValue(makeMessages(initMsg('s'), resultMsg('r')));

    await makeAdapter().runTurn('jid', 'msg', 'test-instance');

    const opts = mockQuery.mock.calls[0][0].options as Record<string, unknown>;
    expect(opts['model']).toBe('sonnet');
  });

  it('passes the configured executable path on new session query', async () => {
    mockConfig.get.mockImplementation((key: string) => {
      if (key === 'projectCwd') return '/project';
      if (key === 'sessionIdleTtlSeconds') return 3600;
      if (key === 'agentExecutablePath') return '/usr/local/bin/claude';
      return undefined;
    });
    mockRedis.get.mockResolvedValue(null);
    mockQuery.mockReturnValue(makeMessages(initMsg('s'), resultMsg('r')));

    await makeAdapter().runTurn('jid', 'msg', 'test-instance');

    const opts = mockQuery.mock.calls[0][0].options as Record<string, unknown>;
    expect(opts['pathToClaudeCodeExecutable']).toBe('/usr/local/bin/claude');
  });
});

// ---------------------------------------------------------------------------
// Test: session resume (route:{jid} present)
// ---------------------------------------------------------------------------

describe('ClaudeAgentAdapter.runTurn — session resume', () => {
  it('calls query with options.resume = stored sessionId', async () => {
    mockRedis.get.mockResolvedValue(
      JSON.stringify({ projectId: 'default', sessionId: 'sess-1' }),
    );
    mockQuery.mockReturnValue(
      makeMessages(initMsg('sess-1'), resultMsg('resumed')),
    );

    const result = await makeAdapter().runTurn(
      'user@s.whatsapp.net',
      'hi',
      'test-instance',
    );

    const opts = mockQuery.mock.calls[0][0].options as Record<string, unknown>;
    expect(opts['resume']).toBe('sess-1');
    expect(result).toBe('resumed');
  });

  it('passes the configured model on session resume', async () => {
    mockConfig.get.mockImplementation((key: string) => {
      if (key === 'projectCwd') return '/project';
      if (key === 'sessionIdleTtlSeconds') return 3600;
      if (key === 'agentModel') return 'opus';
      return undefined;
    });
    mockRedis.get.mockResolvedValue(
      JSON.stringify({ projectId: 'default', sessionId: 'sess-1' }),
    );
    mockQuery.mockReturnValue(
      makeMessages(initMsg('sess-1'), resultMsg('resumed')),
    );

    await makeAdapter().runTurn('user@s.whatsapp.net', 'hi', 'test-instance');

    const opts = mockQuery.mock.calls[0][0].options as Record<string, unknown>;
    expect(opts['model']).toBe('opus');
  });

  it('calls redis.expire to reset TTL after successful resume', async () => {
    mockRedis.get.mockResolvedValue(
      JSON.stringify({ projectId: 'default', sessionId: 'sess-1' }),
    );
    mockQuery.mockReturnValue(
      makeMessages(initMsg('sess-1'), resultMsg('resumed')),
    );

    await makeAdapter().runTurn('user@s.whatsapp.net', 'hi', 'test-instance');

    expect(mockRedis.expire).toHaveBeenCalledWith(
      'route:user@s.whatsapp.net',
      3600,
    );
  });

  it('does NOT call redis.set on a successful resume', async () => {
    mockRedis.get.mockResolvedValue(
      JSON.stringify({ projectId: 'default', sessionId: 'sess-1' }),
    );
    mockQuery.mockReturnValue(
      makeMessages(initMsg('sess-1'), resultMsg('resumed')),
    );

    await makeAdapter().runTurn('user@s.whatsapp.net', 'hi', 'test-instance');

    expect(mockRedis.set).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Test: resume failure → recreate
// ---------------------------------------------------------------------------

describe('ClaudeAgentAdapter.runTurn — resume failure → recreate', () => {
  it('does not throw when SDK throws on resume', async () => {
    mockRedis.get.mockResolvedValue(
      JSON.stringify({ projectId: 'default', sessionId: 'old-id' }),
    );
    mockQuery.mockImplementationOnce(() => {
      throw new Error('Session not found');
    });
    mockQuery.mockReturnValueOnce(
      makeMessages(initMsg('sess-new2'), resultMsg('ok')),
    );

    await expect(
      makeAdapter().runTurn('user@s.whatsapp.net', 'hi', 'test-instance'),
    ).resolves.toBe('ok');
  });

  it('stores the new sessionId in Redis after recreate', async () => {
    mockRedis.get.mockResolvedValue(
      JSON.stringify({ projectId: 'default', sessionId: 'old-id' }),
    );
    mockQuery.mockImplementationOnce(() => {
      throw new Error('Session not found');
    });
    mockQuery.mockReturnValueOnce(
      makeMessages(initMsg('sess-new2'), resultMsg('ok')),
    );

    await makeAdapter().runTurn('user@s.whatsapp.net', 'hi', 'test-instance');

    expect(mockRedis.set).toHaveBeenCalledTimes(1);
    const value = mockRedis.set.mock.calls[0][1] as string;
    const parsed = JSON.parse(value) as { sessionId: string };
    expect(parsed.sessionId).toBe('sess-new2');
  });
});

// ---------------------------------------------------------------------------
// Test: canUseTool delegation to evaluateToolCall
// ---------------------------------------------------------------------------

describe('ClaudeAgentAdapter — canUseTool wired to evaluateToolCall', () => {
  async function getCanUseTool() {
    mockRedis.get.mockResolvedValue(null);
    mockQuery.mockReturnValue(makeMessages(initMsg('s'), resultMsg('r')));
    await makeAdapter().runTurn('jid', 'msg', 'test-instance');
    const opts = mockQuery.mock.calls[0][0].options as Record<string, unknown>;
    return opts['canUseTool'] as (
      toolName: string,
      input: Record<string, unknown>,
    ) => Promise<{ behavior: string }>;
  }

  it('allows an allowlisted tool with an in-bounds path', async () => {
    const canUseTool = await getCanUseTool();
    const decision = await canUseTool('Read', { file_path: 'src/index.ts' });
    expect(decision.behavior).toBe('allow');
  });

  it('denies a tool not in the allowlist (Bash)', async () => {
    const canUseTool = await getCanUseTool();
    const decision = await canUseTool('Bash', {});
    expect(decision.behavior).toBe('deny');
  });

  it('denies a path that escapes the project cwd', async () => {
    const canUseTool = await getCanUseTool();
    const decision = await canUseTool('Read', {
      file_path: '../../../etc/passwd',
    });
    expect(decision.behavior).toBe('deny');
  });
});

// ---------------------------------------------------------------------------
// Test: approval gate integration in makeCanUseTool (AC1–4, 10)
// ---------------------------------------------------------------------------

describe('ClaudeAgentAdapter — approval gate in canUseTool', () => {
  async function getCanUseTool() {
    mockRedis.get.mockResolvedValue(null);
    mockQuery.mockReturnValue(makeMessages(initMsg('s'), resultMsg('r')));
    await makeAdapter().runTurn('jid', 'msg', 'test-instance');
    const opts = mockQuery.mock.calls[0][0].options as Record<string, unknown>;
    return opts['canUseTool'] as (
      toolName: string,
      input: Record<string, unknown>,
    ) => Promise<{ behavior: string; message?: string }>;
  }

  it('calls requestApproval with (jid, instance, toolName, input) for Edit; approved → allow', async () => {
    mockApprovalService.requestApproval.mockResolvedValue('approved');

    const canUseTool = await getCanUseTool();
    const decision = await canUseTool('Edit', { file_path: 'src/app.ts' });

    expect(mockApprovalService.requestApproval).toHaveBeenCalledWith(
      'jid',
      'test-instance',
      'Edit',
      { file_path: 'src/app.ts' },
    );
    expect(decision.behavior).toBe('allow');
  });

  it('approved allow result carries updatedInput = original input (SDK requires it at runtime)', async () => {
    mockApprovalService.requestApproval.mockResolvedValue('approved');

    const canUseTool = await getCanUseTool();
    const input = { file_path: 'src/app.ts', old_string: 'a', new_string: 'b' };
    const decision = (await canUseTool('Edit', input)) as {
      behavior: string;
      updatedInput?: Record<string, unknown>;
    };

    expect(decision.behavior).toBe('allow');
    // Regression guard: omitting updatedInput makes the SDK reject the allow with
    // a ZodError and the tool call fails. Must pass the input through unchanged.
    expect(decision.updatedInput).toEqual(input);
  });

  it('returns deny when requestApproval resolves "denied"', async () => {
    mockApprovalService.requestApproval.mockResolvedValue('denied');

    const canUseTool = await getCanUseTool();
    const decision = await canUseTool('Edit', { file_path: 'src/app.ts' });

    expect(decision.behavior).toBe('deny');
  });

  it('returns deny when requestApproval resolves "timeout"', async () => {
    mockApprovalService.requestApproval.mockResolvedValue('timeout');

    const canUseTool = await getCanUseTool();
    const decision = await canUseTool('Edit', { file_path: 'src/app.ts' });

    expect(decision.behavior).toBe('deny');
    expect(decision.message).toContain('timed out');
  });

  it('does NOT call requestApproval for non-approval-required tools (Read, Grep, Glob)', async () => {
    const canUseTool = await getCanUseTool();

    await canUseTool('Read', { file_path: 'src/index.ts' });
    await canUseTool('Grep', { pattern: 'foo', path: 'src' });
    await canUseTool('Glob', { pattern: '**/*.ts' });

    expect(mockApprovalService.requestApproval).not.toHaveBeenCalled();
  });

  it('does NOT call requestApproval for non-allowlisted tools (Bash) — deny before approval check', async () => {
    const canUseTool = await getCanUseTool();
    const decision = await canUseTool('Bash', {});

    expect(mockApprovalService.requestApproval).not.toHaveBeenCalled();
    expect(decision.behavior).toBe('deny');
  });
});

// ---------------------------------------------------------------------------
// Test: idle-TTL on new session
// ---------------------------------------------------------------------------

describe('ClaudeAgentAdapter — idle-TTL', () => {
  it('passes EX and the configured SESSION_IDLE_TTL_SECONDS to redis.set', async () => {
    mockRedis.get.mockResolvedValue(null);
    mockQuery.mockReturnValue(
      makeMessages(initMsg('sess-ttl'), resultMsg('r')),
    );

    await makeAdapter().runTurn('jid', 'msg', 'test-instance');

    const args = mockRedis.set.mock.calls[0] as [
      string,
      string,
      string,
      number,
    ];
    expect(args[2]).toBe('EX');
    expect(args[3]).toBe(3600);
  });
});

// ---------------------------------------------------------------------------
// Test: empty-sessionId guard (F1)
// ---------------------------------------------------------------------------

describe('ClaudeAgentAdapter — empty-sessionId guard', () => {
  it('falls back to new session when resume yields no init message', async () => {
    mockRedis.get.mockResolvedValue(
      JSON.stringify({ projectId: 'default', sessionId: 'sess-existing' }),
    );
    // Resume attempt: result message but no system/init — iterateMessages throws
    mockQuery.mockReturnValueOnce(makeMessages(resultMsg('no-init')));
    // Recreation: proper init + result
    mockQuery.mockReturnValueOnce(
      makeMessages(initMsg('sess-new3'), resultMsg('recreated')),
    );

    await expect(
      makeAdapter().runTurn('user@s.whatsapp.net', 'hi', 'test-instance'),
    ).resolves.toBe('recreated');

    expect(mockRedis.set).toHaveBeenCalledTimes(1);
    const value = mockRedis.set.mock.calls[0][1] as string;
    const parsed = JSON.parse(value) as { sessionId: string };
    expect(parsed.sessionId).toBe('sess-new3');
  });

  it('throws when creating a new session and SDK yields no init message', async () => {
    mockRedis.get.mockResolvedValue(null);
    // No initMsg — only a result message
    mockQuery.mockReturnValue(makeMessages(resultMsg('no-init')));

    await expect(
      makeAdapter().runTurn('user@s.whatsapp.net', 'hi', 'test-instance'),
    ).rejects.toThrow('SDK did not emit session init message');
  });
});

// ---------------------------------------------------------------------------
// Test: readRoute resilience — malformed / invalid Redis data (F2)
// ---------------------------------------------------------------------------

describe('ClaudeAgentAdapter — readRoute resilience', () => {
  it('treats malformed JSON in Redis as no route entry and creates a new session', async () => {
    mockRedis.get.mockResolvedValue('{invalid json');
    mockQuery.mockReturnValue(
      makeMessages(initMsg('sess-fresh'), resultMsg('hello')),
    );

    const result = await makeAdapter().runTurn(
      'user@s.whatsapp.net',
      'hi',
      'test-instance',
    );

    expect(result).toBe('hello');
    // Must NOT attempt a resume
    const opts = mockQuery.mock.calls[0][0].options as Record<string, unknown>;
    expect(opts['resume']).toBeUndefined();
  });

  it('treats valid JSON with missing sessionId as no route entry', async () => {
    mockRedis.get.mockResolvedValue(
      JSON.stringify({ projectId: 'default' }), // sessionId absent
    );
    mockQuery.mockReturnValue(
      makeMessages(initMsg('sess-fresh2'), resultMsg('hi')),
    );

    const result = await makeAdapter().runTurn(
      'user@s.whatsapp.net',
      'hi',
      'test-instance',
    );

    expect(result).toBe('hi');
    const opts = mockQuery.mock.calls[0][0].options as Record<string, unknown>;
    expect(opts['resume']).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Test: SDK error result subtype — agent.turn.error (F4)
// ---------------------------------------------------------------------------

describe('ClaudeAgentAdapter — SDK error result subtype', () => {
  it('returns empty string and logs agent.turn.error when SDK emits error_max_turns', async () => {
    mockRedis.get.mockResolvedValue(null);
    // Simulate SDK error subtype: type='result' but no 'result' string key
    mockQuery.mockReturnValue(
      makeMessages(initMsg('sess-err'), {
        type: 'result',
        subtype: 'error_max_turns',
      }),
    );

    const result = await makeAdapter().runTurn('jid', 'msg', 'test-instance');

    expect(result).toBe('');
    expect(mockLogger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'agent.turn.error',
        subtype: 'error_max_turns',
      }),
      expect.any(String),
    );
  });
});
