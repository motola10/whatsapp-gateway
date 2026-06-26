import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import type Redis from 'ioredis';

import type { AppConfig } from '../../config/configuration';
import { REDIS_CLIENT } from '../../common/redis/redis.constants';
import { MESSAGING_PROVIDER } from '../messaging/messaging.provider.port';
import type { MessagingProvider } from '../messaging/messaging.provider.port';

interface ApprovalRecord {
  state: 'pending' | 'approved' | 'denied';
  approvalId: string;
  jid: string;
  toolName: string;
}

/**
 * Interactive tool-approval round-trip service (D8, AR-APPROVAL).
 * Persists `approval:{approvalId}` in Redis with a TTL, sends an approval
 * prompt to the operator over WhatsApp, then polls Redis until the operator
 * responds or the TTL expires.
 *
 * NFR-6: logs contain only { event, jid, toolName } — never input contents.
 */
@Injectable()
export class ApprovalService {
  private readonly logger = new Logger(ApprovalService.name);

  private static readonly POLL_INTERVAL_MS = 500;

  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    @Inject(MESSAGING_PROVIDER) private readonly messaging: MessagingProvider,
    private readonly configService: ConfigService<AppConfig, true>,
  ) {}

  async requestApproval(
    jid: string,
    instance: string,
    toolName: string,
    input: Record<string, unknown>,
  ): Promise<'approved' | 'denied' | 'timeout'> {
    const approvalId = randomUUID();
    const timeoutSeconds = this.configService.get('approvalTimeoutSeconds', {
      infer: true,
    });

    const record: ApprovalRecord = {
      state: 'pending',
      approvalId,
      jid,
      toolName,
    };
    await this.redis.set(
      `approval:${approvalId}`,
      JSON.stringify(record),
      'EX',
      timeoutSeconds,
    );
    this.logger.log(
      { event: 'approval.requested', jid, toolName },
      ApprovalService.name,
    );

    await this.messaging.sendText(
      jid,
      this.formatPrompt(toolName, input, approvalId, timeoutSeconds),
      instance,
    );

    const maxPolls = Math.ceil(
      (timeoutSeconds * 1000) / ApprovalService.POLL_INTERVAL_MS,
    );
    for (let i = 0; i < maxPolls; i++) {
      await new Promise<void>((resolve) =>
        setTimeout(resolve, ApprovalService.POLL_INTERVAL_MS),
      );
      const raw = await this.redis.get(`approval:${approvalId}`);
      if (!raw) {
        this.logger.warn(
          { event: 'approval.timeout', jid, toolName },
          ApprovalService.name,
        );
        return 'timeout';
      }
      let current: ApprovalRecord;
      try {
        current = JSON.parse(raw) as ApprovalRecord;
      } catch {
        this.logger.warn(
          { event: 'approval.record.corrupt', jid, toolName },
          ApprovalService.name,
        );
        return 'timeout';
      }
      if (current.state !== 'pending') {
        this.logger.log(
          {
            event: 'approval.resolved',
            jid,
            toolName,
            decision: current.state,
          },
          ApprovalService.name,
        );
        return current.state;
      }
    }
    this.logger.warn(
      { event: 'approval.timeout', jid, toolName },
      ApprovalService.name,
    );
    return 'timeout';
  }

  async resolveApproval(
    approvalId: string,
    decision: 'approved' | 'denied',
    resolverJid: string,
  ): Promise<boolean> {
    const raw = await this.redis.get(`approval:${approvalId}`);
    if (!raw) return false;

    let record: ApprovalRecord;
    try {
      record = JSON.parse(raw) as ApprovalRecord;
    } catch {
      // Corrupt Redis value — treat as not found (mirrors readRoute pattern in adapter)
      this.logger.warn(
        { event: 'approval.record.corrupt', approvalId },
        ApprovalService.name,
      );
      return false;
    }
    if (record.jid !== resolverJid) return false; // AC7: only requester can resolve
    if (record.state !== 'pending') return false; // already resolved — idempotent no-op

    const timeoutSeconds = this.configService.get('approvalTimeoutSeconds', {
      infer: true,
    });
    const updated: ApprovalRecord = { ...record, state: decision };
    // Re-set with EX to refresh TTL so the polling loop (may not have read yet) still sees the key
    await this.redis.set(
      `approval:${approvalId}`,
      JSON.stringify(updated),
      'EX',
      timeoutSeconds,
    );
    return true;
  }

  private formatPrompt(
    toolName: string,
    input: Record<string, unknown>,
    approvalId: string,
    timeoutSeconds: number,
  ): string {
    const filePath =
      typeof input['file_path'] === 'string'
        ? input['file_path']
        : typeof input['path'] === 'string'
          ? input['path']
          : '(no path)';
    const mins = Math.ceil(timeoutSeconds / 60);
    return [
      '🔐 Approval required',
      `Tool: ${toolName}`,
      `File: ${filePath}`,
      `/approve ${approvalId} → allow`,
      `/deny ${approvalId} → reject`,
      `Expires in ${mins} min`,
    ].join('\n');
  }
}
