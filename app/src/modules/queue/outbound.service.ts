import { Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';

import { OUTBOUND_QUEUE, SEND_MESSAGE_JOB_NAME } from './queue.constants';
import { SendMessageJob } from './send-message.job';

/**
 * Single enqueue path for outbound reply jobs (AC5).
 * NFR-6: never log jid or text — log event, instance, projectId only.
 */
@Injectable()
export class OutboundService {
  private readonly logger = new Logger(OutboundService.name);

  constructor(
    @InjectQueue(OUTBOUND_QUEUE)
    private readonly outboundQueue: Queue<SendMessageJob>,
  ) {}

  async enqueueReply(
    jid: string,
    text: string,
    instance: string,
    projectId: string,
  ): Promise<void> {
    await this.outboundQueue.add(
      SEND_MESSAGE_JOB_NAME,
      { jid, text, instance, projectId },
      {
        priority: 1,
        attempts: 3,
        backoff: { type: 'exponential', delay: 1000 },
      },
    );
    // NFR-6: log event, instance, projectId — never jid or text
    this.logger.log(
      { event: 'outbound.enqueued', instance, projectId },
      OutboundService.name,
    );
  }

  async enqueueProactiveSend(
    jid: string,
    text: string,
    instance: string,
    projectId: string,
  ): Promise<void> {
    await this.outboundQueue.add(
      SEND_MESSAGE_JOB_NAME,
      { jid, text, instance, projectId },
      {
        priority: 10,
        attempts: 3,
        backoff: { type: 'exponential', delay: 1000 },
      },
    );
    // NFR-6: log event, instance, projectId — never jid or text
    this.logger.log(
      { event: 'outbound.proactive.enqueued', instance, projectId },
      OutboundService.name,
    );
  }
}
