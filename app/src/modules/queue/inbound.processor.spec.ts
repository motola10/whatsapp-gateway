import type { Job } from 'bullmq';
import type { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../../config/configuration';

const mockReadFile = jest
  .fn<Promise<string>, unknown[]>()
  .mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
const mockWriteFile = jest
  .fn<Promise<void>, unknown[]>()
  .mockResolvedValue(undefined);

jest.mock('fs/promises', () => ({
  readFile: (...args: unknown[]): Promise<string> => mockReadFile(...args),
  writeFile: (...args: unknown[]): Promise<void> => mockWriteFile(...args),
}));

import type { AgentSession } from '../agent/agent-session.port';
import type { OutboundService } from './outbound.service';
import type { IdempotencyService } from '../idempotency/idempotency.service';
import { InboundProcessor } from './inbound.processor';
import type { ProcessInboundJob } from './process-inbound.job';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeJob(
  overrides: Partial<ProcessInboundJob> = {},
): Job<ProcessInboundJob> {
  return {
    data: {
      message: {
        instance: 'inst-1',
        senderJid: 'user@s.whatsapp.net',
        chatType: 'dm',
        providerMsgId: 'MSG-001',
        fromMe: false,
        text: 'hello agent',
        timestamp: 1718000000,
      },
      projectId: 'default',
      ...overrides,
    },
  } as unknown as Job<ProcessInboundJob>;
}

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const mockAgentSession: jest.Mocked<Pick<AgentSession, 'runTurn'>> = {
  runTurn: jest.fn(),
};
const mockOutboundService: jest.Mocked<Pick<OutboundService, 'enqueueReply'>> =
  {
    enqueueReply: jest.fn(),
  };
const mockIdempotencyService: jest.Mocked<
  Pick<IdempotencyService, 'markProcessing' | 'markDone'>
> = {
  markProcessing: jest.fn(),
  markDone: jest.fn(),
};
const mockLogger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };

// Plain function — not a jest.fn() so jest.resetAllMocks() doesn't wipe it
const mockConfigService = {
  get: (key: string) => {
    if (key === 'projectCwd') return '/tmp/test-project';
    if (key === 'whatsapp') return { apiUrl: 'http://evo', apiKey: 'k' };
    return undefined;
  },
} as unknown as ConfigService<AppConfig, true>;

function makeProcessor(): InboundProcessor {
  const proc = new InboundProcessor(
    mockAgentSession,
    mockOutboundService as unknown as OutboundService,
    mockIdempotencyService as unknown as IdempotencyService,
    mockConfigService,
  );
  Object.assign(proc, { logger: mockLogger });
  return proc;
}

beforeEach(() => {
  jest.resetAllMocks();
  mockIdempotencyService.markProcessing.mockResolvedValue(undefined);
  mockIdempotencyService.markDone.mockResolvedValue(undefined);
  mockOutboundService.enqueueReply.mockResolvedValue(undefined);
  mockReadFile.mockRejectedValue(
    Object.assign(new Error('ENOENT'), { code: 'ENOENT' }),
  );
  mockWriteFile.mockResolvedValue(undefined);
});

// ---------------------------------------------------------------------------
// Test: successful turn — happy path
// ---------------------------------------------------------------------------

describe('InboundProcessor.process — successful turn', () => {
  it('calls markProcessing, runTurn, enqueueReply, markDone in order', async () => {
    const callOrder: string[] = [];
    mockIdempotencyService.markProcessing.mockImplementation(() => {
      callOrder.push('markProcessing');
      return Promise.resolve();
    });
    mockAgentSession.runTurn.mockImplementation(() => {
      callOrder.push('runTurn');
      return Promise.resolve('agent reply');
    });
    mockOutboundService.enqueueReply.mockImplementation(() => {
      callOrder.push('enqueueReply');
      return Promise.resolve();
    });
    mockIdempotencyService.markDone.mockImplementation(() => {
      callOrder.push('markDone');
      return Promise.resolve();
    });

    await makeProcessor().process(makeJob());

    expect(callOrder).toEqual([
      'markProcessing',
      'runTurn',
      'enqueueReply',
      'markDone',
    ]);
  });

  it('calls runTurn with (jid, text, instance)', async () => {
    mockAgentSession.runTurn.mockResolvedValue('reply');

    await makeProcessor().process(
      makeJob({
        message: {
          instance: 'i',
          senderJid: 'u@s.whatsapp.net',
          chatType: 'dm',
          providerMsgId: 'P1',
          fromMe: false,
          text: 'my message',
          timestamp: 0,
        },
      }),
    );

    expect(mockAgentSession.runTurn).toHaveBeenCalledWith(
      'u@s.whatsapp.net',
      'my message',
      'i',
    );
  });

  it('calls enqueueReply with (jid, reply, instance, projectId)', async () => {
    mockAgentSession.runTurn.mockResolvedValue('agent reply');

    await makeProcessor().process(makeJob());

    expect(mockOutboundService.enqueueReply).toHaveBeenCalledWith(
      'user@s.whatsapp.net',
      'agent reply',
      'inst-1',
      'default',
    );
  });
});

// ---------------------------------------------------------------------------
// Test: empty reply guard (AC3)
// ---------------------------------------------------------------------------

describe('InboundProcessor.process — empty reply', () => {
  it('does NOT call enqueueReply when runTurn returns empty string', async () => {
    mockAgentSession.runTurn.mockResolvedValue('');

    await makeProcessor().process(makeJob());

    expect(mockOutboundService.enqueueReply).not.toHaveBeenCalled();
  });

  it('does NOT call enqueueReply when runTurn returns whitespace-only string', async () => {
    mockAgentSession.runTurn.mockResolvedValue('   ');

    await makeProcessor().process(makeJob());

    expect(mockOutboundService.enqueueReply).not.toHaveBeenCalled();
  });

  it('still calls markDone when runTurn returns empty string', async () => {
    mockAgentSession.runTurn.mockResolvedValue('');

    await makeProcessor().process(makeJob());

    expect(mockIdempotencyService.markDone).toHaveBeenCalledTimes(1);
  });

  it('emits warn log with event: turn.empty_reply', async () => {
    mockAgentSession.runTurn.mockResolvedValue('');

    await makeProcessor().process(makeJob());

    expect(mockLogger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'turn.empty_reply' }),
      expect.any(String),
    );
  });
});

// ---------------------------------------------------------------------------
// Test: agent throws — error propagation (AC2 / story Dev Notes)
// ---------------------------------------------------------------------------

describe('InboundProcessor.process — agent throws', () => {
  it('propagates the error from runTurn', async () => {
    const agentError = new Error('SDK failure');
    mockAgentSession.runTurn.mockRejectedValue(agentError);

    await expect(makeProcessor().process(makeJob())).rejects.toThrow(
      'SDK failure',
    );
  });

  it('does NOT call markDone when runTurn throws', async () => {
    mockAgentSession.runTurn.mockRejectedValue(new Error('fail'));

    try {
      await makeProcessor().process(makeJob());
    } catch {
      // expected
    }

    expect(mockIdempotencyService.markDone).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Test: group message — GROUP_HINT appended to prompt (historyN=0 default)
// ---------------------------------------------------------------------------

describe('InboundProcessor.process — group message', () => {
  it('appends [Group context] hint to runTurn message when groupJid is set', async () => {
    mockAgentSession.runTurn.mockResolvedValue('ok');

    await makeProcessor().process(
      makeJob({
        message: {
          instance: 'inst-1',
          senderJid: 'user@s.whatsapp.net',
          chatType: 'group',
          groupJid: '1234@g.us',
          providerMsgId: 'MSG-GRP-1',
          fromMe: false,
          text: 'hey bot',
          timestamp: 1718000000,
        },
      }),
    );

    const [, promptArg] = mockAgentSession.runTurn.mock.calls[0] as [
      string,
      string,
      string,
    ];
    expect(promptArg).toContain('[Group context]');
    expect(promptArg).toContain('hey bot');
  });

  it('namespaces config/history file paths per groupJid', async () => {
    mockAgentSession.runTurn.mockResolvedValue('ok');

    await makeProcessor().process(
      makeJob({
        message: {
          instance: 'inst-1',
          senderJid: 'user@s.whatsapp.net',
          chatType: 'group',
          groupJid: '1234@g.us',
          providerMsgId: 'MSG-GRP-2',
          fromMe: false,
          text: 'hey bot',
          timestamp: 1718000000,
        },
      }),
    );

    expect(mockReadFile).toHaveBeenCalledWith(
      expect.stringContaining('.group-config-1234_g_us.json'),
      'utf8',
    );
    expect(mockWriteFile).toHaveBeenCalledWith(
      expect.stringContaining('.group-config-1234_g_us.json'),
      expect.any(String),
      'utf8',
    );

    const [, promptArg] = mockAgentSession.runTurn.mock.calls[0] as [
      string,
      string,
      string,
    ];
    expect(promptArg).toContain('.group-config-1234_g_us.json');
    expect(promptArg).toContain('.group-history-1234_g_us.md');
  });
});

// ---------------------------------------------------------------------------
// Test: group history embedded directly in prompt (Task 4)
// ---------------------------------------------------------------------------

describe('InboundProcessor.process — group history embedded in prompt', () => {
  const mockFetch = jest.fn<Promise<Response>, unknown[]>();
  const originalFetch = global.fetch;

  beforeAll(() => {
    global.fetch = mockFetch;
  });
  afterAll(() => {
    global.fetch = originalFetch;
  });

  function jsonResponse(value: unknown): Response {
    return {
      ok: true,
      status: 200,
      json: () => Promise.resolve(value),
    } as Response;
  }

  function groupJob(
    groupJid: string,
    providerMsgId: string,
  ): Job<ProcessInboundJob> {
    return makeJob({
      message: {
        instance: 'inst-1',
        senderJid: 'user@s.whatsapp.net',
        chatType: 'group',
        groupJid,
        providerMsgId,
        fromMe: false,
        text: 'hey bot',
        timestamp: 1718000000,
      },
    });
  }

  it('embeds the fetched history text directly in the prompt when historyN > 0', async () => {
    mockAgentSession.runTurn.mockResolvedValue('ok');
    mockReadFile.mockResolvedValue(JSON.stringify({ historyN: 2 }));
    mockFetch.mockResolvedValueOnce(
      jsonResponse({
        messages: [
          {
            messageTimestamp: 1718000000,
            pushName: 'Alice',
            message: { conversation: 'first' },
          },
        ],
      }),
    );

    await makeProcessor().process(groupJob('1234@g.us', 'MSG-H1'));

    const [, promptArg] = mockAgentSession.runTurn.mock.calls[0] as [
      string,
      string,
      string,
    ];
    expect(promptArg).toContain('<<<BEGIN GROUP HISTORY>>>');
    expect(promptArg).toContain('<<<END GROUP HISTORY>>>');
    expect(promptArg).toContain('Alice: first');
  });

  it('caps embedded history at historyN even when the provider returns more messages', async () => {
    mockAgentSession.runTurn.mockResolvedValue('ok');
    mockReadFile.mockResolvedValue(JSON.stringify({ historyN: 2 }));
    mockFetch.mockResolvedValueOnce(
      jsonResponse({
        messages: [
          {
            messageTimestamp: 1,
            pushName: 'Alice',
            message: { conversation: 'oldest' },
          },
          {
            messageTimestamp: 2,
            pushName: 'Bob',
            message: { conversation: 'middle' },
          },
          {
            messageTimestamp: 3,
            pushName: 'Carol',
            message: { conversation: 'newest' },
          },
        ],
      }),
    );

    await makeProcessor().process(groupJob('1234@g.us', 'MSG-H2'));

    const [, promptArg] = mockAgentSession.runTurn.mock.calls[0] as [
      string,
      string,
      string,
    ];
    expect(promptArg).not.toContain('oldest');
    expect(promptArg).toContain('middle');
    expect(promptArg).toContain('newest');
  });

  it('keeps two different groupJids isolated within the same test', async () => {
    mockAgentSession.runTurn.mockResolvedValue('ok');
    mockReadFile.mockResolvedValue(JSON.stringify({ historyN: 1 }));
    mockFetch
      .mockResolvedValueOnce(
        jsonResponse({
          messages: [
            {
              messageTimestamp: 1,
              pushName: 'A',
              message: { conversation: 'group-a-msg' },
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          messages: [
            {
              messageTimestamp: 1,
              pushName: 'B',
              message: { conversation: 'group-b-msg' },
            },
          ],
        }),
      );

    await makeProcessor().process(groupJob('aaa@g.us', 'MSG-A'));
    const [, promptA] = mockAgentSession.runTurn.mock.calls[0] as [
      string,
      string,
      string,
    ];

    await makeProcessor().process(groupJob('bbb@g.us', 'MSG-B'));
    const [, promptB] = mockAgentSession.runTurn.mock.calls[1] as [
      string,
      string,
      string,
    ];

    expect(promptA).toContain('group-a-msg');
    expect(promptA).not.toContain('group-b-msg');
    expect(promptB).toContain('group-b-msg');
    expect(promptB).not.toContain('group-a-msg');
  });

  it('disables cleanly with explicit historyN: 0 — no fetch, no history block', async () => {
    mockAgentSession.runTurn.mockResolvedValue('ok');
    mockReadFile.mockResolvedValue(JSON.stringify({ historyN: 0 }));

    await makeProcessor().process(groupJob('1234@g.us', 'MSG-H0'));

    expect(mockFetch).not.toHaveBeenCalled();
    expect(mockWriteFile).not.toHaveBeenCalled();
    const [, promptArg] = mockAgentSession.runTurn.mock.calls[0] as [
      string,
      string,
      string,
    ];
    expect(promptArg).not.toContain('<<<BEGIN GROUP HISTORY>>>');
  });

  it('embeds no history and warns when findMessages returns an HTTP error', async () => {
    mockAgentSession.runTurn.mockResolvedValue('ok');
    mockReadFile.mockResolvedValue(JSON.stringify({ historyN: 2 }));
    // res.ok === false — fetch does not reject on 4xx/5xx
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 500,
      json: () => Promise.resolve({ error: 'boom' }),
    } as Response);

    await makeProcessor().process(groupJob('1234@g.us', 'MSG-H500'));

    const [, promptArg] = mockAgentSession.runTurn.mock.calls[0] as [
      string,
      string,
      string,
    ];
    expect(promptArg).not.toContain('<<<BEGIN GROUP HISTORY>>>');
    expect(mockLogger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'group.history.fetch_failed' }),
      'InboundProcessor',
    );
  });
});

// ---------------------------------------------------------------------------
// Test: NFR-6 — no message content in any log call
// ---------------------------------------------------------------------------

describe('InboundProcessor — NFR-6 no message content in logs', () => {
  it('does not log text, pushName, or reply in any log call on success', async () => {
    mockAgentSession.runTurn.mockResolvedValue('the agent reply content');

    await makeProcessor().process(
      makeJob({
        message: {
          instance: 'inst-1',
          senderJid: 'user@s.whatsapp.net',
          chatType: 'dm',
          providerMsgId: 'MSG-001',
          fromMe: false,
          pushName: 'Alice',
          text: 'hello agent',
          timestamp: 1718000000,
        },
      }),
    );

    const allCalls = [
      ...mockLogger.log.mock.calls,
      ...mockLogger.warn.mock.calls,
      ...mockLogger.error.mock.calls,
    ];

    for (const args of allCalls) {
      const serialized = JSON.stringify(args);
      expect(serialized).not.toContain('hello agent');
      expect(serialized).not.toContain('Alice');
      expect(serialized).not.toContain('the agent reply content');
    }
  });

  it('does not log text or reply on empty reply path', async () => {
    mockAgentSession.runTurn.mockResolvedValue('');

    await makeProcessor().process(
      makeJob({
        message: {
          instance: 'inst-1',
          senderJid: 'user@s.whatsapp.net',
          chatType: 'dm',
          providerMsgId: 'MSG-001',
          fromMe: false,
          pushName: 'Bob',
          text: 'secret input',
          timestamp: 1718000000,
        },
      }),
    );

    const allCalls = [
      ...mockLogger.log.mock.calls,
      ...mockLogger.warn.mock.calls,
      ...mockLogger.error.mock.calls,
    ];

    for (const args of allCalls) {
      const serialized = JSON.stringify(args);
      expect(serialized).not.toContain('secret input');
      expect(serialized).not.toContain('Bob');
    }
  });
});
