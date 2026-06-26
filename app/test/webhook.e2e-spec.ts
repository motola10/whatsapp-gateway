import * as fs from 'node:fs';
import * as path from 'node:path';

import { ValidationPipe, VersioningType } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { getQueueToken } from '@nestjs/bullmq';
import request from 'supertest';

import { AppModule } from '../src/app.module';
import { REDIS_CLIENT } from '../src/common/redis/redis.constants';
import { AGENT_SDK_QUERY } from '../src/modules/agent/claude-agent.adapter';
import { AuthorizationService } from '../src/modules/authorization/authorization.service';
import {
  EXECUTION_QUEUE,
  INBOUND_WORKER,
  OUTBOUND_QUEUE,
  OUTBOUND_WORKER,
} from '../src/modules/queue/queue.constants';
import { WebhookService } from '../src/modules/webhook/webhook.service';
import { OperatorHealthService } from '../src/common/health/operator-health.service';

const FIXTURES = path.resolve(__dirname, 'fixtures');
const VALID_SECRET = 'test-webhook-secret-0123456789'; // matches setup-env.ts

function fixture(name: string): Record<string, unknown> {
  return JSON.parse(
    fs.readFileSync(path.join(FIXTURES, name), 'utf-8'),
  ) as Record<string, unknown>;
}

const UPSERT = fixture('messages-upsert.dm.json');
const UPSERT_V23 = fixture('messages-upsert.dm.v2_3.json');
const GROUP_MENTION = fixture('messages-upsert.group-mention.json');
const CONN_UPDATE = fixture('connection-update.json');

/**
 * No live Redis is available in this dev/CI environment, and BullMQ's
 * Lua-script internals make ioredis-mock unreliable — so REDIS_CLIENT and
 * the execution queue token are overridden with small stateful fakes that
 * reproduce just the semantics this suite exercises (SET ... EX ... NX).
 */
function makeFakeRedis() {
  const seenKeys = new Set<string>();
  return {
    // P-1: honour the NX flag so the fake reflects real Redis SET … NX semantics.
    set: jest.fn((key: string, ...rest: unknown[]): 'OK' | null => {
      const hasNx = rest.includes('NX');
      if (hasNx && seenKeys.has(key)) return null;
      seenKeys.add(key);
      return 'OK';
    }),
    // P-4: support the compensating rollback path (IdempotencyRepository.deleteSeen).
    del: jest.fn().mockResolvedValue(1),
    quit: jest.fn().mockResolvedValue('OK'),
  };
}

function makeFakeExecutionQueue() {
  return {
    add: jest.fn().mockResolvedValue({ id: 'mock-job' }),
  };
}

/**
 * BullMQ creates a real ioredis connection for every Queue/Worker it
 * instantiates (via the forRootAsync shared connection). This e2e only drives
 * the webhook *ingress* — it never needs a real queue or worker. Left un-faked,
 * those connections are torn down at app.close() mid-operation and emit
 * "Connection is closed" as an *unhandled* error, which jest attributes to
 * whichever test is in flight — producing nondeterministic failures across the
 * whole suite. We fake every BullMQ touchpoint so no real connection is opened.
 * The execution queue's `.add` is the only behaviour this suite asserts on.
 */
function makeFakeOutboundQueue() {
  return {
    add: jest.fn().mockResolvedValue({ id: 'mock-job' }),
    pause: jest.fn().mockResolvedValue(undefined),
    resume: jest.fn().mockResolvedValue(undefined),
  };
}

function makeFakeWorker() {
  return { on: jest.fn(), close: jest.fn().mockResolvedValue(undefined) };
}

async function lastResolvedHandleResult(
  handleSpy: jest.SpyInstance<
    ReturnType<WebhookService['handle']>,
    Parameters<WebhookService['handle']>
  >,
) {
  const results = handleSpy.mock.results;
  const last = results[results.length - 1];
  if (!last || last.type !== 'return') {
    throw new Error('Expected webhookService.handle to have returned');
  }
  return last.value;
}

describe('Webhook (e2e)', () => {
  let app: NestFastifyApplication;
  let webhookService: WebhookService;
  let authorizationService: AuthorizationService;
  let operatorHealthService: OperatorHealthService;
  let fakeRedis: ReturnType<typeof makeFakeRedis>;
  let fakeExecutionQueue: ReturnType<typeof makeFakeExecutionQueue>;
  let fakeOutboundQueue: ReturnType<typeof makeFakeOutboundQueue>;

  beforeEach(async () => {
    fakeRedis = makeFakeRedis();
    fakeExecutionQueue = makeFakeExecutionQueue();
    fakeOutboundQueue = makeFakeOutboundQueue();

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(REDIS_CLIENT)
      .useValue(fakeRedis)
      .overrideProvider(getQueueToken(EXECUTION_QUEUE))
      .useValue(fakeExecutionQueue)
      .overrideProvider(AGENT_SDK_QUERY)
      .useValue(jest.fn())
      // Neutralize every BullMQ touchpoint so no real ioredis connection is
      // opened (prevents the "Connection is closed" teardown race — see notes above).
      .overrideProvider(getQueueToken(OUTBOUND_QUEUE))
      .useValue(fakeOutboundQueue)
      .overrideProvider(OUTBOUND_WORKER)
      .useValue(makeFakeWorker())
      .overrideProvider(INBOUND_WORKER)
      .useValue(makeFakeWorker())
      .compile();

    app = moduleFixture.createNestApplication<NestFastifyApplication>(
      new FastifyAdapter(),
    );

    // Mirror main.ts bootstrap exactly
    app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );

    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    webhookService = moduleFixture.get<WebhookService>(WebhookService);
    authorizationService =
      moduleFixture.get<AuthorizationService>(AuthorizationService);
    operatorHealthService = moduleFixture.get<OperatorHealthService>(
      OperatorHealthService,
    );
  });

  afterEach(async () => {
    await app.close();
    jest.restoreAllMocks(); // P-2: prevent spy leakage across tests
  });

  // ── AC1: shared-secret guard ─────────────────────────────────────────────────

  it('POST /v1/webhook with correct secret returns 200 { status: received }', () => {
    return request(app.getHttpServer())
      .post('/v1/webhook')
      .set('x-webhook-secret', VALID_SECRET)
      .send(UPSERT)
      .expect(200)
      .expect({ status: 'received' });
  });

  it('POST /v1/webhook with missing secret returns 401 and service is NOT called', async () => {
    const handleSpy = jest.spyOn(webhookService, 'handle');

    await request(app.getHttpServer())
      .post('/v1/webhook')
      .send(UPSERT)
      .expect(401);

    expect(handleSpy).not.toHaveBeenCalled();
  });

  it('POST /v1/webhook with wrong secret returns 401 and service is NOT called', async () => {
    const handleSpy = jest.spyOn(webhookService, 'handle');

    await request(app.getHttpServer())
      .post('/v1/webhook')
      .set('x-webhook-secret', 'wrong-secret-value-xxxxxxxxxx')
      .send(UPSERT)
      .expect(401);

    expect(handleSpy).not.toHaveBeenCalled();
  });

  // ── AC2: DTO validation + fast ack ───────────────────────────────────────────

  it('malformed body {} with correct secret returns 400 (guard passes, pipe rejects)', async () => {
    const handleSpy = jest.spyOn(webhookService, 'handle');

    await request(app.getHttpServer())
      .post('/v1/webhook')
      .set('x-webhook-secret', VALID_SECRET)
      .send({})
      .expect(400);

    expect(handleSpy).not.toHaveBeenCalled();
  });

  it('real WhatsApp provider fixture (with extra fields) passes validation and returns 200', () => {
    // Proves that the extra envelope fields (apikey, sender, server_url, date_time, destination)
    // do NOT cause forbidNonWhitelisted: true to 400 the request
    return request(app.getHttpServer())
      .post('/v1/webhook')
      .set('x-webhook-secret', VALID_SECRET)
      .send(UPSERT)
      .expect(200)
      .expect({ status: 'received' });
  });

  // ── AC2 / AC3: connection.update is tolerated and ignored ────────────────────

  it('connection.update with correct secret returns 200 (event ignored, not mapped)', async () => {
    const handleSpy = jest.spyOn(webhookService, 'handle');

    await request(app.getHttpServer())
      .post('/v1/webhook')
      .set('x-webhook-secret', VALID_SECRET)
      .send(CONN_UPDATE)
      .expect(200)
      .expect({ status: 'received' });

    // Service returns null for non-messages.upsert
    expect(handleSpy).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'connection.update' }),
    );
    // P-3: guard against regressions that accidentally process connection.update
    const result = await lastResolvedHandleResult(handleSpy);
    expect(result).toBeNull();
    expect(fakeExecutionQueue.add).not.toHaveBeenCalled();
  });

  // ── AC3: LID sender mapped correctly (first consumer of 1.4 fixture) ─────────

  it('messages.upsert with @lid sender is mapped with chatType dm', async () => {
    const handleSpy = jest.spyOn(webhookService, 'handle');

    await request(app.getHttpServer())
      .post('/v1/webhook')
      .set('x-webhook-secret', VALID_SECRET)
      .send(UPSERT)
      .expect(200);

    // Verify the DTO passed to handle has the @lid remoteJid preserved
    expect(handleSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'messages.upsert',
        instance: 'spike',
        data: expect.objectContaining({
          key: expect.objectContaining({
            remoteJid: '100000000000001@lid',
            fromMe: false,
          }),
        }),
      }),
    );
  });

  // ── WhatsApp API v2.3.x payload-shape regression ───────────────────────────────

  it('v2.3.x messages.upsert with new key fields (remoteJidAlt/participant/addressingMode) passes the global forbidNonWhitelisted pipe and maps the phone remoteJid', async () => {
    // Regression: WhatsApp API v2.3.x added remoteJidAlt, participant, and
    // addressingMode to data.key, and now delivers DMs with the phone-form
    // (@s.whatsapp.net) remoteJid (addressingMode: "lid"). Before WhatsAppKeyDto
    // declared these fields, the global ValidationPipe (forbidNonWhitelisted: true)
    // 400'd the whole payload. This test fails if the DTO fields are removed.
    const handleSpy = jest.spyOn(webhookService, 'handle');

    await request(app.getHttpServer())
      .post('/v1/webhook')
      .set('x-webhook-secret', VALID_SECRET)
      .send(UPSERT_V23)
      .expect(200)
      .expect({ status: 'received' });

    expect(handleSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'messages.upsert',
        data: expect.objectContaining({
          key: expect.objectContaining({
            remoteJid: '15550002222@s.whatsapp.net',
            addressingMode: 'lid',
          }),
        }),
      }),
    );
    // Gate passed (sender allowlisted) → mapped to an InboundMessage on the phone jid
    const msg = await lastResolvedHandleResult(handleSpy);
    expect(msg).toEqual(
      expect.objectContaining({
        senderJid: '15550002222@s.whatsapp.net',
        chatType: 'dm',
      }),
    );
  });

  // ── Story 4.2: real @mention fixture passes validation ──────────────────────

  it('real group-mention fixture (contextInfo sibling of message, participantAlt on key) passes validation and returns 200', async () => {
    // Proves the captured live shape — contextInfo.mentionedJid as a sibling
    // of data.message, plus key.participantAlt — does not 400 under the
    // global forbidNonWhitelisted: true pipe. This is the test that would
    // have caught the wrong-nesting (extendedTextMessage.contextInfo)
    // assumption rejected during story creation.
    const handleSpy = jest.spyOn(webhookService, 'handle');

    await request(app.getHttpServer())
      .post('/v1/webhook')
      .set('x-webhook-secret', VALID_SECRET)
      .send(GROUP_MENTION)
      .expect(200)
      .expect({ status: 'received' });

    expect(handleSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          contextInfo: expect.objectContaining({
            mentionedJid: ['100000000000002@lid'],
          }),
        }),
      }),
    );
  });

  // ── Story 1.6: Allowlist gate tests ──────────────────────────────────────────

  it('allowlisted sender passes gate and handle() returns InboundMessage (AC2)', async () => {
    // ALLOWED_JIDS=100000000000001@lid (from setup-env.ts); fixture has that jid
    const handleSpy = jest.spyOn(webhookService, 'handle');

    await request(app.getHttpServer())
      .post('/v1/webhook')
      .set('x-webhook-secret', VALID_SECRET)
      .send(UPSERT)
      .expect(200)
      .expect({ status: 'received' });

    expect(handleSpy).toHaveBeenCalled();
    // Gate passed → handle() resolves to an InboundMessage (not null)
    const msg = await lastResolvedHandleResult(handleSpy);
    expect(msg).toEqual(
      expect.objectContaining({ senderJid: '100000000000001@lid' }),
    );
  });

  it('non-allowlisted sender → 200 HTTP fast ack but gate denies (authz-rejection — SM-2/SM-C1)', async () => {
    // Mandatory test: authenticated + valid DTO, but sender NOT in allowlist
    const handleSpy = jest.spyOn(webhookService, 'handle');
    const isAllowedSpy = jest.spyOn(authorizationService, 'isAllowed');

    // P-5: use structuredClone so nested objects (e.g. message) are not shared
    // with the module-level UPSERT const, preventing cross-test mutation.
    const deniedPayload = structuredClone(UPSERT);
    const deniedData = deniedPayload['data'] as Record<string, unknown>;
    const deniedKey = deniedData['key'] as Record<string, unknown>;
    deniedKey['remoteJid'] = '99999@s.whatsapp.net';

    await request(app.getHttpServer())
      .post('/v1/webhook')
      .set('x-webhook-secret', VALID_SECRET)
      .send(deniedPayload)
      .expect(200) // transport ack always 200
      .expect({ status: 'received' });

    // Guard passed, DTO validated, handle() was called
    expect(handleSpy).toHaveBeenCalled();
    // Gate fired with the correct jid
    expect(isAllowedSpy).toHaveBeenCalledWith('99999@s.whatsapp.net');
    // Gate denied
    expect(isAllowedSpy).toHaveReturnedWith(false);
    // handle() resolved to null — no downstream effect
    const msg = await lastResolvedHandleResult(handleSpy);
    expect(msg).toBeNull();
  });

  // ── Story 1.7: idempotency + enqueue ─────────────────────────────────────────

  it('allowlisted, new message is enqueued onto the execution queue (AC1)', async () => {
    await request(app.getHttpServer())
      .post('/v1/webhook')
      .set('x-webhook-secret', VALID_SECRET)
      .send(UPSERT)
      .expect(200)
      .expect({ status: 'received' });

    expect(fakeExecutionQueue.add).toHaveBeenCalledTimes(1);
    expect(fakeExecutionQueue.add).toHaveBeenCalledWith(
      'process-inbound',
      expect.objectContaining({
        message: expect.objectContaining({
          senderJid: '100000000000001@lid',
        }),
      }),
      expect.objectContaining({ jobId: expect.any(String) }),
    );
  });

  // ── Story 3.3: connection.update state handling (AC1, AC2, AC3) ──────────────

  it('connection.update (state: open) returns 200, no execution queue enqueue, outbound queue resumed (AC2)', async () => {
    const markDegradedSpy = jest.spyOn(operatorHealthService, 'markDegraded');
    const clearDegradedSpy = jest.spyOn(operatorHealthService, 'clearDegraded');

    await request(app.getHttpServer())
      .post('/v1/webhook')
      .set('x-webhook-secret', VALID_SECRET)
      .send(CONN_UPDATE)
      .expect(200)
      .expect({ status: 'received' });

    expect(fakeExecutionQueue.add).not.toHaveBeenCalled();
    expect(clearDegradedSpy).toHaveBeenCalledWith('wa_link_down');
    expect(markDegradedSpy).not.toHaveBeenCalledWith('wa_link_down');
    expect(fakeOutboundQueue.resume).toHaveBeenCalled();
  });

  it('connection.update (state: connecting) returns 200, outbound queue paused, markDegraded called (AC1)', async () => {
    const CONN_CONNECTING = fixture('connection-update.connecting.json');
    const markDegradedSpy = jest.spyOn(operatorHealthService, 'markDegraded');

    await request(app.getHttpServer())
      .post('/v1/webhook')
      .set('x-webhook-secret', VALID_SECRET)
      .send(CONN_CONNECTING)
      .expect(200)
      .expect({ status: 'received' });

    expect(fakeExecutionQueue.add).not.toHaveBeenCalled();
    expect(markDegradedSpy).toHaveBeenCalledWith('wa_link_down');
    expect(fakeOutboundQueue.pause).toHaveBeenCalled();
  });

  it('mandatory idempotency single-effect: redelivering the same message enqueues only once (AC2)', async () => {
    await request(app.getHttpServer())
      .post('/v1/webhook')
      .set('x-webhook-secret', VALID_SECRET)
      .send(UPSERT)
      .expect(200)
      .expect({ status: 'received' });

    // Redelivery of the exact same providerMsgId
    await request(app.getHttpServer())
      .post('/v1/webhook')
      .set('x-webhook-secret', VALID_SECRET)
      .send(UPSERT)
      .expect(200) // transport ack is still always 200
      .expect({ status: 'received' });

    expect(fakeExecutionQueue.add).toHaveBeenCalledTimes(1);
    // P-1: verify production code calls SET with the correct NX/EX args, not just any SET.
    expect(fakeRedis.set).toHaveBeenCalledWith(
      expect.stringContaining('idemp:'),
      'seen',
      'EX',
      expect.any(Number),
      'NX',
    );
  });
});
