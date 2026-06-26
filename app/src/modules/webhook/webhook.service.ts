import { Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';

import { InboundMessage } from '../../domain/types';
import { AuthorizationService } from '../authorization/authorization.service';
import { IdempotencyService } from '../idempotency/idempotency.service';
import { ApprovalService } from '../agent/approval.service';
import { classifyJid } from '../messaging/jid.util';
import {
  DEFAULT_PROJECT_ID,
  EXECUTION_QUEUE,
  PROCESS_INBOUND_JOB_NAME,
} from '../queue/queue.constants';
import { ProcessInboundJob } from '../queue/process-inbound.job';
import { WhatsAppEventDto } from './dto/whatsapp-event.dto';
import { ConnectionStateService } from './connection-state.service';

/**
 * Inbound mapping layer: translates the validated WhatsApp API DTO to the internal
 * InboundMessage domain type, applies the sender-jid allowlist gate, then the
 * idempotency check + enqueue onto the execution queue.
 * Service tier (NODE-STRUCT-2) — depends on other services/DI tokens, never
 * external vendor SDKs directly. The outbound ACL boundary (D1) lives in
 * whatsapp.adapter.ts.
 */
@Injectable()
export class WebhookService {
  constructor(
    private readonly logger: Logger,
    private readonly authorizationService: AuthorizationService,
    private readonly idempotencyService: IdempotencyService,
    private readonly approvalService: ApprovalService,
    @InjectQueue(EXECUTION_QUEUE)
    private readonly executionQueue: Queue<ProcessInboundJob>,
    private readonly connectionStateService: ConnectionStateService,
  ) {}

  /**
   * Processes an inbound WhatsApp API provider event.
   * Returns the mapped InboundMessage when the event is messages.upsert AND
   * the sender is allowlisted AND (for groups) the gateway is @mentioned AND
   * it was newly enqueued (first time seen); returns null for all other cases
   * (non-messages.upsert events, missing data, fromMe echoes, denied
   * senders/groups, duplicate redeliveries, or an authorized group message
   * that does not @mention the gateway — logged and dropped, never enqueued
   * or driven through an agent turn, FR-6/Story 4.2).
   * Never logs message body or secrets (NFR-6).
   */
  async handle(dto: WhatsAppEventDto): Promise<InboundMessage | null> {
    if (dto.event === 'connection.update') {
      await this.connectionStateService.handleConnectionUpdate(dto.data.state);
      return null;
    }

    if (dto.event !== 'messages.upsert') {
      return null;
    }

    const { data } = dto;
    const { key } = data;

    if (!key) {
      return null;
    }

    // C2: Drop bot echo-reflections before any gate (fromMe guard).
    if (key.fromMe) {
      return null;
    }

    const chatType = classifyJid(key.remoteJid);

    // For groups, senderJid is the sending member (key.participant); for
    // DMs it is key.remoteJid, unchanged from before this story (AC3).
    let senderJid: string;
    let groupJid: string | undefined;
    if (chatType === 'group') {
      // Defensive guard (mandatory, D3): a group message with no participant
      // has no sender to authorize — drop before any allowlist check. Never
      // fall back to the group jid (key.remoteJid) as a sender, never throw.
      if (!key.participant) {
        return null;
      }
      senderJid = key.participant;
      groupJid = key.remoteJid;
    } else {
      senderJid = key.remoteJid;
    }

    // exactOptionalPropertyTypes: spread conditional so pushName/groupJid are absent (not undefined) when missing
    const msg: InboundMessage = {
      instance: dto.instance,
      senderJid,
      chatType,
      providerMsgId: key.id,
      fromMe: key.fromMe,
      ...(data.pushName !== undefined ? { pushName: data.pushName } : {}),
      ...(groupJid !== undefined ? { groupJid } : {}),
      text:
        data.messageType === 'conversation'
          ? (data.message?.conversation ?? '')
          : '',
      // F19 fix: fall back to wall-clock ingest time (never epoch-0).
      timestamp: data.messageTimestamp ?? Math.floor(Date.now() / 1000),
    };

    // Allowlist gate (D6/FR-1) — single choke point before idempotency/queue (Story 1.7).
    // Verbatim jid match: @lid stays as-is (Story 1.6 keying decision).
    // Groups (Story 4-3, supersedes 4-1's D3): group allowlist alone gates entry —
    // any sender in an allowlisted group may trigger the bot, no per-sender check.
    const isAuthorized =
      groupJid !== undefined
        ? this.authorizationService.isGroupAllowed(groupJid)
        : this.authorizationService.isAllowed(senderJid);

    if (!isAuthorized) {
      // Standard fields only — never log message body or secrets (NFR-6)
      this.logger.warn(
        {
          event: 'webhook.denied',
          jid: senderJid,
          projectId: DEFAULT_PROJECT_ID,
          ...(groupJid !== undefined ? { groupJid } : {}),
        },
        WebhookService.name,
      );
      return null;
    }

    // Mention gate (FR-6, Story 4.2): an authorized group message only falls
    // through to the DM enqueue path below when the gateway is @mentioned.
    // Otherwise it is logged and dropped — no enqueue, no agent turn.
    if (groupJid !== undefined) {
      const isMentioned = this.authorizationService.isMentioned(
        data.contextInfo?.mentionedJid,
      );
      if (!isMentioned) {
        this.logger.log(
          {
            event: 'webhook.group_authorized',
            jid: senderJid,
            groupJid,
            projectId: DEFAULT_PROJECT_ID,
          },
          WebhookService.name,
        );
        return null;
      }
      this.logger.log(
        {
          event: 'webhook.group_mentioned',
          jid: senderJid,
          groupJid,
          projectId: DEFAULT_PROJECT_ID,
        },
        WebhookService.name,
      );
    }

    // Approval command routing (D8). /approve {uuid} or /deny {uuid} must be
    // handled here (before execution-queue enqueue) to avoid a deadlock:
    // the inbound worker (concurrency=1) is blocked awaiting approval, so its
    // queue slot cannot accept a new job carrying the approval response.
    const approvalMatch = /^\/(approve|deny)\s+([0-9a-f-]{36})$/i.exec(
      msg.text.trim(),
    );
    if (approvalMatch) {
      const verb = approvalMatch[1];
      const approvalId = approvalMatch[2];
      // verb and approvalId are guaranteed by the regex capture groups, but
      // noUncheckedIndexedAccess requires a guard (TS-CONFIG-2)
      if (!verb || !approvalId) return null;
      const decision = verb.toLowerCase() === 'approve' ? 'approved' : 'denied';
      const resolved = await this.approvalService.resolveApproval(
        approvalId,
        decision,
        msg.senderJid,
      );
      if (resolved) {
        this.logger.log(
          { event: 'approval.resolved', jid: msg.senderJid, decision },
          WebhookService.name,
        );
      } else {
        // AC6: unknown or already-resolved ID — warn (not log)
        this.logger.warn(
          { event: 'approval.not_found', jid: msg.senderJid, decision },
          WebhookService.name,
        );
      }
      return null;
    }

    // Idempotency gate (D10) — atomic claim of `seen` state; redeliveries are
    // recognized as duplicates here and produce no second enqueue (AC2).
    const isNew = await this.idempotencyService.isNewMessage(msg.providerMsgId);
    if (!isNew) {
      // Standard fields only — never log message body or secrets (NFR-6)
      this.logger.warn(
        {
          event: 'webhook.duplicate',
          jid: msg.senderJid,
          projectId: DEFAULT_PROJECT_ID,
          providerMsgId: msg.providerMsgId,
        },
        WebhookService.name,
      );
      return null;
    }

    // Enqueue onto the execution queue (D4/D5 seam). jobId is defense-in-depth;
    // the Redis idemp: claim above is the AC-mandated, tested dedup mechanism.
    // F9 fix: compensating rollback on failure so the provider's retry can re-claim.
    try {
      await this.executionQueue.add(
        PROCESS_INBOUND_JOB_NAME,
        { message: msg, projectId: DEFAULT_PROJECT_ID },
        { jobId: msg.providerMsgId },
      );
    } catch (err) {
      await this.idempotencyService.rollbackSeen(msg.providerMsgId);
      throw err;
    }

    // Standard fields only — never log message body, pushName, or secrets (NFR-6)
    this.logger.log(
      {
        event: 'webhook.inbound',
        jid: msg.senderJid,
        projectId: DEFAULT_PROJECT_ID,
        providerMsgId: msg.providerMsgId,
      },
      WebhookService.name,
    );

    return msg;
  }
}
