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
import {
  EXECUTION_QUEUE,
  INBOUND_WORKER,
  OUTBOUND_QUEUE,
  OUTBOUND_WORKER,
} from '../src/modules/queue/queue.constants';
import { OperatorHealthService } from '../src/common/health/operator-health.service';

/**
 * Fake Redis that responds to PING for the readiness indicator, plus the
 * SET/DEL/GET surface used by idempotency and approval modules.
 */
function makeFakeRedis(pingHealthy = true) {
  const seenKeys = new Set<string>();
  return {
    set: jest.fn((key: string, ...rest: unknown[]): Promise<'OK' | null> => {
      const hasNx = rest.includes('NX');
      if (hasNx && seenKeys.has(key)) return Promise.resolve(null);
      seenKeys.add(key);
      return Promise.resolve('OK');
    }),
    del: jest.fn().mockResolvedValue(1),
    get: jest.fn().mockResolvedValue(null),
    ping: jest
      .fn()
      .mockImplementation(() =>
        pingHealthy
          ? Promise.resolve('PONG')
          : Promise.reject(new Error('ECONNREFUSED')),
      ),
    quit: jest.fn().mockResolvedValue('OK'),
  };
}

function makeFakeQueue() {
  return { add: jest.fn().mockResolvedValue({ id: 'mock-job' }) };
}

function makeFakeWorker() {
  return { on: jest.fn(), close: jest.fn().mockResolvedValue(undefined) };
}

async function buildApp(pingHealthy = true): Promise<{
  app: NestFastifyApplication;
  operatorHealthService: OperatorHealthService;
}> {
  const fakeRedis = makeFakeRedis(pingHealthy);

  const moduleFixture: TestingModule = await Test.createTestingModule({
    imports: [AppModule],
  })
    .overrideProvider(REDIS_CLIENT)
    .useValue(fakeRedis)
    .overrideProvider(getQueueToken(EXECUTION_QUEUE))
    .useValue(makeFakeQueue())
    .overrideProvider(getQueueToken(OUTBOUND_QUEUE))
    .useValue(makeFakeQueue())
    .overrideProvider(OUTBOUND_WORKER)
    .useValue(makeFakeWorker())
    .overrideProvider(INBOUND_WORKER)
    .useValue(makeFakeWorker())
    .overrideProvider(AGENT_SDK_QUERY)
    .useValue(jest.fn())
    .compile();

  const app = moduleFixture.createNestApplication<NestFastifyApplication>(
    new FastifyAdapter(),
  );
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

  const operatorHealthService = moduleFixture.get(OperatorHealthService);
  return { app, operatorHealthService };
}

describe('Health (e2e)', () => {
  let app: NestFastifyApplication;
  let operatorHealthService: OperatorHealthService;

  afterEach(async () => {
    await app.close();
    jest.restoreAllMocks();
  });

  // ── AC1: liveness ────────────────────────────────────────────────────────────

  describe('GET /v1/health (liveness alias)', () => {
    beforeEach(async () => {
      ({ app, operatorHealthService } = await buildApp());
    });

    it('returns 200 { status: ok }', () =>
      request(app.getHttpServer())
        .get('/v1/health')
        .expect(200)
        .expect({ status: 'ok' }));
  });

  describe('GET /v1/health/live', () => {
    beforeEach(async () => {
      ({ app, operatorHealthService } = await buildApp());
    });

    it('returns 200 { status: ok }', () =>
      request(app.getHttpServer())
        .get('/v1/health/live')
        .expect(200)
        .expect({ status: 'ok' }));

    it('returns 200 even when a degraded condition is active (liveness ≠ readiness)', async () => {
      operatorHealthService.markDegraded('wa_link_down');
      await request(app.getHttpServer()).get('/v1/health/live').expect(200);
    });
  });

  // ── AC2 / AC3: readiness ─────────────────────────────────────────────────────

  describe('GET /v1/health/ready', () => {
    it('returns 200 when Redis is reachable and no degraded conditions', async () => {
      ({ app, operatorHealthService } = await buildApp(true));
      await request(app.getHttpServer()).get('/v1/health/ready').expect(200);
    });

    it('returns 503 when Redis PING fails', async () => {
      ({ app, operatorHealthService } = await buildApp(false));
      await request(app.getHttpServer()).get('/v1/health/ready').expect(503);
    });

    it('returns 503 after markDegraded and 200 after clearDegraded', async () => {
      ({ app, operatorHealthService } = await buildApp(true));

      operatorHealthService.markDegraded('wa_link_down');
      await request(app.getHttpServer()).get('/v1/health/ready').expect(503);

      operatorHealthService.clearDegraded('wa_link_down');
      await request(app.getHttpServer()).get('/v1/health/ready').expect(200);
    });

    it('readiness stays 503 until ALL conditions are cleared', async () => {
      ({ app, operatorHealthService } = await buildApp(true));

      operatorHealthService.markDegraded('wa_link_down');
      operatorHealthService.markDegraded('evolution_circuit_open');
      await request(app.getHttpServer()).get('/v1/health/ready').expect(503);

      operatorHealthService.clearDegraded('wa_link_down');
      await request(app.getHttpServer()).get('/v1/health/ready').expect(503);

      operatorHealthService.clearDegraded('evolution_circuit_open');
      await request(app.getHttpServer()).get('/v1/health/ready').expect(200);
    });
  });
});
