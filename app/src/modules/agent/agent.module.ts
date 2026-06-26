import { Logger, Module } from '@nestjs/common';

import { RedisModule } from '../../common/redis/redis.module';
import { MessagingModule } from '../messaging/messaging.module';
import { ClaudeAgentAdapter, AGENT_SDK_QUERY } from './claude-agent.adapter';
import { AGENT_SESSION } from './agent-session.port';
import { ApprovalService } from './approval.service';

/**
 * AgentModule — provides the `AGENT_SESSION` port backed by `ClaudeAgentAdapter`.
 * The SDK is loaded at runtime via an async factory (dynamic import) so that
 * the ESM-only `@anthropic-ai/claude-agent-sdk` works in a CJS Jest environment
 * and in Node.js 22+ production. ConfigModule is global — no import needed here.
 * MessagingModule is imported to provide MESSAGING_PROVIDER for ApprovalService (D8).
 */
@Module({
  imports: [RedisModule, MessagingModule],
  providers: [
    {
      provide: AGENT_SDK_QUERY,
      useFactory: async () => {
        const sdk = await import('@anthropic-ai/claude-agent-sdk');
        return sdk.query;
      },
    },
    { provide: AGENT_SESSION, useClass: ClaudeAgentAdapter },
    { provide: Logger, useValue: new Logger(ClaudeAgentAdapter.name) },
    ApprovalService,
  ],
  exports: [AGENT_SESSION, ApprovalService],
})
export class AgentModule {}
