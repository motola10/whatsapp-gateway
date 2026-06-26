/**
 * Internal domain types for the WhatsApp gateway.
 * These types are the authoritative internal representation — never let
 * WhatsApp API wire shapes (or any adapter shapes) leak past this boundary (D1).
 */

export interface InboundMessage {
  instance: string;
  senderJid: string; // data.key.remoteJid, carried VERBATIM (may be @lid / @s.whatsapp.net / @g.us)
  chatType: 'dm' | 'group'; // from classifyJid(); @g.us → group, else → dm (covers @lid)
  groupJid?: string; // data.key.remoteJid for group messages only; absent for DMs (Story 4.1)
  providerMsgId: string; // data.key.id — idempotency key (Story 1.7, D10)
  fromMe: boolean; // data.key.fromMe; inbound messages have fromMe: false
  /**
   * data.pushName — contact display name. BullMQ-transient: stored ephemerally
   * in the job payload (TTL-bound, auto-removed by BullMQ after completion).
   * MUST NOT appear in structured logs (NFR-6). Never use as an identity — use
   * senderJid for authorization decisions.
   */
  pushName?: string;
  text: string; // extracted by messageType (conversation → data.message.conversation)
  /**
   * Unix seconds. Set to wall-clock ingest time (Math.floor(Date.now()/1000))
   * when the provider does not provide messageTimestamp — never 0 (epoch-1970).
   */
  timestamp: number;
}
