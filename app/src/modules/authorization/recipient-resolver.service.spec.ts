import { ConfigService } from '@nestjs/config';

import { AppConfig } from '../../config/configuration';
import { AuthorizationService } from './authorization.service';
import { RecipientResolverService } from './recipient-resolver.service';

const DM_JID = '15551234567@s.whatsapp.net';
const GROUP_JID = '120363000000000001@g.us';

function buildService(
  aliases: Record<string, string>,
  isAllowedFn: jest.Mock<boolean, [string]>,
  isGroupAllowedFn: jest.Mock<boolean, [string]>,
): RecipientResolverService {
  const configService = {
    get: jest.fn().mockImplementation((key: string) => {
      if (key === 'recipientAliases') return aliases;
      return undefined;
    }),
  } as unknown as ConfigService<AppConfig, true>;

  const authz = {
    isAllowed: isAllowedFn,
    isGroupAllowed: isGroupAllowedFn,
  } as unknown as AuthorizationService;

  return new RecipientResolverService(configService, authz);
}

describe('RecipientResolverService', () => {
  let allowed: jest.Mock<boolean, [string]>;
  let groupAllowed: jest.Mock<boolean, [string]>;

  beforeEach(() => {
    allowed = jest.fn<boolean, [string]>().mockReturnValue(false);
    groupAllowed = jest.fn<boolean, [string]>().mockReturnValue(false);
  });

  // AC1 — label in alias map, jid allowlisted → returns jid
  it('AC1: resolves label to allowlisted jid', () => {
    allowed.mockReturnValue(true);
    const svc = buildService({ alice: DM_JID }, allowed, groupAllowed);
    expect(svc.resolve('alice')).toBe(DM_JID);
  });

  // AC2 — label in alias map, jid NOT allowlisted → null
  it('AC2: returns null when alias jid is not on allowlist', () => {
    allowed.mockReturnValue(false);
    const svc = buildService({ alice: DM_JID }, allowed, groupAllowed);
    expect(svc.resolve('alice')).toBeNull();
  });

  // AC3 — raw DM jid, allowlisted → returns jid
  it('AC3: resolves raw DM jid when allowlisted', () => {
    allowed.mockReturnValue(true);
    const svc = buildService({}, allowed, groupAllowed);
    expect(svc.resolve(DM_JID)).toBe(DM_JID);
  });

  // AC4 — raw DM jid, not allowlisted → null
  it('AC4: returns null for raw DM jid not on allowlist', () => {
    allowed.mockReturnValue(false);
    const svc = buildService({}, allowed, groupAllowed);
    expect(svc.resolve(DM_JID)).toBeNull();
  });

  // AC3/AC4 variant — raw group jid routes through isGroupAllowed
  it('AC3 group: resolves raw group jid via isGroupAllowed', () => {
    groupAllowed.mockReturnValue(true);
    const svc = buildService({}, allowed, groupAllowed);
    expect(svc.resolve(GROUP_JID)).toBe(GROUP_JID);
    expect(groupAllowed).toHaveBeenCalledWith(GROUP_JID);
    expect(allowed).not.toHaveBeenCalled();
  });

  it('AC4 group: returns null for raw group jid not on group allowlist', () => {
    groupAllowed.mockReturnValue(false);
    const svc = buildService({}, allowed, groupAllowed);
    expect(svc.resolve(GROUP_JID)).toBeNull();
  });

  // AC5 — E.164 normalized and allowlist-checked
  it('AC5: normalizes E.164 to jid and returns it when allowlisted', () => {
    allowed.mockReturnValue(true);
    const svc = buildService({}, allowed, groupAllowed);
    expect(svc.resolve('+15551234567')).toBe(DM_JID);
    expect(allowed).toHaveBeenCalledWith(DM_JID);
  });

  it('AC5 refused: returns null when E.164-derived jid is not allowlisted', () => {
    allowed.mockReturnValue(false);
    const svc = buildService({}, allowed, groupAllowed);
    expect(svc.resolve('+15551234567')).toBeNull();
  });

  // AC6 — unresolvable target → null
  it('AC6: returns null for garbage string (no @, not E.164, no alias)', () => {
    const svc = buildService({}, allowed, groupAllowed);
    expect(svc.resolve('not-a-jid')).toBeNull();
    expect(allowed).not.toHaveBeenCalled();
  });

  // AC7 — empty alias map, raw jid still works
  it('AC7: empty alias map does not crash; raw jid path still resolves', () => {
    allowed.mockReturnValue(true);
    const svc = buildService({}, allowed, groupAllowed);
    expect(svc.resolve(DM_JID)).toBe(DM_JID);
  });

  // AC7 variant — empty alias map, label falls through to null
  it('AC7: unknown label returns null when alias map is empty', () => {
    const svc = buildService({}, allowed, groupAllowed);
    expect(svc.resolve('unknown-label')).toBeNull();
  });

  // Trim — leading/trailing whitespace on target is stripped
  it('trims whitespace from target before resolution', () => {
    allowed.mockReturnValue(true);
    const svc = buildService({}, allowed, groupAllowed);
    expect(svc.resolve(`  ${DM_JID}  `)).toBe(DM_JID);
  });

  // AC6 (5.2) — runtime type guard: non-string input returns null instead of throwing TypeError
  it('AC6: returns null for non-string input (typeof guard)', () => {
    const svc = buildService({}, allowed, groupAllowed);
    expect(svc.resolve(42 as unknown as string)).toBeNull();
    expect(allowed).not.toHaveBeenCalled();
  });
});
