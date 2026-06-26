import { Test, TestingModule } from '@nestjs/testing';
import { HealthIndicatorService } from '@nestjs/terminus';

import { REDIS_CLIENT } from '../redis/redis.constants';
import { RedisHealthIndicator } from './redis.health-indicator';

function makeHealthIndicatorService() {
  return {
    check: jest.fn().mockImplementation((key: string) => ({
      up: jest.fn().mockReturnValue({ [key]: { status: 'up' } }),
      down: jest.fn().mockImplementation((details: unknown) => ({
        [key]: { status: 'down', ...(details as object) },
      })),
    })),
  };
}

describe('RedisHealthIndicator', () => {
  let indicator: RedisHealthIndicator;
  let fakeRedis: { ping: jest.Mock };
  let fakeHealthSvc: ReturnType<typeof makeHealthIndicatorService>;

  beforeEach(async () => {
    fakeRedis = { ping: jest.fn() };
    fakeHealthSvc = makeHealthIndicatorService();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RedisHealthIndicator,
        { provide: REDIS_CLIENT, useValue: fakeRedis },
        { provide: HealthIndicatorService, useValue: fakeHealthSvc },
      ],
    }).compile();

    indicator = module.get(RedisHealthIndicator);
  });

  it('returns up when PING succeeds', async () => {
    fakeRedis.ping.mockResolvedValue('PONG');
    const checkObj = {
      up: jest.fn().mockReturnValue({ redis: { status: 'up' } }),
      down: jest.fn(),
    };
    fakeHealthSvc.check.mockReturnValue(checkObj);
    const result = await indicator.isHealthy('redis');
    expect(result).toEqual({ redis: { status: 'up' } });
    expect(checkObj.down).not.toHaveBeenCalled();
  });

  it('calls down with redis:down when PING throws', async () => {
    fakeRedis.ping.mockRejectedValue(new Error('ECONNREFUSED'));
    const downResult = { redis: { status: 'down' } };
    const checkObj = {
      up: jest.fn(),
      down: jest.fn().mockReturnValue(downResult),
    };
    fakeHealthSvc.check.mockReturnValue(checkObj);
    const result = await indicator.isHealthy('redis');
    expect(result).toEqual(downResult);
    expect(checkObj.down).toHaveBeenCalledWith({ redis: 'down' });
  });

  it('does not propagate the PING exception — down is returned instead', async () => {
    fakeRedis.ping.mockRejectedValue(new Error('timeout'));
    const checkObj = { up: jest.fn(), down: jest.fn().mockReturnValue({}) };
    fakeHealthSvc.check.mockReturnValue(checkObj);
    await expect(indicator.isHealthy('redis')).resolves.not.toThrow();
  });
});
