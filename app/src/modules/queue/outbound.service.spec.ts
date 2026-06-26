import type { Queue } from 'bullmq';

import { SEND_MESSAGE_JOB_NAME } from './queue.constants';
import { OutboundService } from './outbound.service';
import type { SendMessageJob } from './send-message.job';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const mockQueue = { add: jest.fn() };

function makeService(): OutboundService {
  return new OutboundService(mockQueue as unknown as Queue<SendMessageJob>);
}

beforeEach(() => {
  jest.resetAllMocks();
  mockQueue.add.mockResolvedValue({});
});

// ---------------------------------------------------------------------------
// Test: enqueueReply
// ---------------------------------------------------------------------------

describe('OutboundService.enqueueReply', () => {
  it('calls queue.add with the correct job name and priority', async () => {
    await makeService().enqueueReply('jid', 'hi', 'inst', 'proj-1');

    expect(mockQueue.add).toHaveBeenCalledTimes(1);
    const [name, , opts] = mockQueue.add.mock.calls[0] as [
      string,
      SendMessageJob,
      { priority: number },
    ];
    expect(name).toBe(SEND_MESSAGE_JOB_NAME);
    expect(opts).toEqual({
      priority: 1,
      attempts: 3,
      backoff: { type: 'exponential', delay: 1000 },
    });
  });

  it('includes jid, text, instance, projectId in the job payload', async () => {
    await makeService().enqueueReply(
      'user@s.whatsapp.net',
      'hello world',
      'whatsapp-inst',
      'project-42',
    );

    const [, payload] = mockQueue.add.mock.calls[0] as [
      string,
      SendMessageJob,
      unknown,
    ];
    expect(payload).toEqual({
      jid: 'user@s.whatsapp.net',
      text: 'hello world',
      instance: 'whatsapp-inst',
      projectId: 'project-42',
    });
  });
});

// ---------------------------------------------------------------------------
// Test: enqueueProactiveSend
// ---------------------------------------------------------------------------

describe('OutboundService.enqueueProactiveSend', () => {
  it('uses priority 10 (lower urgency than reactive priority 1)', async () => {
    await makeService().enqueueProactiveSend('jid', 'hi', 'inst', 'proj-1');

    expect(mockQueue.add).toHaveBeenCalledTimes(1);
    const [name, , opts] = mockQueue.add.mock.calls[0] as [
      string,
      SendMessageJob,
      { priority: number },
    ];
    expect(name).toBe(SEND_MESSAGE_JOB_NAME);
    expect(opts).toEqual({
      priority: 10,
      attempts: 3,
      backoff: { type: 'exponential', delay: 1000 },
    });
  });

  it('includes correct payload shape', async () => {
    await makeService().enqueueProactiveSend(
      'user@s.whatsapp.net',
      'hello world',
      'spike',
      'default',
    );

    const [, payload] = mockQueue.add.mock.calls[0] as [
      string,
      SendMessageJob,
      unknown,
    ];
    expect(payload).toEqual({
      jid: 'user@s.whatsapp.net',
      text: 'hello world',
      instance: 'spike',
      projectId: 'default',
    });
  });
});
