import type { IAlgorithm, RateLimiterOptions, RateLimitInfo } from '../types/index';

export class SlidingWindowCounterAlgorithm implements IAlgorithm {
  async check(
    key: string,
    options: RateLimiterOptions,
  ): Promise<RateLimitInfo & { allowed: boolean }> {
    const store = options.store;
    const now = Date.now();
    const { windowMs } = options;

    const currWindowStart = Math.floor(now / windowMs) * windowMs;
    const prevWindowStart = currWindowStart - windowMs;
    const elapsed = now - currWindowStart;

    const currKey = `rl:swc:${key}:${currWindowStart}`;
    const prevKey = `rl:swc:${key}:${prevWindowStart}`;

    const [currCount, prevCount] = await Promise.all([
      store.get(currKey).then((v) => v ?? 0),
      store.get(prevKey).then((v) => v ?? 0),
    ]);

    // Weighted approximation: blend previous window based on how much time elapsed
    const prevWeight = (windowMs - elapsed) / windowMs;
    const approximateCount = prevCount * prevWeight + currCount;

    const allowed = approximateCount < options.limit;
    const resetTime = Math.ceil((currWindowStart + windowMs) / 1000);

    if (allowed) {
      await store.increment(currKey, windowMs);
    }

    const remaining = Math.max(0, Math.floor(options.limit - approximateCount - (allowed ? 1 : 0)));

    return {
      limit: options.limit,
      remaining,
      resetTime,
      allowed,
      retryAfter: allowed ? undefined : resetTime - Math.floor(now / 1000),
    };
  }
}
