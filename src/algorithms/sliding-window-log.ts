import type { IAlgorithm, RateLimiterOptions, RateLimitInfo } from '../types/index';

export class SlidingWindowLogAlgorithm implements IAlgorithm {
  async check(
    key: string,
    options: RateLimiterOptions,
  ): Promise<RateLimitInfo & { allowed: boolean }> {
    const store = options.store;
    const now = Date.now();
    const storeKey = `rl:swl:${key}`;

    const count = await store.addToLog(storeKey, now, options.windowMs);
    const allowed = count <= options.limit;
    const remaining = Math.max(0, options.limit - count);
    const resetTime = Math.ceil((now + options.windowMs) / 1000);

    if (!allowed) {
      // Roll back the log entry we just added since request is blocked
      await store.removeOldLogs(storeKey, now + 1);
    }

    return {
      limit: options.limit,
      remaining: allowed ? remaining : 0,
      resetTime,
      allowed,
      retryAfter: allowed ? undefined : Math.ceil(options.windowMs / 1000),
    };
  }
}
