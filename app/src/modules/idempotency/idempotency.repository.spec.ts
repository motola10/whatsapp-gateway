import type Redis from 'ioredis';

import { IdempotencyRepository } from './idempotency.repository';

function makeRepository(
  setImpl: jest.Mock,
  delImpl: jest.Mock = jest.fn(),
): IdempotencyRepository {
  const redis = { set: setImpl, del: delImpl } as unknown as Redis;
  return new IdempotencyRepository(redis);
}

describe('IdempotencyRepository', () => {
  it('claims seen state and returns true on first SET (NX succeeds, OK)', async () => {
    const set = jest.fn().mockResolvedValue('OK');
    const repo = makeRepository(set);

    const result = await repo.markSeenIfNew('3EB0FACE1234567890AB', 86400);

    expect(result).toBe(true);
    expect(set).toHaveBeenCalledWith(
      'idemp:3EB0FACE1234567890AB',
      'seen',
      'EX',
      86400,
      'NX',
    );
  });

  it('returns false when the key already exists (NX fails, null)', async () => {
    const set = jest.fn().mockResolvedValue(null);
    const repo = makeRepository(set);

    const result = await repo.markSeenIfNew('3EB0FACE1234567890AB', 86400);

    expect(result).toBe(false);
  });

  it('deleteSeen removes the idemp key so redelivery can re-claim (F9 rollback)', async () => {
    const del = jest.fn().mockResolvedValue(1);
    const repo = makeRepository(jest.fn(), del);

    await repo.deleteSeen('3EB0FACE1234567890AB');

    expect(del).toHaveBeenCalledWith('idemp:3EB0FACE1234567890AB');
  });

  it('mandatory single-effect: second call for the same id returns false', async () => {
    const set = jest
      .fn()
      .mockResolvedValueOnce('OK')
      .mockResolvedValueOnce(null);
    const repo = makeRepository(set);

    const first = await repo.markSeenIfNew('dup-id', 86400);
    const second = await repo.markSeenIfNew('dup-id', 86400);

    expect(first).toBe(true);
    expect(second).toBe(false);
    expect(set).toHaveBeenCalledTimes(2);
  });

  it('markProcessing writes processing state with correct key and TTL — no NX (unconditional overwrite)', async () => {
    const set = jest.fn().mockResolvedValue('OK');
    const repo = makeRepository(set);

    await repo.markProcessing('MSG-001', 86400);

    expect(set).toHaveBeenCalledWith(
      'idemp:MSG-001',
      'processing',
      'EX',
      86400,
    );
    expect(set.mock.calls[0]).toHaveLength(4);
  });

  it('markDone writes done state with correct key and TTL — no NX (unconditional overwrite)', async () => {
    const set = jest.fn().mockResolvedValue('OK');
    const repo = makeRepository(set);

    await repo.markDone('MSG-001', 86400);

    expect(set).toHaveBeenCalledWith('idemp:MSG-001', 'done', 'EX', 86400);
    expect(set.mock.calls[0]).toHaveLength(4);
  });
});
