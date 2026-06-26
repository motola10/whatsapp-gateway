# WhatsApp provider webhook fixtures (Story 1.4 spike)

Replayable, **sanitized** fixtures of real WhatsApp API provider webhook payloads, for
authoring the inbound DTO (Story 1.5) and driving replay-based tests with **no
live container** (NODE-NEST-12 / AR-TEST).

## Provenance

- **Captured:** 2026-06-15 from a live `atendai/whatsapp-provider:v2.2.3`
  (digest `sha256:7e5aab88…03ab11ef`) paired to a real secondary WhatsApp number
  via `app/deploy/docker-compose.dev.yml` (see `app/deploy/RUNBOOK.spike-1.4.md`).
- **Sanitized:** all real PII/secrets replaced with obvious fakes — phone numbers
  (`15550001111@s.whatsapp.net`), LID (`100000000000001@lid`), push name
  (`Test User`), message text, message id, `instanceId`, the device-list crypto
  hashes / `messageSecret`, and the envelope `apikey` (→ all-zero UUID). Structure,
  key names, casing, nesting, and types are preserved **exactly** as the WhatsApp API provider
  sends them — only leaf values changed.

## Files

| File | Event | Notes |
|------|-------|-------|
| `messages-upsert.dm.json` | `messages.upsert` | Inbound 1:1 DM, `conversation` (plain text) type, **WhatsApp provider v2.2.3** shape (`@lid` `remoteJid`). The primary fixture. |
| `messages-upsert.dm.v2_3.json` | `messages.upsert` | Inbound 1:1 DM, **WhatsApp provider v2.3.x** shape — phone-form `remoteJid` + new `key` fields (`remoteJidAlt`, `participant`, `addressingMode`). See "WhatsApp provider v2.3.x payload shift" below. |
| `messages-upsert.group-mention.json` | `messages.upsert` | Inbound **group** message with an **@mention**, captured live for Story 4.2. See "@mention payload shape" below. |
| `connection-update.json` | `connection.update` | `state: "open"` (richest — has `wuid`/`sender`). |
| `connection-update.connecting.json` | `connection.update` | `state: "connecting"` — note `data` is a **subset** (no `wuid`/`sender`). |

> Group (`@g.us`) and non-text message types (image/audio/etc.) were **not**
> captured (out of the spike's DM scope). Model them defensively in 1.5 / capture
> later — see "Uncertain / not captured" below.

## The envelope shape (all events)

WhatsApp provider POSTs a JSON object with this top-level shape:

```jsonc
{
  "event":       "messages.upsert",          // lowercase-dotted (NOT MESSAGES_UPSERT)
  "instance":    "spike",                     // WhatsApp provider instance name
  "data":        { ... },                     // event-specific payload (see below)
  "destination": "http://capture:3001/webhook",
  "date_time":   "2026-06-15T18:41:03.825Z",
  "sender":      "15550001111@s.whatsapp.net",// the GATEWAY's own jid (instance owner) — NOT the message sender
  "server_url":  "http://localhost:8080",
  "apikey":      "<WHATSAPP_API_KEY>"        // ⚠️ SECRET in the envelope — never log; redact at the ACL boundary
}
```

⚠️ **Two secrets ride in every envelope:** `apikey` and (arguably) `server_url`.
The Story 1.3 redaction config already censors `apikey`/`*.apiKey`; confirm the
webhook DTO/ACL never logs the raw envelope (NFR-6).

⚠️ **`event` is lowercase-dotted on the wire** (`messages.upsert`,
`connection.update`, `qrcode.updated`) even though you *subscribe* with uppercase
names (`MESSAGES_UPSERT`). The DTO must match on the lowercase-dotted form.

## Fields the gateway needs (`messages.upsert`) — exact JSON paths

| Need | Path (relative to root) | Fixture value |
|------|--------------------------|---------------|
| **Sender `jid`** | `data.key.remoteJid` | `100000000000001@lid` |
| **`providerMsgId`** (idempotency key, D10) | `data.key.id` | `3EB0FACE1234567890AB` |
| **Direction (ignore our own echoes)** | `data.key.fromMe` | `false` (inbound) |
| **Message text** | `data.message.conversation` | `"hello from the test number"` |
| **Message type** | `data.messageType` | `"conversation"` |
| **Sender display name** | `data.pushName` | `"Test User"` |
| **Timestamp** | `data.messageTimestamp` (unix seconds, number) | `1781559663` |

Notes for the DTO:
- For a **DM**, `data.key.remoteJid` *is* the sender. For a **group** (not captured),
  `remoteJid` would be the `@g.us` group id and the actual sender is in
  `data.key.participant` — model both, classify via `jid.util.ts`.
- **Message text lives under a type-specific key.** `conversation` for plain text;
  other types use different keys (e.g. `extendedTextMessage.text`, captions, etc.).
  Read text by `messageType`, don't assume `conversation`.
- `data.message.messageContextInfo` (deviceListMetadata hashes, `messageSecret`) is
  **E2E-crypto noise** the gateway doesn't use — but it's present, so a strict
  `ValidationPipe` (`forbidNonWhitelisted`) DTO must either allow `message` as a
  loose object or whitelist these. Decide in 1.5.

## Fields the gateway needs (`connection.update`) — exact JSON paths

| Need | Path | Example |
|------|------|---------|
| Connection state | `data.state` | `"open"` \| `"connecting"` \| (`"close"`) |
| Paired account jid | `data.wuid` (only when `open`) | `15550001111@s.whatsapp.net` |
| Status reason | `data.statusReason` | `200` |

`data` is **state-dependent**: `connecting` has only `{instance, state, statusReason}`;
`open` adds `wuid`, `profilePictureUrl`, and a top-level `sender`. Model the extras
as optional.

## 🚩 Critical finding — WhatsApp **LID** addressing (affects allowlist, Story 1.6)

The real inbound DM's sender came through as a **`data.key.remoteJid`** ending in
**`@lid`** — a WhatsApp **LID (Linked ID)**, *not* the expected phone-based
`…@s.whatsapp.net` (fixture: `100000000000001@lid`). The live contact list
confirmed a **mix** of all three address kinds (examples below use fake values):

- `15551230001@s.whatsapp.net` (phone-based DM)
- `100000000000001@lid`, `100000000000002@lid` (LID — **no phone number exposed**)
- `15551230002-1437920307@g.us` (group)

**Why it matters:** the architecture/`project-context.md` glossary defines jid as
only `…@s.whatsapp.net` (DM) or `…@g.us` (group) and the **allowlist gate (FR-1 /
Story 1.6) authorizes the sender jid**. If real senders arrive as opaque `@lid`
values with no phone number, an operator-configured phone allowlist **won't match**,
and `jid.util.ts`'s `isDmJid`/`isGroupJid` don't account for `@lid`.

**Decisions to make before/within Stories 1.5–1.6 (do NOT silently assume phone jids):**
1. `jid.util.ts` must recognize a **third** address kind: `@lid` (treat as a DM-class
   sender, distinct from `@g.us`). Update the classifier + the glossary.
2. The **allowlist** must be keyed on whatever stable id actually arrives. Options:
   (a) allowlist `@lid` values directly (opaque, not human-friendly); (b) resolve
   `lid → phone` via an WhatsApp provider lookup if one exists and allowlist the phone;
   (c) allowlist by a different stable handle. This is a **security-relevant design
   decision** — flag to the architect; deny-by-default still holds (unknown sender →
   dropped), so the gate stays safe, but a misconfigured allowlist could silently
   drop legitimate senders.
3. The DTO/ACL should carry the raw `remoteJid` verbatim (lid or phone) into the
   domain `jid`; do not coerce/normalize away the `@lid` suffix.

## WhatsApp provider v2.3.x payload shift (observed 2026-06-19 — real e2e testing)

The original fixtures above were captured from `atendai/whatsapp-provider:v2.2.3`. During
the first **real reply round-trip** (completed Epic 2, live WhatsApp), the dev stack was
upgraded to `evoapicloud/whatsapp-provider:v2.3.7` (v2.2.3 cannot send to `@lid` recipients).
v2.3.x changed the inbound `messages.upsert` `data.key` shape. `messages-upsert.dm.v2_3.json`
captures the new shape (sanitized):

| Field | v2.2.3 (`messages-upsert.dm.json`) | v2.3.x (`messages-upsert.dm.v2_3.json`) |
|-------|-----------------------------------|------------------------------------------|
| `data.key.remoteJid` | `…@lid` (opaque LID) | `…@s.whatsapp.net` (**phone-form**) |
| `data.key.remoteJidAlt` | *(absent)* | alternate addressing form (LID/phone counterpart) |
| `data.key.participant` | *(absent)* | group-sender jid; `""` for DMs |
| `data.key.addressingMode` | *(absent)* | `"lid"` \| `"pn"` |

**Why it matters / what changed:**
- The new `data.key.*` fields would be **rejected** by the global `forbidNonWhitelisted`
  ValidationPipe — `WhatsAppKeyDto` now declares them as optional (the nested-key analogue
  of the envelope-field concern in deferred-work D6-6).
- For a DM, the **stable allowlist key is now the phone JID** (`@s.whatsapp.net`), not the
  `@lid`. This informs the Story 1.6 "lid vs phone" keying deferral — see deferred-work
  DRT-2 / DRT-3.
- This answers the open question previously flagged below ("Whether `@lid` ever arrives
  alongside a resolvable phone … in other WhatsApp provider versions/configs"): **yes — v2.3.x
  resolves the phone into `remoteJid` and signals the LID origin via `addressingMode`.**

## @mention payload shape (captured 2026-06-23, real e2e testing — Story 4.2)

Captured live from `wabgw-ito` (WhatsApp provider v2.3.x) for Story 4.2's mention gate.
This **contradicts the Baileys-convention assumption** considered (and rejected)
during story creation — that a mention would arrive nested under
`message.extendedTextMessage.text` + `message.extendedTextMessage.contextInfo`.
The real shape, confirmed across two independent live captures:

- `data.messageType` stays **`"conversation"`** — no `extendedTextMessage` wrapper.
- The mention text rides as plain text inside **`data.message.conversation`**
  (e.g. `"@100000000000002 testing 3"`), same field as a non-mention message.
- **`data.contextInfo` is a sibling of `data.message`** (NOT nested inside it):
  `data.contextInfo.mentionedJid` is the array of mentioned jids (`@lid` form),
  with `groupMentions` and `statusAttributions` (both empty in both captures).
- Group sender jid: `data.key.participant` (`@lid`), with `data.key.participantAlt`
  as the phone-form counterpart (same v2.3.x `key` shape as the DM fixture).

**Implication for the DTO (Story 4.2):** `WhatsAppEventDataDto` needs a new
optional `contextInfo?: { mentionedJid?: string[] }` field at the `data` level
(sibling to `message`), not inside `WhatsAppMessageContentDto`.

## Uncertain / not captured (model defensively in 1.5)

- **Groups** (`@g.us` + `data.key.participant`) — not captured (DM-only spike).
- **Non-text message types** (image/audio/doc/reaction) — text key differs by type.
- **`source`** was `"unknown"` here (desktop web pairing); may vary (`android`/`ios`).
- Whether `@lid` ever arrives alongside a resolvable phone (e.g. a `senderPn` field)
  in other WhatsApp provider versions/configs — none present here.

## Sufficiency statement

These fixtures + this note are sufficient to author `whatsapp-event.dto.ts`
(class-validator) in Story 1.5 and to drive replay tests without a live container,
**provided** the LID finding above is addressed (jid classification + allowlist
keying). The wire envelope, the `messages.upsert`/`connection.update` `data` shapes,
the `providerMsgId` source (`data.key.id`), the text path (`data.message.conversation`
for `conversation` type), and the direction flag (`data.key.fromMe`) are all pinned
to real, sanitized samples.
