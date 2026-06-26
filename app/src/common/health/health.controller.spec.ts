import { Test, TestingModule } from '@nestjs/testing';
import { HealthCheckService } from '@nestjs/terminus';

import { HealthController } from './health.controller';
import { OperatorHealthIndicator } from './operator-health.indicator';
import { RedisHealthIndicator } from './redis.health-indicator';

describe('HealthController', () => {
  let controller: HealthController;
  let fakeHealthCheckService: { check: jest.Mock };

  beforeEach(async () => {
    fakeHealthCheckService = {
      check: jest.fn().mockResolvedValue({ status: 'ok', details: {} }),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [HealthController],
      providers: [
        { provide: HealthCheckService, useValue: fakeHealthCheckService },
        {
          provide: RedisHealthIndicator,
          useValue: {
            isHealthy: jest.fn().mockResolvedValue({ redis: { status: 'up' } }),
          },
        },
        {
          provide: OperatorHealthIndicator,
          useValue: {
            isHealthy: jest
              .fn()
              .mockReturnValue({ operator_health: { status: 'up' } }),
          },
        },
      ],
    }).compile();

    controller = module.get<HealthController>(HealthController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  it('live() returns { status: "ok" }', () => {
    expect(controller.live()).toEqual({ status: 'ok' });
  });

  it('liveExplicit() returns { status: "ok" }', () => {
    expect(controller.liveExplicit()).toEqual({ status: 'ok' });
  });

  it('ready() delegates to HealthCheckService.check', async () => {
    await controller.ready();
    expect(fakeHealthCheckService.check).toHaveBeenCalledWith([
      expect.any(Function),
      expect.any(Function),
    ]);
  });
});
