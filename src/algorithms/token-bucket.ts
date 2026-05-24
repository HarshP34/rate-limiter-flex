import type { IAlgorithm, RateLimiterOptions, RateLimitInfo } from '../types/index';

export class TokenBucketAlgorithm implements IAlgorithm {
  async check(
    key: string,
    options: RateLimiterOptions,
  ): Promise<RateLimitInfo & { allowed: boolean }> {
    const store = options.store;
    const capacity = options.limit;
    const refillRate = options.refillRate ?? capacity / (options.windowMs / 1000);
    const now = Date.now();
    const storeKey = `rl:tb:${key}`;

    let state = await store.getTokenBucket(storeKey);

    if (!state) {
      state = { tokens: capacity, lastRefill: now };
    }

    const elapsed = (now - state.lastRefill) / 1000;
    const refilled = Math.min(capacity, state.tokens + elapsed * refillRate);

    const allowed = refilled >= 1;
    const newTokens = allowed ? refilled - 1 : refilled;

    await store.setTokenBucket(storeKey, { tokens: newTokens, lastRefill: now }, options.windowMs * 2);

    const secondsUntilToken = allowed ? 0 : Math.ceil((1 - refilled) / refillRate);
    const resetTime = Math.ceil((now + secondsUntilToken * 1000) / 1000);

    return {
      limit: capacity,
      remaining: Math.floor(newTokens),
      resetTime,
      allowed,
      retryAfter: allowed ? undefined : secondsUntilToken,
    };
  }
}
