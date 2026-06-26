import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  ValidateNested,
} from 'class-validator';
// ValidateNested is used on `data` and `key` but intentionally NOT on `message`
// (see comment on WhatsAppEventDataDto.message for why).

export class WhatsAppKeyDto {
  @IsString()
  @IsNotEmpty()
  remoteJid!: string;

  @IsBoolean()
  fromMe!: boolean;

  @IsString()
  @IsNotEmpty()
  id!: string;

  // ── WhatsApp API v2.3.x additions ──────────────────────────────────────────────
  // From v2.3.0 the key carries WhatsApp LID-addressing metadata. With the global
  // ValidationPipe (forbidNonWhitelisted: true) these must be declared or the
  // whole payload 400s. We don't act on them yet — remoteJid already resolves to
  // the phone (@s.whatsapp.net) form for DMs, which is what we key/route on.
  // `remoteJidAlt` is the alternate addressing form (LID/phone counterpart);
  // `addressingMode` is "lid" | "pn"; `participant` is the group-sender jid ("" for DMs).
  @IsOptional()
  @IsString()
  remoteJidAlt?: string;

  @IsOptional()
  @IsString()
  participant?: string;

  // Phone-form counterpart to `participant` when addressingMode is "lid"
  // (Story 4.2 — present on real group fixtures; not acted on yet, same
  // not-yet-used rationale as `remoteJidAlt`).
  @IsOptional()
  @IsString()
  participantAlt?: string;

  @IsOptional()
  @IsString()
  addressingMode?: string;
}

/**
 * Models the `message` sub-object for `messages.upsert`.
 * NOT validated with @ValidateNested because the provider sends many extra
 * fields here (e.g. messageContextInfo) that we don't model — the route-scoped
 * pipe strips unknowns, and class-transformer transforms only declared fields.
 */
export class WhatsAppMessageContentDto {
  @IsOptional()
  @IsString()
  conversation?: string;
}

/**
 * Models `data.contextInfo` — a sibling of `data.message` (NOT nested inside
 * it; verified live, Story 4.2). NOT validated with @ValidateNested because
 * The provider sends extra sibling fields (`groupMentions`, `statusAttributions`)
 * we don't model — same rationale as `WhatsAppMessageContentDto` above.
 */
export class WhatsAppContextInfoDto {
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  mentionedJid?: string[];
}

/**
 * Covers the `data` object for both `messages.upsert` and `connection.update`.
 * All fields are optional so the single DTO tolerates both event shapes.
 * Extra fields per event type that aren't modelled here are declared below
 * to keep the global ValidationPipe (forbidNonWhitelisted: true) happy.
 */
export class WhatsAppEventDataDto {
  // ── messages.upsert ─────────────────────────────────────────────────────────

  @IsOptional()
  @ValidateNested()
  @Type(() => WhatsAppKeyDto)
  key?: WhatsAppKeyDto;

  @IsOptional()
  @IsString()
  pushName?: string;

  @IsOptional()
  @IsString()
  status?: string;

  // @ValidateNested intentionally absent — The provider sends extra sub-fields here
  // (e.g. messageContextInfo) that we don't model. @ValidateNested would cause
  // the global forbidNonWhitelisted pipe to 400 those fields. @Type still maps
  // `conversation` via class-transformer; nested properties are not recursively
  // validated against the whitelist.
  @IsOptional()
  @IsObject()
  @Type(() => WhatsAppMessageContentDto)
  message?: WhatsAppMessageContentDto;

  // Sibling of `message` (NOT nested under it — verified live, Story 4.2).
  // @ValidateNested intentionally absent — see WhatsAppContextInfoDto comment.
  @IsOptional()
  @IsObject()
  @Type(() => WhatsAppContextInfoDto)
  contextInfo?: WhatsAppContextInfoDto;

  @IsOptional()
  @IsString()
  messageType?: string;

  @IsOptional()
  @IsNumber()
  messageTimestamp?: number;

  @IsOptional()
  @IsString()
  instanceId?: string;

  @IsOptional()
  @IsString()
  source?: string;

  // ── connection.update ────────────────────────────────────────────────────────

  @IsOptional()
  @IsString()
  instance?: string;

  @IsOptional()
  @IsString()
  wuid?: string;

  // v2.3.7 connection.update "open" payload adds this between wuid and
  // profilePictureUrl (whatsapp-provider baileys.service.js
  // sendDataWebhook("connection.update", {...})). Stale 2026-06-15 fixture
  // predates it; undeclared field 400s under forbidNonWhitelisted: true.
  @IsOptional()
  @IsString()
  profileName?: string;

  @IsOptional()
  @IsString()
  profilePictureUrl?: string | null;

  @IsOptional()
  @IsString()
  state?: string;

  @IsOptional()
  @IsNumber()
  statusReason?: number;
}

/**
 * Envelope DTO for all WhatsApp API provider webhook events.
 *
 * Design note — ValidationPipe tension:
 * The global ValidationPipe uses forbidNonWhitelisted: true, which would 400
 * any provider payload that carries extra envelope fields (apikey, sender,
 * destination, server_url, date_time).  We declare those fields here as
 * @IsOptional() so the global pipe treats them as whitelisted.  The
 * route-scoped pipe on the webhook handler uses forbidNonWhitelisted: false
 * as belt-and-suspenders for any future provider envelope additions we
 * haven't modelled yet.
 */
export class WhatsAppEventDto {
  @IsString()
  event!: string;

  @IsString()
  instance!: string;

  @IsObject()
  @ValidateNested()
  @Type(() => WhatsAppEventDataDto)
  data!: WhatsAppEventDataDto;

  // ── Extra envelope fields — whitelisted so global pipe doesn't 400 them ─────

  @IsOptional()
  @IsString()
  destination?: string;

  @IsOptional()
  @IsString()
  date_time?: string;

  @IsOptional()
  @IsString()
  sender?: string;

  @IsOptional()
  @IsString()
  server_url?: string;

  @IsOptional()
  @IsString()
  apikey?: string;
}
