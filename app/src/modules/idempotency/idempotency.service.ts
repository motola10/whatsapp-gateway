import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { AppConfig } from '../../config/configuration';
import { IdempotencyRepository } from './idempotency.repository';

@Injectable()
export class IdempotencyService {
  private readonly ttlSeconds: number;

  constructor(
    private readonly repository: IdempotencyRepository,
    configService: ConfigService<AppConfig, true>,
  ) {
    this.ttlSeconds = configService.get('idempotencyTtlSeconds', {
      infer: true,
    });
  }

  /**
   * Returns true if providerMsgId has not been seen before (claims `seen`);
   * false if it's a redelivery/duplicate (AC2 — mandatory single-effect).
   */
  async isNewMessage(providerMsgId: string): Promise<boolean> {
    return this.repository.markSeenIfNew(providerMsgId, this.ttlSeconds);
  }

  /**
   * Compensating rollback: removes the `seen` claim so the next WhatsApp provider
   * redelivery can re-claim providerMsgId cleanly.
   * Only call when queue.add() throws after isNewMessage() returned true.
   */
  async rollbackSeen(providerMsgId: string): Promise<void> {
    await this.repository.deleteSeen(providerMsgId);
  }

  async markProcessing(providerMsgId: string): Promise<void> {
    await this.repository.markProcessing(providerMsgId, this.ttlSeconds);
  }

  async markDone(providerMsgId: string): Promise<void> {
    await this.repository.markDone(providerMsgId, this.ttlSeconds);
  }
}
