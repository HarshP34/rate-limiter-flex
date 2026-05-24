import { TokenBucketAlgorithm } from '../../src/algorithms/token-bucket';
import { MemoryStore } from '../../src/storage/memory.store';
import type { RateLimiterOptions } from '../../src/types';

function makeOptions(overrides: Partial<RateLimiterOptions> = {}): RateLimiterOptions {
  return {
    algorithm: 'token-bucket',
    store: new MemoryStore(),
    limit: 3,
    windowMs: 1000,
    refillRate: 3,
    ...overrides,
  };
}

describe('TokenBucketAlgorithm', () => {
  let algo: TokenBucketAlgorithm;

  beforeEach(() => {
    algo = new TokenBucketAlgorithm();
  });

  it('allows burst up to capacity', async () => {
    const opts = makeOptions();
    for (let i = 0; i < 3; i++) {
      const result = await algo.check('user1', opts);
      expect(result.allowed).toBe(true);
    }
  });

  it('blocks when bucket is empty', async () => {
    const opts = makeOptions();
    for (let i = 0; i < 3; i++) await algo.check('user1', opts);
    const result = await algo.check('user1', opts);
    expect(result.allowed).toBe(false);
    expect(result.retryAfter).toBeGreaterThan(0);
  });

  it('refills tokens over time', async () => {
    const opts = makeOptions({ limit: 1, refillRate: 10, windowMs: 1000 });
    await algo.check('user1', opts); // consume the 1 token

    await new Promise((r) => setTimeout(r, 150)); // 150ms * 10/s = 1.5 tokens refilled
    const result = await algo.check('user1', opts);
    expect(result.allowed).toBe(true);
  });

  it('does not exceed capacity on refill', async () => {
    const opts = makeOptions({ limit: 5, refillRate: 100 });
    await new Promise((r) => setTimeout(r, 100));
    const result = await algo.check('user1', opts);
    expect(result.remaining).toBeLessThanOrEqual(4); // consumed 1, cap at 5
  });

  it('isolates keys', async () => {
    const opts = makeOptions({ limit: 1 });
    await algo.check('keyA', opts);
    const result = await algo.check('keyB', opts);
    expect(result.allowed).toBe(true);
  });
});
