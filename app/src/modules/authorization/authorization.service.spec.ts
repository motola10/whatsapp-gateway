import { ConfigService } from '@nestjs/config';

import { AppConfig } from '../../config/configuration';
import { AuthorizationService } from './authorization.service';

function buildService(
  jids: string[] | undefined,
  groupJids: string[] | undefined = [],
  gatewayOwnJid = '',
): AuthorizationService {
  const configService = {
    get: jest.fn().mockImplementation((key: string) => {
      if (key === 'allowedGroupJids') return groupJids;
      if (key === 'gatewayOwnJid') return gatewayOwnJid;
      return jids;
    }),
  } as unknown as ConfigService<AppConfig, true>;
  return new AuthorizationService(configService);
}

describe('AuthorizationService', () => {
  describe('isAllowed', () => {
    it('returns true for an explicitly allowlisted @lid jid (verbatim match)', () => {
      const svc = buildService(['100000000000001@lid']);
      expect(svc.isAllowed('100000000000001@lid')).toBe(true);
    });

    it('returns false for a jid not in the allowlist', () => {
      const svc = buildService(['100000000000001@lid']);
      expect(svc.isAllowed('99999@s.whatsapp.net')).toBe(false);
    });

    it('@lid must match verbatim — phone variant is denied if only @lid is listed', () => {
      const svc = buildService(['100000000000001@lid']);
      // Same number but different suffix — must NOT pass
      expect(svc.isAllowed('100000000000001@s.whatsapp.net')).toBe(false);
    });

    it('returns false for any jid when allowlist is empty (deny-all default)', () => {
      const svc = buildService([]);
      expect(svc.isAllowed('100000000000001@lid')).toBe(false);
    });

    it('allows each jid when multiple entries are in the list', () => {
      const svc = buildService([
        '100000000000001@lid',
        '15550001111@s.whatsapp.net',
      ]);
      expect(svc.isAllowed('100000000000001@lid')).toBe(true);
      expect(svc.isAllowed('15550001111@s.whatsapp.net')).toBe(true);
    });

    it('denies a jid not in the multi-entry list', () => {
      const svc = buildService([
        '100000000000001@lid',
        '15550001111@s.whatsapp.net',
      ]);
      expect(svc.isAllowed('99999@g.us')).toBe(false);
    });

    // S1: empty-string jid cannot bypass the gate (security invariant)
    it('denies empty-string jid — cannot bypass via empty input (S1)', () => {
      const svc = buildService(['100000000000001@lid']);
      expect(svc.isAllowed('')).toBe(false);
    });

    // S2: matching is case-sensitive — @LID must not pass when @lid is listed (verbatim contract)
    it('denies case-variant jid — @LID does not match @lid (S2)', () => {
      const svc = buildService(['100000000000001@lid']);
      // verbatim case-sensitive match — no case-folding allowed on the security gate
      expect(svc.isAllowed('100000000000001@LID')).toBe(false);
    });

    // S3: deny-by-default when config key is absent (new Set(undefined) = empty set)
    it('denies all jids when allowedJids config key is missing/undefined (S3)', () => {
      const svc = buildService(undefined);
      expect(svc.isAllowed('100000000000001@lid')).toBe(false);
    });
  });

  describe('isGroupAllowed', () => {
    it('returns true for an explicitly allowlisted group jid (verbatim match)', () => {
      const svc = buildService([], ['120363000000000001@g.us']);
      expect(svc.isGroupAllowed('120363000000000001@g.us')).toBe(true);
    });

    it('returns false for a group jid not in the allowlist', () => {
      const svc = buildService([], ['120363000000000001@g.us']);
      expect(svc.isGroupAllowed('999999999999999999@g.us')).toBe(false);
    });

    it('returns false for any group jid when allowlist is empty (deny-all default)', () => {
      const svc = buildService([], []);
      expect(svc.isGroupAllowed('120363000000000001@g.us')).toBe(false);
    });

    it('allows each group jid when multiple entries are in the list', () => {
      const svc = buildService(
        [],
        ['120363000000000001@g.us', '120363000000000002@g.us'],
      );
      expect(svc.isGroupAllowed('120363000000000001@g.us')).toBe(true);
      expect(svc.isGroupAllowed('120363000000000002@g.us')).toBe(true);
    });

    it('denies a group jid not in the multi-entry list', () => {
      const svc = buildService(
        [],
        ['120363000000000001@g.us', '120363000000000002@g.us'],
      );
      expect(svc.isGroupAllowed('120363000000000003@g.us')).toBe(false);
    });

    // S1: empty-string jid cannot bypass the gate (security invariant)
    it('denies empty-string jid — cannot bypass via empty input (S1)', () => {
      const svc = buildService([], ['120363000000000001@g.us']);
      expect(svc.isGroupAllowed('')).toBe(false);
    });

    // S2: matching is case-sensitive — verbatim contract, no case-folding
    it('denies case-variant jid — case-sensitive verbatim match (S2)', () => {
      const svc = buildService([], ['120363000000000001@g.us']);
      expect(svc.isGroupAllowed('120363000000000001@G.US')).toBe(false);
    });

    // S3: deny-by-default when config key is absent (new Set(undefined) = empty set)
    it('denies all group jids when allowedGroupJids config key is missing/undefined (S3)', () => {
      const svc = buildService([], undefined);
      expect(svc.isGroupAllowed('120363000000000001@g.us')).toBe(false);
    });
  });

  describe('isMentioned', () => {
    it('own jid present in mentionedJid → true', () => {
      const svc = buildService([], [], '100000000000099@lid');
      expect(svc.isMentioned(['100000000000099@lid'])).toBe(true);
    });

    it('own jid present but not in mentionedJid list → false', () => {
      const svc = buildService([], [], '100000000000099@lid');
      expect(svc.isMentioned(['100000000000002@lid'])).toBe(false);
    });

    it('own jid present but mentionedJid is undefined → false', () => {
      const svc = buildService([], [], '100000000000099@lid');
      expect(svc.isMentioned(undefined)).toBe(false);
    });

    it('own jid present but mentionedJid is empty → false', () => {
      const svc = buildService([], [], '100000000000099@lid');
      expect(svc.isMentioned([])).toBe(false);
    });

    it('own jid unset (empty string) → false even if mentionedJid contains anything (mention-gating inert)', () => {
      const svc = buildService([], [], '');
      expect(svc.isMentioned(['100000000000099@lid'])).toBe(false);
    });
  });
});
