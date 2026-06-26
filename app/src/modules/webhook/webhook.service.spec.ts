import { Logger } from '@nestjs/common';
import type { Queue } from 'bullmq';

import { AuthorizationService } from '../authorization/authorization.service';
import { IdempotencyService } from '../idempotency/idempotency.service';
import { DEFAULT_PROJECT_ID } from '../queue/queue.constants';
import { ProcessInboundJob } from '../queue/process-inbound.job';
import { EvolutionEventDto } from './dto/evolution-event.dto';
import { WebhookService } from './webhook.service';
import type { ApprovalService } from '../agent/approval.service';
import type { ConnectionStateService } from './connection-state.service';

// Minimal valid messages.upsert envelope (mirrors test/fixtures/messages-upsert.dm.json)
const LID_UPSERT: EvolutionEventDto = {
  event: 'messages.upsert',
  instance: 'spike',
  data: {
    key: {
      remoteJid: '100000000000001@lid',
      fromMe: false,
      id: '3EB0FACE1234567890AB',
    },
    pushName: 'Test User',
    message: { conversation: 'hello' },
    messageType: 'conversation',
    messageTimestamp: 1781559663,
  },
};

// @s.whatsapp.net variant
const PHONE_UPSERT: EvolutionEventDto = {
  event: 'messages.upsert',
  instance: 'spike',
  data: {
    key: {
      remoteJid: '15550001111@s.whatsapp.net',
      fromMe: false,
      id: 'AAAABBBBCCCC',
    },
    messageType: 'conversation',
    message: { conversation: 'hi' },
    messageTimestamp: 1000000000,
  },
};

// Group sender
const GROUP_UPSERT: EvolutionEventDto = {
  event: 'messages.upsert',
  instance: 'spike',
  data: {
    key: {
      remoteJid: '120363000000000001@g.us',
      fromMe: false,
      id: 'GGGGG',
      participant: '100000000000001@lid',
    },
    messageType: 'conversation',
    message: { conversation: 'group msg' },
    messageTimestamp: 1000000001,
  },
};

// Group message with an @mention (mirrors test/fixtures/messages-upsert.group-mention.json)
const GROUP_UPSERT_MENTIONED: EvolutionEventDto = {
  event: 'messages.upsert',
  instance: 'spike',
  data: {
    key: {
      remoteJid: '120363000000000001@g.us',
      fromMe: false,
      id: 'GGGGM',
      participant: '100000000000001@lid',
    },
    messageType: 'conversation',
    message: { conversation: '@100000000000099 testing' },
    contextInfo: { mentionedJid: ['100000000000099@lid'] },
    messageTimestamp: 1000000003,
  },
};

// Group message with missing participant (defensive case)
const GROUP_UPSERT_NO_PARTICIPANT: EvolutionEventDto = {
  event: 'messages.upsert',
  instance: 'spike',
  data: {
    key: { remoteJid: '120363000000000001@g.us', fromMe: false, id: 'GGGGN' },
    messageType: 'conversation',
    message: { conversation: 'group msg' },
    messageTimestamp: 1000000002,
  },
};

// connection.update — should be a no-op
const CONN_UPDATE: EvolutionEventDto = {
  event: 'connection.update',
  instance: 'spike',
  data: { state: 'open' },
};

interface MakeServiceOptions {
  allowAllJids?: boolean;
  allowAllGroups?: boolean;
  isNewMessage?: boolean;
  isMentioned?: boolean;
}

interface MakeServiceResult {
  svc: WebhookService;
  logger: { log: jest.Mock; warn: jest.Mock };
  authSvc: {
    isAllowed: jest.Mock;
    isGroupAllowed: jest.Mock;
    isMentioned: jest.Mock;
  };
  idempotencySvc: { isNewMessage: jest.Mock; rollbackSeen: jest.Mock };
  approvalSvc: { resolveApproval: jest.Mock };
  executionQueue: { add: jest.Mock };
  connectionStateSvc: { handleConnectionUpdate: jest.Mock };
}

/**
 * Defaults preserve all pre-1.7 test behavior: allow all jids/groups, every
 * message is new (so it reaches enqueue + the webhook.inbound log). Not
 * mentioned by default (gate-only group behavior, Story 4.1's default).
 */
function makeService(options: MakeServiceOptions = {}): MakeServiceResult {
  const {
    allowAllJids = true,
    allowAllGroups = true,
    isNewMessage = true,
    isMentioned = false,
  } = options;
  const logger = { log: jest.fn(), warn: jest.fn() };
  const authSvc = {
    isAllowed: jest.fn().mockReturnValue(allowAllJids),
    isGroupAllowed: jest.fn().mockReturnValue(allowAllGroups),
    isMentioned: jest.fn().mockReturnValue(isMentioned),
  };
  const idempotencySvc = {
    isNewMessage: jest.fn().mockResolvedValue(isNewMessage),
    rollbackSeen: jest.fn().mockResolvedValue(undefined),
  };
  const approvalSvc = { resolveApproval: jest.fn().mockResolvedValue(false) };
  const executionQueue = {
    add: jest.fn().mockResolvedValue({ id: 'mock-job' }),
  };
  const connectionStateSvc = {
    handleConnectionUpdate: jest.fn().mockResolvedValue(undefined),
  };

  const svc = new WebhookService(
    logger as unknown as Logger,
    authSvc as unknown as AuthorizationService,
    idempotencySvc as unknown as IdempotencyService,
    approvalSvc as unknown as ApprovalService,
    executionQueue as unknown as Queue<ProcessInboundJob>,
    connectionStateSvc as unknown as ConnectionStateService,
  );

  return {
    svc,
    logger,
    authSvc,
    idempotencySvc,
    approvalSvc,
    executionQueue,
    connectionStateSvc,
  };
}

describe('WebhookService', () => {
  describe('handle — messages.upsert', () => {
    it('maps @lid sender verbatim with chatType dm', async () => {
      const { svc } = makeService();
      const msg = await svc.handle(LID_UPSERT);
      expect(msg).not.toBeNull();
      expect(msg?.senderJid).toBe('100000000000001@lid');
      expect(msg?.chatType).toBe('dm');
    });

    it('maps @s.whatsapp.net sender with chatType dm', async () => {
      const { svc } = makeService();
      const msg = await svc.handle(PHONE_UPSERT);
      expect(msg?.senderJid).toBe('15550001111@s.whatsapp.net');
      expect(msg?.chatType).toBe('dm');
    });

    it('carries providerMsgId from data.key.id', async () => {
      const { svc } = makeService();
      const msg = await svc.handle(LID_UPSERT);
      expect(msg?.providerMsgId).toBe('3EB0FACE1234567890AB');
    });

    it('extracts text for conversation messageType', async () => {
      const { svc } = makeService();
      const msg = await svc.handle(LID_UPSERT);
      expect(msg?.text).toBe('hello');
    });

    it('returns empty string text for non-conversation messageType', async () => {
      const { svc } = makeService();
      const dto: EvolutionEventDto = {
        ...LID_UPSERT,
        data: { ...LID_UPSERT.data, messageType: 'imageMessage' },
      };
      const msg = await svc.handle(dto);
      expect(msg?.text).toBe('');
    });

    it('carries fromMe flag verbatim', async () => {
      const { svc } = makeService();
      const msg = await svc.handle(LID_UPSERT);
      expect(msg?.fromMe).toBe(false);
    });

    it('carries pushName when present', async () => {
      const { svc } = makeService();
      const msg = await svc.handle(LID_UPSERT);
      expect(msg?.pushName).toBe('Test User');
    });

    it('pushName is undefined when absent', async () => {
      const { svc } = makeService();
      const msg = await svc.handle(PHONE_UPSERT);
      expect(msg?.pushName).toBeUndefined();
    });
  });

  describe('handle — non-messages.upsert events (no-op)', () => {
    it('returns null for connection.update', async () => {
      const { svc } = makeService();
      expect(await svc.handle(CONN_UPDATE)).toBeNull();
    });

    it('returns null for unknown event types', async () => {
      const { svc } = makeService();
      const dto: EvolutionEventDto = { ...LID_UPSERT, event: 'qrcode.updated' };
      expect(await svc.handle(dto)).toBeNull();
    });
  });

  describe('handle — connection.update dispatch (AC1, AC2, AC3)', () => {
    it('dispatches connection.update to connectionStateService with dto.data.state and returns null', async () => {
      const { svc, connectionStateSvc } = makeService();
      const result = await svc.handle(CONN_UPDATE);
      expect(connectionStateSvc.handleConnectionUpdate).toHaveBeenCalledWith(
        'open',
      );
      expect(result).toBeNull();
    });

    it('dispatches connection.update with undefined state when data.state is absent', async () => {
      const { svc, connectionStateSvc } = makeService();
      const dto: EvolutionEventDto = {
        event: 'connection.update',
        instance: 'spike',
        data: {},
      };
      const result = await svc.handle(dto);
      expect(connectionStateSvc.handleConnectionUpdate).toHaveBeenCalledWith(
        undefined,
      );
      expect(result).toBeNull();
    });

    it('connection.update does NOT call authorizationService or idempotencyService', async () => {
      const { svc, authSvc, idempotencySvc } = makeService();
      await svc.handle(CONN_UPDATE);
      expect(authSvc.isAllowed).not.toHaveBeenCalled();
      expect(idempotencySvc.isNewMessage).not.toHaveBeenCalled();
    });

    it('connection.update does NOT enqueue to executionQueue', async () => {
      const { svc, executionQueue } = makeService();
      await svc.handle(CONN_UPDATE);
      expect(executionQueue.add).not.toHaveBeenCalled();
    });
  });

  describe('handle — messages.upsert with missing key (defensive)', () => {
    it('returns null when key is absent', async () => {
      const { svc } = makeService();
      const dto: EvolutionEventDto = {
        event: 'messages.upsert',
        instance: 'spike',
        data: {},
      };
      expect(await svc.handle(dto)).toBeNull();
    });
  });

  describe('handle — fromMe echo guard (W2)', () => {
    it('returns null for fromMe: true without calling auth or idempotency', async () => {
      const { svc, authSvc, idempotencySvc } = makeService();
      const dto: EvolutionEventDto = {
        ...LID_UPSERT,
        data: {
          ...LID_UPSERT.data,
          key: { ...LID_UPSERT.data.key!, fromMe: true },
        },
      };
      expect(await svc.handle(dto)).toBeNull();
      expect(authSvc.isAllowed).not.toHaveBeenCalled();
      expect(idempotencySvc.isNewMessage).not.toHaveBeenCalled();
    });
  });

  describe('handle — timestamp fallback (W1/F19)', () => {
    it('falls back to wall-clock ingest time (never 0) when messageTimestamp is absent', async () => {
      const { svc } = makeService();
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { messageTimestamp: _, ...dataWithoutTs } = LID_UPSERT.data;
      const dto: EvolutionEventDto = {
        ...LID_UPSERT,
        data: dataWithoutTs,
      };
      const before = Math.floor(Date.now() / 1000);
      const msg = await svc.handle(dto);
      const after = Math.floor(Date.now() / 1000) + 1;
      expect(msg?.timestamp).toBeGreaterThanOrEqual(before);
      expect(msg?.timestamp).toBeLessThanOrEqual(after);
    });
  });

  describe('handle — allowlist gate (Story 1.6)', () => {
    it('returns null for a denied sender (AC1)', async () => {
      const { svc } = makeService({ allowAllJids: false });
      expect(await svc.handle(LID_UPSERT)).toBeNull();
    });

    it('returns InboundMessage for an allowed sender (AC2)', async () => {
      const { svc } = makeService({ allowAllJids: true });
      const msg = await svc.handle(LID_UPSERT);
      expect(msg).not.toBeNull();
      expect(msg?.senderJid).toBe('100000000000001@lid');
    });

    it('logs webhook.denied warning with jid for denied sender (AC1 / NFR-6)', async () => {
      const { svc, logger } = makeService({ allowAllJids: false });
      await svc.handle(LID_UPSERT);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'webhook.denied',
          jid: '100000000000001@lid',
        }),
        'WebhookService',
      );
      // NFR-6: pushName must never appear in log payloads (S4)
      expect(logger.warn).not.toHaveBeenCalledWith(
        expect.objectContaining({ pushName: expect.anything() }),
        expect.any(String),
      );
    });

    it('does NOT log webhook.inbound for a denied sender (NFR-6 — info log only fires on allow)', async () => {
      const { svc, logger } = makeService({ allowAllJids: false });
      await svc.handle(LID_UPSERT);
      expect(logger.log).not.toHaveBeenCalled();
    });

    it('logs webhook.inbound info for an allowed sender (AC2)', async () => {
      const { svc, logger } = makeService({ allowAllJids: true });
      await svc.handle(LID_UPSERT);
      expect(logger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'webhook.inbound',
          jid: '100000000000001@lid',
        }),
        'WebhookService',
      );
      // NFR-6: pushName must never appear in log payloads (S4)
      expect(logger.log).not.toHaveBeenCalledWith(
        expect.objectContaining({ pushName: expect.anything() }),
        expect.any(String),
      );
    });

    it('calls isAllowed with the verbatim senderJid from InboundMessage (AC3)', async () => {
      const { svc, authSvc } = makeService();
      await svc.handle(LID_UPSERT);
      expect(authSvc.isAllowed).toHaveBeenCalledWith('100000000000001@lid');
    });
  });

  describe('handle — idempotency + enqueue (Story 1.7)', () => {
    it('returns null for a duplicate (already-seen) message (AC2)', async () => {
      const { svc } = makeService({ isNewMessage: false });
      expect(await svc.handle(LID_UPSERT)).toBeNull();
    });

    it('does NOT enqueue for a duplicate message (AC2 — no second effect)', async () => {
      const { svc, executionQueue } = makeService({ isNewMessage: false });
      await svc.handle(LID_UPSERT);
      expect(executionQueue.add).not.toHaveBeenCalled();
    });

    it('logs webhook.duplicate warning with jid + providerMsgId for a duplicate (NFR-6)', async () => {
      const { svc, logger } = makeService({ isNewMessage: false });
      await svc.handle(LID_UPSERT);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'webhook.duplicate',
          jid: '100000000000001@lid',
          providerMsgId: '3EB0FACE1234567890AB',
        }),
        'WebhookService',
      );
      // NFR-6: pushName must never appear in log payloads (S4)
      expect(logger.warn).not.toHaveBeenCalledWith(
        expect.objectContaining({ pushName: expect.anything() }),
        expect.any(String),
      );
    });

    it('does NOT log webhook.inbound for a duplicate message', async () => {
      const { svc, logger } = makeService({ isNewMessage: false });
      await svc.handle(LID_UPSERT);
      expect(logger.log).not.toHaveBeenCalled();
    });

    it('calls isNewMessage with providerMsgId for a new message (AC1)', async () => {
      const { svc, idempotencySvc } = makeService({ isNewMessage: true });
      await svc.handle(LID_UPSERT);
      expect(idempotencySvc.isNewMessage).toHaveBeenCalledWith(
        '3EB0FACE1234567890AB',
      );
    });

    it('enqueues process-inbound with the InboundMessage + DEFAULT_PROJECT_ID and jobId=providerMsgId for a new message (AC1)', async () => {
      const { svc, executionQueue } = makeService({ isNewMessage: true });
      const msg = await svc.handle(LID_UPSERT);
      expect(executionQueue.add).toHaveBeenCalledWith(
        'process-inbound',
        { message: msg, projectId: DEFAULT_PROJECT_ID },
        { jobId: '3EB0FACE1234567890AB' },
      );
    });

    it('rolls back seen state and rethrows when queue.add() throws (F9 race fix)', async () => {
      const { svc, idempotencySvc, executionQueue } = makeService();
      executionQueue.add.mockRejectedValueOnce(new Error('BullMQ down'));
      await expect(svc.handle(LID_UPSERT)).rejects.toThrow('BullMQ down');
      expect(idempotencySvc.rollbackSeen).toHaveBeenCalledWith(
        '3EB0FACE1234567890AB',
      );
    });

    it('mandatory single-effect: second handle() of the same message does not enqueue again', async () => {
      const idempotencySvc = {
        isNewMessage: jest
          .fn()
          .mockResolvedValueOnce(true)
          .mockResolvedValueOnce(false),
        rollbackSeen: jest.fn().mockResolvedValue(undefined),
      } as unknown as IdempotencyService;
      const logger = { log: jest.fn(), warn: jest.fn() } as unknown as Logger;
      const authSvc = {
        isAllowed: jest.fn().mockReturnValue(true),
      } as unknown as AuthorizationService;
      const executionQueue = {
        add: jest.fn().mockResolvedValue({ id: 'mock-job' }),
      } as unknown as Queue<ProcessInboundJob>;
      const approvalSvcInline = {
        resolveApproval: jest.fn().mockResolvedValue(false),
      } as unknown as ApprovalService;
      const connectionStateSvcInline = {
        handleConnectionUpdate: jest.fn().mockResolvedValue(undefined),
      } as unknown as ConnectionStateService;
      const svc = new WebhookService(
        logger,
        authSvc,
        idempotencySvc,
        approvalSvcInline,
        executionQueue,
        connectionStateSvcInline,
      );

      const first = await svc.handle(LID_UPSERT);
      const second = await svc.handle(LID_UPSERT);

      expect(first).not.toBeNull();
      expect(second).toBeNull();
      expect(
        (executionQueue as unknown as { add: jest.Mock }).add,
      ).toHaveBeenCalledTimes(1);
    });
  });

  describe('handle — group authorization (Story 4.3, group-only — supersedes 4.1 D3)', () => {
    it('group authorized + sender authorized: returns null, logs webhook.group_authorized with both jids, does NOT enqueue (AC2)', async () => {
      const { svc, logger, executionQueue } = makeService();
      const result = await svc.handle(GROUP_UPSERT);
      expect(result).toBeNull();
      expect(logger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'webhook.group_authorized',
          jid: '100000000000001@lid',
          groupJid: '120363000000000001@g.us',
        }),
        'WebhookService',
      );
      expect(executionQueue.add).not.toHaveBeenCalled();
    });

    it('group authorized + sender NOT allowlisted: still authorized — group allowlist alone gates groups (Story 4.3)', async () => {
      const { svc, logger, executionQueue } = makeService({
        allowAllJids: false,
        allowAllGroups: true,
      });
      const result = await svc.handle(GROUP_UPSERT);
      expect(result).toBeNull();
      expect(logger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'webhook.group_authorized',
          jid: '100000000000001@lid',
          groupJid: '120363000000000001@g.us',
        }),
        'WebhookService',
      );
      expect(logger.warn).not.toHaveBeenCalled();
      expect(executionQueue.add).not.toHaveBeenCalled();
    });

    it('group NOT authorized + sender allowlisted: returns null, denial logged, no enqueue (AC1)', async () => {
      const { svc, logger, executionQueue } = makeService({
        allowAllJids: true,
        allowAllGroups: false,
      });
      const result = await svc.handle(GROUP_UPSERT);
      expect(result).toBeNull();
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'webhook.denied',
          jid: '100000000000001@lid',
          groupJid: '120363000000000001@g.us',
        }),
        'WebhookService',
      );
      expect(executionQueue.add).not.toHaveBeenCalled();
    });

    it('group message with missing participant: returns null, denied, no crash, auth services not called (AC1)', async () => {
      const { svc, logger, authSvc, executionQueue } = makeService();
      const result = await svc.handle(GROUP_UPSERT_NO_PARTICIPANT);
      expect(result).toBeNull();
      expect(authSvc.isAllowed).not.toHaveBeenCalled();
      expect(authSvc.isGroupAllowed).not.toHaveBeenCalled();
      expect(logger.warn).not.toHaveBeenCalled();
      expect(logger.log).not.toHaveBeenCalled();
      expect(executionQueue.add).not.toHaveBeenCalled();
    });
  });

  describe('handle — mention gate (Story 4.2, FR-6)', () => {
    it('authorized group, no mention: returns null, logs webhook.group_authorized, no enqueue, no idempotency check (AC1)', async () => {
      const { svc, logger, idempotencySvc, executionQueue } = makeService({
        isMentioned: false,
      });
      const result = await svc.handle(GROUP_UPSERT);
      expect(result).toBeNull();
      expect(logger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'webhook.group_authorized',
          jid: '100000000000001@lid',
          groupJid: '120363000000000001@g.us',
        }),
        'WebhookService',
      );
      expect(idempotencySvc.isNewMessage).not.toHaveBeenCalled();
      expect(executionQueue.add).not.toHaveBeenCalled();
    });

    it('authorized group, mentioned: logs webhook.group_mentioned, checks idempotency, enqueues (AC2)', async () => {
      const { svc, logger, idempotencySvc, executionQueue } = makeService({
        isMentioned: true,
      });
      const msg = await svc.handle(GROUP_UPSERT_MENTIONED);
      expect(logger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'webhook.group_mentioned',
          jid: '100000000000001@lid',
          groupJid: '120363000000000001@g.us',
        }),
        'WebhookService',
      );
      expect(idempotencySvc.isNewMessage).toHaveBeenCalledWith('GGGGM');
      expect(executionQueue.add).toHaveBeenCalledWith(
        'process-inbound',
        { message: msg, projectId: DEFAULT_PROJECT_ID },
        { jobId: 'GGGGM' },
      );
    });

    it('authorized group, mentioned, but duplicate: returns null, no second enqueue (AC2 — resolves 4.1 deferred idempotency item)', async () => {
      const { svc, executionQueue } = makeService({
        isMentioned: true,
        isNewMessage: false,
      });
      const result = await svc.handle(GROUP_UPSERT_MENTIONED);
      expect(result).toBeNull();
      expect(executionQueue.add).not.toHaveBeenCalled();
    });

    it('GATEWAY_OWN_JID unset + group message mentions some other jid: treated as not-mentioned (defensive default)', async () => {
      const { svc, logger, executionQueue } = makeService({
        isMentioned: false, // AuthorizationService.isMentioned returns false when gatewayOwnJid is unset
      });
      const result = await svc.handle(GROUP_UPSERT_MENTIONED);
      expect(result).toBeNull();
      expect(logger.log).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'webhook.group_authorized' }),
        'WebhookService',
      );
      expect(executionQueue.add).not.toHaveBeenCalled();
    });
  });
});

// ---------------------------------------------------------------------------
// Approval command routing (AC5, 6, 7)
// ---------------------------------------------------------------------------

// Fake UUID for command matching
const FAKE_UUID = 'a1b2c3d4-e5f6-7890-abcd-ef1234567890';

const APPROVE_CMD: EvolutionEventDto = {
  event: 'messages.upsert',
  instance: 'spike',
  data: {
    key: { remoteJid: '100000000000001@lid', fromMe: false, id: 'CMD-APPROVE' },
    messageType: 'conversation',
    message: { conversation: `/approve ${FAKE_UUID}` },
    messageTimestamp: 1000000100,
  },
};

const DENY_CMD: EvolutionEventDto = {
  event: 'messages.upsert',
  instance: 'spike',
  data: {
    key: { remoteJid: '100000000000001@lid', fromMe: false, id: 'CMD-DENY' },
    messageType: 'conversation',
    message: { conversation: `/deny ${FAKE_UUID}` },
    messageTimestamp: 1000000101,
  },
};

describe('WebhookService — approval command routing', () => {
  it('/approve {uuid}: resolveApproval called with correct args; returns null; queue NOT called', async () => {
    const { svc, approvalSvc, executionQueue } = makeService();
    approvalSvc.resolveApproval.mockResolvedValue(true);

    const result = await svc.handle(APPROVE_CMD);

    expect(approvalSvc.resolveApproval).toHaveBeenCalledWith(
      FAKE_UUID,
      'approved',
      '100000000000001@lid',
    );
    expect(result).toBeNull();
    expect(executionQueue.add).not.toHaveBeenCalled();
  });

  it('/deny {uuid}: resolveApproval called with "denied"; returns null; queue NOT called', async () => {
    const { svc, approvalSvc, executionQueue } = makeService();
    approvalSvc.resolveApproval.mockResolvedValue(true);

    const result = await svc.handle(DENY_CMD);

    expect(approvalSvc.resolveApproval).toHaveBeenCalledWith(
      FAKE_UUID,
      'denied',
      '100000000000001@lid',
    );
    expect(result).toBeNull();
    expect(executionQueue.add).not.toHaveBeenCalled();
  });

  it('/approve {unknownId} (resolveApproval returns false): logs approval.not_found; returns null', async () => {
    const { svc, approvalSvc, logger } = makeService();
    approvalSvc.resolveApproval.mockResolvedValue(false);

    const result = await svc.handle(APPROVE_CMD);

    expect(result).toBeNull();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'approval.not_found' }),
      'WebhookService',
    );
  });

  it('normal message (not matching approval regex): approval routing NOT triggered', async () => {
    const { svc, approvalSvc } = makeService();

    await svc.handle(LID_UPSERT);

    expect(approvalSvc.resolveApproval).not.toHaveBeenCalled();
  });

  it('NFR-6: msg.text does NOT appear in any log call for approval commands', async () => {
    const { svc, logger } = makeService();

    await svc.handle(APPROVE_CMD);

    const allCalls = [...logger.log.mock.calls, ...logger.warn.mock.calls];
    for (const args of allCalls) {
      const serialized = JSON.stringify(args);
      expect(serialized).not.toContain(`/approve ${FAKE_UUID}`);
    }
  });
});
