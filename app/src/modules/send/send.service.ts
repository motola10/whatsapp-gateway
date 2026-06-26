import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { AppConfig } from '../../config/configuration';
import { RecipientResolverService } from '../authorization/recipient-resolver.service';
import { OutboundService } from '../queue/outbound.service';
import { DEFAULT_PROJECT_ID } from '../queue/queue.constants';

@Injectable()
export class SendService {
  private readonly logger = new Logger(SendService.name);

  constructor(
    private readonly resolver: RecipientResolverService,
    private readonly outbound: OutboundService,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  async execute(recipient: string, text: string): Promise<string | null> {
    const jid = this.resolver.resolve(recipient);
    if (jid === null) return null;

    const instance = this.config.get('evolutionInstanceName', { infer: true });
    await this.outbound.enqueueProactiveSend(
      jid,
      text,
      instance,
      DEFAULT_PROJECT_ID,
    );
    // NFR-6: never log recipient, jid, or text
    this.logger.log(
      { event: 'send.commanded.enqueued', projectId: DEFAULT_PROJECT_ID },
      SendService.name,
    );
    return jid;
  }
}
