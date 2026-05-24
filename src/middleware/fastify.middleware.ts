import type { FastifyRequest, FastifyReply } from 'fastify';
import type { RateLimiterOptions, FastifyMiddleware } from '../types/index';
import { resolveAlgorithm, resolveOptions } from '../rate-limiter';

export function createFastifyRateLimiter(options: RateLimiterOptions): FastifyMiddleware {
  const resolved = resolveOptions(options);
  const algorithm = resolveAlgorithm(options.algorithm);

  return async function rateLimiterHook(
    req: FastifyRequest,
    reply: FastifyReply,
  ): Promise<void> {
    if (resolved.skip(req)) return;

    const key = resolved.keyGenerator(req);
    const info = await algorithm.check(key, resolved);

    reply.header('X-RateLimit-Limit', info.limit);
    reply.header('X-RateLimit-Remaining', info.remaining);
    reply.header('X-RateLimit-Reset', info.resetTime);

    if (!info.allowed) {
      reply.header('Retry-After', info.retryAfter ?? 1);

      if (resolved.onLimitReached) {
        resolved.onLimitReached(req, reply, info);
        return;
      }

      reply.status(429).send({ error: 'Too Many Requests', retryAfter: info.retryAfter ?? 1 });
    }
  };
}
