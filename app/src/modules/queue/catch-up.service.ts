import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectQueue } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';

import type { AppConfig } from '../../config/configuration';
import { IdempotencyService } from '../idempotency/idempotency.service';
import {
  DEFAULT_PROJECT_ID,
  EXECUTION_QUEUE,
  PROCESS_INBOUND_JOB_NAME,
} from './queue.constants';
import type { ProcessInboundJob } from './process-inbound.job';

// ponytail: fixed 10-min window; make configurable if missed-event window varies
const CATCH_UP_WINDOW_S = 10 * 60;
const CATCH_UP_LIMIT = 50;

interface WhatsAppMsg {
  key?: {
    id?: string;
    remoteJid?: string;
    fromMe?: boolean;
    participant?: string;
  };
  pushName?: string;
  message?: { conversation?: string };
  contextInfo?: { mentionedJid?: string[] };
  messageTimestamp?: number;
}

@Injectable()
export class CatchUpService implements OnApplicationBootstrap {
  private readonly logger = new Logger(CatchUpService.name);

  constructor(
    private readonly config: ConfigService<AppConfig, true>,
    private readonly idempotency: IdempotencyService,
    @InjectQueue(EXECUTION_QUEUE)
    private readonly queue: Queue<ProcessInboundJob>,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    const { apiUrl, apiKey } = this.config.get('whatsapp', { infer: true });
    const allowedGroupJids = this.config.get('allowedGroupJids', {
      infer: true,
    });
    const ownJid = this.config.get('gatewayOwnJid', { infer: true });

    if (!allowedGroupJids.length || !ownJid) return;

    // Discover open instances dynamically — no new env var needed
    let instances: string[] = [];
    try {
      const res = await fetch(`${apiUrl}/instance/fetchInstances`, {
        headers: { apikey: apiKey },
      });
      // fetch does not reject on 4xx/5xx — a bad apikey would otherwise parse
      // as a non-array body and either crash .filter or silently find nothing.
      if (!res.ok) throw new Error(`fetchInstances HTTP ${res.status}`);
      const data = (await res.json()) as Array<{
        name?: string;
        connectionStatus?: string;
      }>;
      instances = data
        .filter((i) => i.connectionStatus === 'open' && i.name)
        .map((i) => i.name as string);
    } catch (err) {
      this.logger.warn({
        event: 'catchup.instances_failed',
        error: String(err),
      });
      return;
    }

    if (!instances.length) return;

    const sinceTs = Math.floor(Date.now() / 1000) - CATCH_UP_WINDOW_S;
    let enqueued = 0;

    for (const instance of instances) {
      for (const groupJid of allowedGroupJids) {
        try {
          const res = await fetch(`${apiUrl}/chat/findMessages/${instance}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', apikey: apiKey },
            body: JSON.stringify({
              where: { key: { remoteJid: groupJid }, fromMe: false },
              limit: CATCH_UP_LIMIT,
            }),
          });
          if (!res.ok) throw new Error(`findMessages HTTP ${res.status}`);
          const raw = (await res.json()) as {
            messages?: WhatsAppMsg[] | { records?: WhatsAppMsg[] };
          };
          const records: WhatsAppMsg[] = Array.isArray(raw.messages)
            ? raw.messages
            : ((raw.messages as { records?: WhatsAppMsg[] })?.records ?? []);

          for (const m of records) {
            if ((m.messageTimestamp ?? 0) < sinceTs) continue;
            if (m.key?.fromMe) continue;
            if (!m.contextInfo?.mentionedJid?.includes(ownJid)) continue;

            const providerMsgId = m.key?.id;
            const senderJid = m.key?.participant;
            if (!providerMsgId || !senderJid) continue;

            const isNew = await this.idempotency.isNewMessage(providerMsgId);
            if (!isNew) continue;

            try {
              await this.queue.add(
                PROCESS_INBOUND_JOB_NAME,
                {
                  message: {
                    instance,
                    senderJid,
                    chatType: 'group',
                    groupJid,
                    providerMsgId,
                    fromMe: false,
                    ...(m.pushName ? { pushName: m.pushName } : {}),
                    text: m.message?.conversation ?? '',
                    timestamp:
                      m.messageTimestamp ?? Math.floor(Date.now() / 1000),
                  },
                  projectId: DEFAULT_PROJECT_ID,
                },
                { jobId: providerMsgId },
              );
              enqueued++;
            } catch (err) {
              await this.idempotency.rollbackSeen(providerMsgId);
              throw err;
            }
          }
        } catch (err) {
          this.logger.warn({
            event: 'catchup.group_failed',
            groupJid,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }

    if (enqueued > 0) {
      this.logger.log({ event: 'catchup.done', enqueued });
    }
  }
}
