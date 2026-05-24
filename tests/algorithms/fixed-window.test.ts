import { FixedWindowAlgorithm } from '../../src/algorithms/fixed-window';
import { MemoryStore } from '../../src/storage/memory.store';
import type { RateLimiterOptions } from '../../src/types';

function makeOptions(overrides: Partial<RateLimiterOptions> = {}): RateLimiterOptions {
  return {
    algorithm: 'fixed-window',
    store: new MemoryStore(),
    limit: 5,
    windowMs: 60_000,
    ...overrides,
  };
}

describe('FixedWindowAlgorithm', () => {
  let algo: FixedWindowAlgorithm;

  beforeEach(() => {
    algo = new FixedWindowAlgorithm();
  });

  it('allows requests within the limit', async () => {
    const opts = makeOptions();
    for (let i = 1; i <= 5; i++) {
      const result = await algo.check('user1', opts);
      expect(result.allowed).toBe(true);
      expect(result.remaining).toBe(5 - i);
    }
  });

  it('blocks the (limit+1)th request', async () => {
    const opts = makeOptions();
    for (let i = 0; i < 5; i++) await algo.check('user1', opts);
    const result = await algo.check('user1', opts);
    expect(result.allowed).toBe(false);
    expect(result.remaining).toBe(0);
    expect(result.retryAfter).toBeGreaterThan(0);
  });

  it('isolates different keys', async () => {
    const opts = makeOptions({ limit: 1 });
    await algo.check('userA', opts);
    const result = await algo.check('userB', opts);
    expect(result.allowed).toBe(true);
  });

  it('returns correct headers info', async () => {
    const opts = makeOptions({ limit: 10 });
    const result = await algo.check('user1', opts);
    expect(result.limit).toBe(10);
    expect(result.resetTime).toBeGreaterThan(Math.floor(Date.now() / 1000));
  });
});
