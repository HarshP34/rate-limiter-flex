import type { RateLimiterOptions, IAlgorithm } from './types/index';
import { FixedWindowAlgorithm } from './algorithms/fixed-window';
import { SlidingWindowLogAlgorithm } from './algorithms/sliding-window-log';
import { SlidingWindowCounterAlgorithm } from './algorithms/sliding-window-counter';
import { TokenBucketAlgorithm } from './algorithms/token-bucket';

function resolveAlgorithm(type: RateLimiterOptions['algorithm']): IAlgorithm {
  switch (type) {
    case 'fixed-window':
      return new FixedWindowAlgorithm();
    case 'sliding-window-log':
      return new SlidingWindowLogAlgorithm();
    case 'sliding-window-counter':
      return new SlidingWindowCounterAlgorithm();
    case 'token-bucket':
      return new TokenBucketAlgorithm();
  }
}

export function resolveOptions(options: RateLimiterOptions): Required<
  Pick<RateLimiterOptions, 'keyGenerator' | 'skip'>
> & RateLimiterOptions {
  return {
    keyGenerator: options.keyGenerator ?? ((req) => {
      // Express-style: req.ip; Fastify-style: req.socket.remoteAddress
      const r = req as unknown as Record<string, unknown>;
      return (r['ip'] as string | undefined)
        ?? ((r['socket'] as Record<string, unknown> | undefined)?.['remoteAddress'] as string | undefined)
        ?? 'unknown';
    }),
    skip: options.skip ?? (() => false),
    ...options,
  };
}

export { resolveAlgorithm };
