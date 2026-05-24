import { SlidingWindowLogAlgorithm } from '../../src/algorithms/sliding-window-log';
import { MemoryStore } from '../../src/storage/memory.store';
import type { RateLimiterOptions } from '../../src/types';

function makeOptions(overrides: Partial<RateLimiterOptions> = {}): RateLimiterOptions {
  return {
    algorithm: 'sliding-window-log',
    store: new MemoryStore(),
    limit: 3,
    windowMs: 1000,
    ...overrides,
  };
}

describe('SlidingWindowLogAlgorithm', () => {
  let algo: SlidingWindowLogAlgorithm;

  beforeEach(() => {
    algo = new SlidingWindowLogAlgorithm();
  });

  it('allows requests within the limit', async () => {
    const opts = makeOptions();
    for (let i = 0; i < 3; i++) {
      const result = await algo.check('user1', opts);
      expect(result.allowed).toBe(true);
    }
  });

  it('blocks when limit is reached', async () => {
    const opts = makeOptions();
    for (let i = 0; i < 3; i++) await algo.check('user1', opts);
    const result = await algo.check('user1', opts);
    expect(result.allowed).toBe(false);
    expect(result.remaining).toBe(0);
  });

  it('allows again after window expires', async () => {
    const opts = makeOptions({ windowMs: 100 });
    for (let i = 0; i < 3; i++) await algo.check('user1', opts);

    await new Promise((r) => setTimeout(r, 110));
    const result = await algo.check('user1', opts);
    expect(result.allowed).toBe(true);
  });

  it('slides correctly — old entries do not count', async () => {
    const opts = makeOptions({ limit: 2, windowMs: 200 });
    await algo.check('user1', opts);
    await algo.check('user1', opts);

    await new Promise((r) => setTimeout(r, 210));

    const result = await algo.check('user1', opts);
    expect(result.allowed).toBe(true);
  });
});
