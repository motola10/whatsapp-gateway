/**
 * Pure jid classification utilities. The ONLY place jid normalization and
 * DM/group classification happen (domain vocabulary rule).
 *
 * 🚩 1.4 spike finding: real senders arrive as `…@lid` (WhatsApp Linked ID),
 * not `…@s.whatsapp.net`. A LID is a DM-class direct sender — isDmJid must
 * return true for it. classifyJid: @g.us → group, everything else → dm.
 * The allowlist-keying decision (lid vs phone) is deferred to Story 1.6.
 */

export function isGroupJid(jid: string): boolean {
  return jid.endsWith('@g.us');
}

export function isLidJid(jid: string): boolean {
  return jid.endsWith('@lid');
}

/** True for @s.whatsapp.net AND @lid — both are DM-class direct senders. */
export function isDmJid(jid: string): boolean {
  return jid.endsWith('@s.whatsapp.net') || jid.endsWith('@lid');
}

/** @g.us → 'group', everything else (including @lid) → 'dm'. */
export function classifyJid(jid: string): 'dm' | 'group' {
  return isGroupJid(jid) ? 'group' : 'dm';
}

/**
 * Trim only. jids are opaque — do NOT lowercase or strip the suffix.
 * Reserved for Story 1.6 (allowlist keying) — no call sites yet.
 */
export function normalizeJid(jid: string): string {
  return jid.trim();
}

/**
 * Convert an E.164 number to a WhatsApp DM jid.
 * ponytail: strips leading '+' only; caller has already validated /^\+\d+$/
 */
export function e164ToJid(e164: string): string {
  return `${e164.slice(1)}@s.whatsapp.net`;
}
