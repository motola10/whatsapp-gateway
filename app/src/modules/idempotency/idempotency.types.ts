/**
 * 3-state idempotency record (D10) — never a boolean. This story only ever
 * writes 'seen'; 'processing'/'done' transitions belong to Epic 2's worker.
 */
export type IdempotencyState = 'seen' | 'processing' | 'done';
