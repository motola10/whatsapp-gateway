import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';

import { OperatorHealthService } from './operator-health.service';

function makeConfigService(intervalSeconds = 3600): ConfigService {
  return {
    get: jest.fn().mockReturnValue(intervalSeconds),
  } as unknown as ConfigService;
}

describe('OperatorHealthService', () => {
  let service: OperatorHealthService;
  let logSpy: jest.SpyInstance;

  beforeEach(async () => {
    jest.useFakeTimers();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        OperatorHealthService,
        { provide: ConfigService, useValue: makeConfigService(3600) },
      ],
    }).compile();

    service = module.get(OperatorHealthService);
    service.onModuleInit();

    logSpy = jest.spyOn(service['logger'], 'log');
  });

  afterEach(() => {
    service.onModuleDestroy();
    jest.useRealTimers();
  });

  describe('getState()', () => {
    it('returns healthy with no conditions initially', () => {
      expect(service.getState()).toEqual({ healthy: true, conditions: [] });
    });
  });

  describe('markDegraded()', () => {
    it('records the condition and emits a degraded log', () => {
      service.markDegraded('wa_link_down');
      expect(service.getState()).toEqual({
        healthy: false,
        conditions: ['wa_link_down'],
      });
      expect(logSpy).toHaveBeenCalledTimes(1);
      expect(logSpy).toHaveBeenCalledWith({
        event: 'operator.health.degraded',
        condition: 'wa_link_down',
      });
    });

    it('is idempotent — double-mark does not duplicate state or log', () => {
      service.markDegraded('wa_link_down');
      service.markDegraded('wa_link_down');
      expect(service.getState().conditions).toEqual(['wa_link_down']);
      expect(logSpy).toHaveBeenCalledTimes(1);
    });

    it('can track multiple distinct conditions', () => {
      service.markDegraded('wa_link_down');
      service.markDegraded('evolution_circuit_open');
      const { healthy, conditions } = service.getState();
      expect(healthy).toBe(false);
      expect(conditions).toHaveLength(2);
      expect(conditions).toContain('wa_link_down');
      expect(conditions).toContain('evolution_circuit_open');
    });
  });

  describe('clearDegraded()', () => {
    it('removes condition and emits a recovered log', () => {
      service.markDegraded('wa_link_down');
      logSpy.mockClear();
      service.clearDegraded('wa_link_down');
      expect(service.getState()).toEqual({ healthy: true, conditions: [] });
      expect(logSpy).toHaveBeenCalledTimes(1);
      expect(logSpy).toHaveBeenCalledWith({
        event: 'operator.health.recovered',
        condition: 'wa_link_down',
      });
    });

    it('is idempotent — clearing an inactive condition is a no-op', () => {
      service.clearDegraded('wa_link_down');
      expect(logSpy).not.toHaveBeenCalled();
      expect(service.getState()).toEqual({ healthy: true, conditions: [] });
    });

    it('returns to healthy only when all conditions are cleared', () => {
      service.markDegraded('wa_link_down');
      service.markDegraded('evolution_circuit_open');
      service.clearDegraded('wa_link_down');
      expect(service.getState().healthy).toBe(false);
      service.clearDegraded('evolution_circuit_open');
      expect(service.getState().healthy).toBe(true);
    });
  });

  describe('heartbeat', () => {
    it('emits a heartbeat log on the configured interval', () => {
      logSpy.mockClear();
      jest.advanceTimersByTime(3600 * 1000);
      expect(logSpy).toHaveBeenCalledTimes(1);
      const call = logSpy.mock.calls[0][0] as Record<string, unknown>;
      expect(call['event']).toBe('heartbeat');
      expect(call['status']).toBe('ok');
      expect(typeof call['uptimeSeconds']).toBe('number');
      expect(call['conditions']).toEqual([]);
    });

    it('heartbeat carries degraded status and conditions when degraded', () => {
      service.markDegraded('wa_link_down');
      logSpy.mockClear();
      jest.advanceTimersByTime(3600 * 1000);
      const call = logSpy.mock.calls[0][0] as Record<string, unknown>;
      expect(call['event']).toBe('heartbeat');
      expect(call['status']).toBe('degraded');
      expect(call['conditions']).toContain('wa_link_down');
    });

    it('clears the timer on destroy (no pending timer after destroy)', () => {
      const clearSpy = jest.spyOn(globalThis, 'clearInterval');
      service.onModuleDestroy();
      expect(clearSpy).toHaveBeenCalled();
      clearSpy.mockRestore();
      // calling destroy twice is safe
      expect(() => service.onModuleDestroy()).not.toThrow();
    });
  });
});
