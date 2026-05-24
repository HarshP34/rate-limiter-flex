import { SlidingWindowCounterAlgorithm } from '../../src/algorithms/sliding-window-counter';
import { MemoryStore } from '../../src/storage/memory.store';
import type { RateLimiterOptions } from '../../src/types';

function makeOptions(overrides: Partial<RateLimiterOptions> = {}): RateLimiterOptions {
  return {
    algorithm: 'sliding-window-counter',
    store: new MemoryStore(),
    limit: 5,
    windowMs: 1000,
    ...overrides,
  };
}

describe('SlidingWindowCounterAlgorithm', () => {
  let algo: SlidingWindowCounterAlgorithm;

  beforeEach(() => {
    algo = new SlidingWindowCounterAlgorithm();
  });

  it('allows requests within the limit', async () => {
    const opts = makeOptions();
    for (let i = 0; i < 5; i++) {
      const result = await algo.check('user1', opts);
      expect(result.allowed).toBe(true);
    }
  });

  it('blocks when limit is exceeded', async () => {
    const opts = makeOptions();
    for (let i = 0; i < 5; i++) await algo.check('user1', opts);
    const result = await algo.check('user1', opts);
    expect(result.allowed).toBe(false);
  });

  it('isolates different keys', async () => {
    const opts = makeOptions({ limit: 1 });
    await algo.check('keyA', opts);
    const result = await algo.check('keyB', opts);
    expect(result.allowed).toBe(true);
  });

  it('returns resetTime in the future', async () => {
    const opts = makeOptions();
    const result = await algo.check('user1', opts);
    expect(result.resetTime).toBeGreaterThan(Math.floor(Date.now() / 1000));
  });
});
