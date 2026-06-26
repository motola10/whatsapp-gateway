import { ValidationPipe, VersioningType } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { getQueueToken } from '@nestjs/bullmq';
import request from 'supertest';

import { AppModule } from './../src/app.module';
import { REDIS_CLIENT } from './../src/common/redis/redis.constants';
import { AGENT_SDK_QUERY } from './../src/modules/agent/claude-agent.adapter';
import {
  EXECUTION_QUEUE,
  INBOUND_WORKER,
  OUTBOUND_QUEUE,
  OUTBOUND_WORKER,
} from './../src/modules/queue/queue.constants';

describe('Health (e2e)', () => {
  let app: NestFastifyApplication;

  beforeEach(async () => {
    // No live Redis in this dev/CI environment — override the Redis client
    // and execution queue tokens (Story 1.7) so AppModule boots without a
    // real connection attempt. This suite doesn't exercise either.
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(REDIS_CLIENT)
      .useValue({ set: jest.fn(), quit: jest.fn().mockResolvedValue('OK') })
      .overrideProvider(getQueueToken(EXECUTION_QUEUE))
      .useValue({ add: jest.fn() })
      .overrideProvider(getQueueToken(OUTBOUND_QUEUE))
      .useValue({ add: jest.fn() })
      .overrideProvider(OUTBOUND_WORKER)
      .useValue({
        close: jest.fn().mockResolvedValue(undefined),
        on: jest.fn(),
      })
      .overrideProvider(INBOUND_WORKER)
      .useValue({
        close: jest.fn().mockResolvedValue(undefined),
        on: jest.fn(),
      })
      .overrideProvider(AGENT_SDK_QUERY)
      .useValue(jest.fn())
      .compile();

    app = moduleFixture.createNestApplication<NestFastifyApplication>(
      new FastifyAdapter(),
    );
    app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
    // P-6: mirror main.ts bootstrap exactly so the test reflects production behaviour
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterEach(async () => {
    await app.close();
  });

  it('/v1/health (GET) returns 200 { status: ok }', () => {
    return request(app.getHttpServer())
      .get('/v1/health')
      .expect(200)
      .expect({ status: 'ok' });
  });

  it('/health without the version prefix is not served (404)', () => {
    return request(app.getHttpServer()).get('/health').expect(404);
  });

  it('an unknown route under /v1 returns 404', () => {
    return request(app.getHttpServer()).get('/v1/does-not-exist').expect(404);
  });
});
