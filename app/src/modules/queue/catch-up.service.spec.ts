import type { ConfigService } from '@nestjs/config';
import type { Queue } from 'bullmq';

import type { AppConfig } from '../../config/configuration';
import type { IdempotencyService } from '../idempotency/idempotency.service';
import { CatchUpService } from './catch-up.service';
import { PROCESS_INBOUND_JOB_NAME } from './queue.constants';
import type { ProcessInboundJob } from './process-inbound.job';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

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

const mockQueue = { add: jest.fn() };
const mockIdempotency: jest.Mocked<
  Pick<IdempotencyService, 'isNewMessage' | 'rollbackSeen'>
> = {
  isNewMessage: jest.fn(),
  rollbackSeen: jest.fn(),
};

let cfg: { allowedGroupJids: string[]; gatewayOwnJid: string };
// Plain function — not a jest.fn() so jest.resetAllMocks() doesn't wipe it
const mockConfig = {
  get: (key: string) => {
    if (key === 'evolution') return { apiUrl: 'http://evo', apiKey: 'k' };
    if (key === 'allowedGroupJids') return cfg.allowedGroupJids;
    if (key === 'gatewayOwnJid') return cfg.gatewayOwnJid;
    return undefined;
  },
} as unknown as ConfigService<AppConfig, true>;

function makeService(): CatchUpService {
  return new CatchUpService(
    mockConfig,
    mockIdempotency as unknown as IdempotencyService,
    mockQueue as unknown as Queue<ProcessInboundJob>,
  );
}

const NOW_S = Math.floor(Date.now() / 1000);
const OWN_JID = 'bot@s.whatsapp.net';
const GROUP_JID = '1234@g.us';

function instancesResponse(): unknown {
  return [{ name: 'inst-1', connectionStatus: 'open' }];
}

function mentionMessage(overrides: Record<string, unknown> = {}): unknown {
  return {
    key: {
      id: 'MSG-1',
      remoteJid: GROUP_JID,
      fromMe: false,
      participant: 'u@s.whatsapp.net',
    },
    pushName: 'Alice',
    message: { conversation: 'hey bot' },
    contextInfo: { mentionedJid: [OWN_JID] },
    messageTimestamp: NOW_S - 60,
    ...overrides,
  };
}

beforeEach(() => {
  jest.resetAllMocks();
  cfg = { allowedGroupJids: [GROUP_JID], gatewayOwnJid: OWN_JID };
  mockIdempotency.isNewMessage.mockResolvedValue(true);
  mockIdempotency.rollbackSeen.mockResolvedValue(undefined);
  mockQueue.add.mockResolvedValue({});
});

// ---------------------------------------------------------------------------
// AC5 — inert when unconfigured
// ---------------------------------------------------------------------------

describe('CatchUpService.onApplicationBootstrap — unconfigured (AC5)', () => {
  it('makes no fetch calls when allowedGroupJids is empty', async () => {
    cfg.allowedGroupJids = [];

    await makeService().onApplicationBootstrap();

    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('makes no queue writes when allowedGroupJids is empty', async () => {
    cfg.allowedGroupJids = [];

    await makeService().onApplicationBootstrap();

    expect(mockQueue.add).not.toHaveBeenCalled();
  });

  it('makes no fetch calls when gatewayOwnJid is unset', async () => {
    cfg.gatewayOwnJid = '';

    await makeService().onApplicationBootstrap();

    expect(mockFetch).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// AC4 — happy path: matching mention enqueued exactly once
// ---------------------------------------------------------------------------

describe('CatchUpService.onApplicationBootstrap — happy path (AC4)', () => {
  it('enqueues one matching message with jobId = providerMsgId', async () => {
    mockFetch
      .mockResolvedValueOnce(jsonResponse(instancesResponse()))
      .mockResolvedValueOnce(jsonResponse({ messages: [mentionMessage()] }));

    await makeService().onApplicationBootstrap();

    expect(mockQueue.add).toHaveBeenCalledTimes(1);
    const [name, payload, opts] = mockQueue.add.mock.calls[0] as [
      string,
      ProcessInboundJob,
      { jobId: string },
    ];
    expect(name).toBe(PROCESS_INBOUND_JOB_NAME);
    expect(opts.jobId).toBe('MSG-1');
    expect(payload.message.groupJid).toBe(GROUP_JID);
    expect(payload.message.senderJid).toBe('u@s.whatsapp.net');
  });

  it('rolls back idempotency claim and skips the message if enqueue throws', async () => {
    mockFetch
      .mockResolvedValueOnce(jsonResponse(instancesResponse()))
      .mockResolvedValueOnce(jsonResponse({ messages: [mentionMessage()] }));
    mockQueue.add.mockRejectedValueOnce(new Error('queue down'));

    await makeService().onApplicationBootstrap();

    expect(mockIdempotency.rollbackSeen).toHaveBeenCalledWith('MSG-1');
  });
});

// ---------------------------------------------------------------------------
// AC4 — no-duplicate via idempotency
// ---------------------------------------------------------------------------

describe('CatchUpService.onApplicationBootstrap — duplicate skip (AC4)', () => {
  it('does not enqueue when isNewMessage returns false', async () => {
    mockFetch
      .mockResolvedValueOnce(jsonResponse(instancesResponse()))
      .mockResolvedValueOnce(jsonResponse({ messages: [mentionMessage()] }));
    mockIdempotency.isNewMessage.mockResolvedValue(false);

    await makeService().onApplicationBootstrap();

    expect(mockQueue.add).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Out-of-window / not-mentioned filters
// ---------------------------------------------------------------------------

describe('CatchUpService.onApplicationBootstrap — filters', () => {
  it('skips a message older than the catch-up window', async () => {
    mockFetch
      .mockResolvedValueOnce(jsonResponse(instancesResponse()))
      .mockResolvedValueOnce(
        jsonResponse({
          messages: [mentionMessage({ messageTimestamp: NOW_S - 700 })],
        }),
      );

    await makeService().onApplicationBootstrap();

    expect(mockQueue.add).not.toHaveBeenCalled();
  });

  it('skips a message that does not mention the gateway jid', async () => {
    mockFetch
      .mockResolvedValueOnce(jsonResponse(instancesResponse()))
      .mockResolvedValueOnce(
        jsonResponse({
          messages: [
            mentionMessage({
              contextInfo: { mentionedJid: ['someone-else@s.whatsapp.net'] },
            }),
          ],
        }),
      );

    await makeService().onApplicationBootstrap();

    expect(mockQueue.add).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Per-group isolation: one group's failure doesn't abort the sweep
// ---------------------------------------------------------------------------

describe('CatchUpService.onApplicationBootstrap — per-group isolation', () => {
  it('continues to the next group when one group fetch rejects', async () => {
    cfg.allowedGroupJids = [GROUP_JID, 'other@g.us'];
    mockFetch
      .mockResolvedValueOnce(jsonResponse(instancesResponse()))
      .mockRejectedValueOnce(new Error('evo down'))
      .mockResolvedValueOnce(jsonResponse({ messages: [mentionMessage()] }));

    await makeService().onApplicationBootstrap();

    expect(mockQueue.add).toHaveBeenCalledTimes(1);
  });
});
