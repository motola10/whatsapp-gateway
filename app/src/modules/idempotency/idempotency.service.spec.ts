import { ConfigService } from '@nestjs/config';

import { AppConfig } from '../../config/configuration';
import { IdempotencyRepository } from './idempotency.repository';
import { IdempotencyService } from './idempotency.service';

function makeService(
  markSeenIfNew: jest.Mock,
  ttlSeconds = 86400,
  deleteSeen: jest.Mock = jest.fn().mockResolvedValue(undefined),
  markProcessing: jest.Mock = jest.fn().mockResolvedValue(undefined),
  markDone: jest.Mock = jest.fn().mockResolvedValue(undefined),
): IdempotencyService {
  const repository = {
    markSeenIfNew,
    deleteSeen,
    markProcessing,
    markDone,
  } as unknown as IdempotencyRepository;
  const configService = {
    get: jest.fn().mockReturnValue(ttlSeconds),
  } as unknown as ConfigService<AppConfig, true>;
  return new IdempotencyService(repository, configService);
}

describe('IdempotencyService', () => {
  it('reads idempotencyTtlSeconds from config once at construction', () => {
    const get = jest.fn().mockReturnValue(3600);
    const configService = { get } as unknown as ConfigService<AppConfig, true>;
    const repository = {
      markSeenIfNew: jest.fn(),
    } as unknown as IdempotencyRepository;

    new IdempotencyService(repository, configService);

    expect(get).toHaveBeenCalledWith('idempotencyTtlSeconds', {
      infer: true,
    });
  });

  it('delegates to repository.markSeenIfNew with the configured TTL', async () => {
    const markSeenIfNew = jest.fn().mockResolvedValue(true);
    const service = makeService(markSeenIfNew, 86400);

    const result = await service.isNewMessage('msg-1');

    expect(result).toBe(true);
    expect(markSeenIfNew).toHaveBeenCalledWith('msg-1', 86400);
  });

  it('rollbackSeen delegates to repository.deleteSeen with the same id (F9 fix)', async () => {
    const deleteSeen = jest.fn().mockResolvedValue(undefined);
    const service = makeService(jest.fn(), 86400, deleteSeen);

    await service.rollbackSeen('msg-to-rollback');

    expect(deleteSeen).toHaveBeenCalledWith('msg-to-rollback');
  });

  it('mandatory single-effect: returns true then false for the same id across two calls', async () => {
    const markSeenIfNew = jest
      .fn()
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    const service = makeService(markSeenIfNew);

    const first = await service.isNewMessage('dup-id');
    const second = await service.isNewMessage('dup-id');

    expect(first).toBe(true);
    expect(second).toBe(false);
  });

  it('markProcessing delegates to repository.markProcessing with stored TTL', async () => {
    const markProcessing = jest.fn().mockResolvedValue(undefined);
    const service = makeService(jest.fn(), 86400, jest.fn(), markProcessing);

    await service.markProcessing('MSG-002');

    expect(markProcessing).toHaveBeenCalledWith('MSG-002', 86400);
  });

  it('markDone delegates to repository.markDone with stored TTL', async () => {
    const markDone = jest.fn().mockResolvedValue(undefined);
    const service = makeService(
      jest.fn(),
      86400,
      jest.fn(),
      jest.fn(),
      markDone,
    );

    await service.markDone('MSG-003');

    expect(markDone).toHaveBeenCalledWith('MSG-003', 86400);
  });
});
