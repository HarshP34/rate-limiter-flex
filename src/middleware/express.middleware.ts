import type { Request, Response, NextFunction } from 'express';
import type { RateLimiterOptions, ExpressMiddleware } from '../types/index';
import { resolveAlgorithm, resolveOptions } from '../rate-limiter';

export function createExpressRateLimiter(options: RateLimiterOptions): ExpressMiddleware {
  const resolved = resolveOptions(options);
  const algorithm = resolveAlgorithm(options.algorithm);

  return async function rateLimiterMiddleware(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    if (resolved.skip(req)) {
      next();
      return;
    }

    const key = resolved.keyGenerator(req);
    const info = await algorithm.check(key, resolved);

    res.setHeader('X-RateLimit-Limit', info.limit);
    res.setHeader('X-RateLimit-Remaining', info.remaining);
    res.setHeader('X-RateLimit-Reset', info.resetTime);

    if (!info.allowed) {
      res.setHeader('Retry-After', info.retryAfter ?? 1);

      if (resolved.onLimitReached) {
        resolved.onLimitReached(req, res, info);
        return;
      }

      res.status(429).json({ error: 'Too Many Requests', retryAfter: info.retryAfter ?? 1 });
      return;
    }

    next();
  };
}
