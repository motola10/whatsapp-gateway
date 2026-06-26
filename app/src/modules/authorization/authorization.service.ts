import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { AppConfig } from '../../config/configuration';

/**
 * Allowlist gate (D6/FR-1) — the single choke point before the queue (D3).
 * Reads the operator-configured allowlist once at startup; pure O(1) lookup.
 * Keying is verbatim on the raw jid string (including @lid — Story 1.6 decision).
 */
@Injectable()
export class AuthorizationService {
  private readonly allowed: ReadonlySet<string>;
  private readonly allowedGroups: ReadonlySet<string>;
  private readonly gatewayOwnJid: string;

  constructor(configService: ConfigService<AppConfig, true>) {
    const jids = configService.get('allowedJids', { infer: true });
    this.allowed = new Set(jids);
    const groupJids = configService.get('allowedGroupJids', { infer: true });
    this.allowedGroups = new Set(groupJids);
    this.gatewayOwnJid = configService.get('gatewayOwnJid', { infer: true });
  }

  isAllowed(jid: string): boolean {
    return this.allowed.has(jid);
  }

  isGroupAllowed(jid: string): boolean {
    return this.allowedGroups.has(jid);
  }

  isMentioned(mentionedJids: string[] | undefined): boolean {
    if (this.gatewayOwnJid === '' || !mentionedJids?.length) {
      return false;
    }
    return mentionedJids.includes(this.gatewayOwnJid);
  }
}
