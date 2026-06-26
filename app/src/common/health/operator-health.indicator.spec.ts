import { Test, TestingModule } from '@nestjs/testing';
import { HealthIndicatorService } from '@nestjs/terminus';

import { OperatorHealthIndicator } from './operator-health.indicator';
import { OperatorHealthService } from './operator-health.service';

function makeHealthSvc(key: string) {
  const up = jest.fn().mockReturnValue({ [key]: { status: 'up' } });
  const down = jest.fn().mockImplementation((d: unknown) => ({
    [key]: { status: 'down', ...((d as object) ?? {}) },
  }));
  return { check: jest.fn().mockReturnValue({ up, down }), up, down };
}

describe('OperatorHealthIndicator', () => {
  let indicator: OperatorHealthIndicator;
  let operatorHealthService: { getState: jest.Mock };
  let fakeHis: ReturnType<typeof makeHealthSvc>;

  beforeEach(async () => {
    fakeHis = makeHealthSvc('operator_health');
    operatorHealthService = { getState: jest.fn() };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        OperatorHealthIndicator,
        { provide: OperatorHealthService, useValue: operatorHealthService },
        {
          provide: HealthIndicatorService,
          useValue: {
            check: jest
              .fn()
              .mockReturnValue({ up: fakeHis.up, down: fakeHis.down }),
          },
        },
      ],
    }).compile();

    indicator = module.get(OperatorHealthIndicator);
  });

  it('returns up when no conditions are active', () => {
    operatorHealthService.getState.mockReturnValue({
      healthy: true,
      conditions: [],
    });
    const result = indicator.isHealthy('operator_health');
    expect(fakeHis.up).toHaveBeenCalled();
    expect(fakeHis.down).not.toHaveBeenCalled();
    expect(result).toBeDefined();
  });

  it('returns down with conditions array when degraded', () => {
    operatorHealthService.getState.mockReturnValue({
      healthy: false,
      conditions: ['wa_link_down'],
    });
    indicator.isHealthy('operator_health');
    expect(fakeHis.down).toHaveBeenCalledWith({
      operator_health: 'degraded',
      conditions: ['wa_link_down'],
    });
  });

  it('returns down with multiple conditions', () => {
    operatorHealthService.getState.mockReturnValue({
      healthy: false,
      conditions: ['wa_link_down', 'evolution_circuit_open'],
    });
    indicator.isHealthy('operator_health');
    expect(fakeHis.down).toHaveBeenCalledWith({
      operator_health: 'degraded',
      conditions: ['wa_link_down', 'evolution_circuit_open'],
    });
  });
});
