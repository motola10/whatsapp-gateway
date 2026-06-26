import { Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';

import { OperatorHealthService } from '../../common/health/operator-health.service';
import { OUTBOUND_QUEUE } from '../queue/queue.constants';

@Injectable()
export class ConnectionStateService {
  private readonly logger = new Logger(ConnectionStateService.name);

  constructor(
    private readonly operatorHealthService: OperatorHealthService,
    @InjectQueue(OUTBOUND_QUEUE) private readonly outboundQueue: Queue,
  ) {}

  async handleConnectionUpdate(state: string | undefined): Promise<void> {
    if (!state) {
      this.logger.warn({ event: 'wa.link.state_missing' });
      return;
    }

    if (state === 'open') {
      this.operatorHealthService.clearDegraded('wa_link_down');
      if (this.operatorHealthService.getState().healthy) {
        await this.resumeQueue();
      }
      this.logger.log({ event: 'wa.link.up' });
    } else {
      this.operatorHealthService.markDegraded('wa_link_down');
      await this.pauseQueue();
      this.logger.warn({ event: 'wa.link.down', state });
    }
  }

  private async pauseQueue(): Promise<void> {
    try {
      await this.outboundQueue.pause();
    } catch (err) {
      this.logger.warn({
        event: 'wa.link.queue_pause_failed',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private async resumeQueue(): Promise<void> {
    try {
      await this.outboundQueue.resume();
    } catch (err) {
      this.logger.warn({
        event: 'wa.link.queue_resume_failed',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}
