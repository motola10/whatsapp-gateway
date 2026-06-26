import {
  classifyJid,
  isDmJid,
  isGroupJid,
  isLidJid,
  normalizeJid,
} from './jid.util';

describe('jid.util', () => {
  // Addresses from real 1.4 fixtures (sanitized)
  const LID_JID = '100000000000001@lid';
  const PHONE_JID = '15550001111@s.whatsapp.net';
  const GROUP_JID = '120363000000000001@g.us';
  const MALFORMED = 'no-at-sign';
  const EMPTY = '';

  describe('isGroupJid', () => {
    it('returns true for @g.us', () =>
      expect(isGroupJid(GROUP_JID)).toBe(true));
    it('returns false for @s.whatsapp.net', () =>
      expect(isGroupJid(PHONE_JID)).toBe(false));
    it('returns false for @lid', () => expect(isGroupJid(LID_JID)).toBe(false));
    it('returns false for malformed', () =>
      expect(isGroupJid(MALFORMED)).toBe(false));
    it('returns false for empty string', () =>
      expect(isGroupJid(EMPTY)).toBe(false));
  });

  describe('isLidJid', () => {
    it('returns true for @lid', () => expect(isLidJid(LID_JID)).toBe(true));
    it('returns false for @s.whatsapp.net', () =>
      expect(isLidJid(PHONE_JID)).toBe(false));
    it('returns false for @g.us', () =>
      expect(isLidJid(GROUP_JID)).toBe(false));
    it('returns false for malformed', () =>
      expect(isLidJid(MALFORMED)).toBe(false));
  });

  describe('isDmJid — LID is a DM-class sender (critical 1.4 finding)', () => {
    it('returns true for @s.whatsapp.net', () =>
      expect(isDmJid(PHONE_JID)).toBe(true));
    it('returns true for @lid (🚩 LID is DM-class)', () =>
      expect(isDmJid(LID_JID)).toBe(true));
    it('returns false for @g.us', () => expect(isDmJid(GROUP_JID)).toBe(false));
    it('returns false for malformed', () =>
      expect(isDmJid(MALFORMED)).toBe(false));
    it('returns false for empty string', () =>
      expect(isDmJid(EMPTY)).toBe(false));
  });

  describe('classifyJid', () => {
    it('classifies @s.whatsapp.net as dm', () =>
      expect(classifyJid(PHONE_JID)).toBe('dm'));
    it('classifies @lid as dm (DM-class direct sender)', () =>
      expect(classifyJid(LID_JID)).toBe('dm'));
    it('classifies @g.us as group', () =>
      expect(classifyJid(GROUP_JID)).toBe('group'));
    it('classifies unknown as dm (deny-by-default — not a group)', () =>
      expect(classifyJid(MALFORMED)).toBe('dm'));
  });

  describe('normalizeJid', () => {
    it('trims whitespace only', () =>
      expect(normalizeJid('  15550001111@s.whatsapp.net  ')).toBe(
        '15550001111@s.whatsapp.net',
      ));
    it('does not lowercase (jids are opaque)', () =>
      expect(normalizeJid('ABC@lid')).toBe('ABC@lid'));
    it('does not strip suffix', () =>
      expect(normalizeJid(LID_JID)).toBe(LID_JID));
  });
});
