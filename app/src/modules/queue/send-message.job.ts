/**
 * Typed payload for the `send-message` job on the `outbound` queue.
 *
 * NFR-6: `text` MUST NOT be logged by the consumer (OutboundProcessor).
 */
export interface SendMessageJob {
  jid: string;
  text: string;
  instance: string;
  projectId: string;
}
