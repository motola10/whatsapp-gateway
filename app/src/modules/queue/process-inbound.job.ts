import { InboundMessage } from '../../domain/types';

/**
 * Typed payload for the `process-inbound` job on the `execution` queue.
 * The consumer (Epic 2's inbound.processor.ts) is not built yet.
 *
 * NFR-6: message.text and message.pushName MUST NOT appear in processor logs.
 * Log only message.providerMsgId and message.senderJid.
 */
export interface ProcessInboundJob {
  message: InboundMessage;
  projectId: string;
}
