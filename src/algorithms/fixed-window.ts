import type { IAlgorithm, RateLimiterOptions, RateLimitInfo } from '../types/index';

export class FixedWindowAlgorithm implements IAlgorithm {
  async check(
    key: string,
    options: RateLimiterOptions,
  ): Promise<RateLimitInfo & { allowed: boolean }> {
    const store = options.store;
    const windowStart = Math.floor(Date.now() / options.windowMs) * options.windowMs;
    const storeKey = `rl:fw:${key}:${windowStart}`;

    const { count, resetTime } = await store.increment(storeKey, options.windowMs);
    const remaining = Math.max(0, options.limit - count);
    const allowed = count <= options.limit;

    return {
      limit: options.limit,
      remaining,
      resetTime,
      allowed,
      retryAfter: allowed ? undefined : resetTime - Math.floor(Date.now() / 1000),
    };
  }
}
