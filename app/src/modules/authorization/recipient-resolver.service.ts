import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { AppConfig } from '../../config/configuration';
import { e164ToJid, isGroupJid, normalizeJid } from '../messaging/jid.util';
import { AuthorizationService } from './authorization.service';

const E164_RE = /^\+\d+$/;

/**
 * Resolves a proactive-send target (label, raw jid, or E.164 number) to a
 * canonical jid, hard-restricted to the Allowlist (FR-8/FR-9, Q6).
 * Returns null for any target that cannot be resolved or is not allowlisted.
 */
@Injectable()
export class RecipientResolverService {
  private readonly aliases: ReadonlyMap<string, string>;

  constructor(
    configService: ConfigService<AppConfig, true>,
    private readonly authz: AuthorizationService,
  ) {
    const raw = configService.get('recipientAliases', { infer: true });
    this.aliases = new Map(Object.entries(raw));
  }

  resolve(target: string): string | null {
    if (typeof target !== 'string') return null;
    const trimmed = target.trim();
    let candidate = this.aliases.get(trimmed);

    if (!candidate) {
      if (trimmed.includes('@')) {
        candidate = normalizeJid(trimmed);
      } else if (E164_RE.test(trimmed)) {
        candidate = e164ToJid(trimmed);
      } else {
        return null;
      }
    }

    const allowed = isGroupJid(candidate)
      ? this.authz.isGroupAllowed(candidate)
      : this.authz.isAllowed(candidate);
    return allowed ? candidate : null;
  }
}
