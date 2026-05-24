import express from 'express';
import Redis from 'ioredis';
import {
  createExpressRateLimiter,
  RedisStore,
  byIp,
  byUserId,
  byApiKey,
  combined,
  byRoute,
} from '../src/index';

const app = express();
app.use(express.json());

// ─── Redis client ─────────────────────────────────────────────────────────────
// Reads connection config from environment variables so nothing is hardcoded.
// Set these before starting the server:
//   REDIS_HOST   (default: 127.0.0.1)
//   REDIS_PORT   (default: 6379)
//   REDIS_PASS   (default: none)
//   REDIS_DB     (default: 0)
const redis = new Redis({
  host: process.env['REDIS_HOST'] ?? '127.0.0.1',
  port: parseInt(process.env['REDIS_PORT'] ?? '6379', 10),
  password: process.env['REDIS_PASS'] ?? undefined,
  db: parseInt(process.env['REDIS_DB'] ?? '0', 10),
  // Reconnect automatically — rate limiter will keep working after a blip
  retryStrategy: (times) => Math.min(times * 100, 3000),
  lazyConnect: true,
});

redis.on('connect', () => console.log('[redis] connected'));
redis.on('error', (err) => console.error('[redis] error:', err.message));

// Single shared RedisStore used by every limiter below.
// keyPrefix namespaces all rate-limiter keys so they never clash
// with other keys your app stores in the same Redis database.
const store = new RedisStore(redis, { keyPrefix: 'netra' });

// ─── 1. Fixed Window ─────────────────────────────────────────────────────────
// Simple counter per IP that resets every full minute.
// Redis key: demo:fw:127.0.0.1:1746540000000  (TTL = windowMs)
const fixedWindowLimiter = createExpressRateLimiter({
  algorithm: 'fixed-window',
  store,
  limit: 5,
  windowMs: 60_000,
  keyGenerator: byIp(),
});

app.get('/api/fixed-window', fixedWindowLimiter, (_req, res) => {
  res.json({
    message: 'Fixed Window: request allowed',
    algorithm: 'fixed-window',
    note: '5 req/min per IP. Counter resets hard at window boundary.',
  });
});

// ─── 2. Sliding Window Log ────────────────────────────────────────────────────
// Sorted set of exact timestamps — most accurate, slightly more Redis memory.
// Redis key: demo:swl:127.0.0.1  (sorted set, TTL = windowMs)
const slidingWindowLogLimiter = createExpressRateLimiter({
  algorithm: 'sliding-window-log',
  store,
  limit: 5,
  windowMs: 60_000,
  keyGenerator: byUserId('user.id'), // falls back to IP for unauthenticated requests
});

app.get('/api/sliding-window-log', slidingWindowLogLimiter, (_req, res) => {
  res.json({
    message: 'Sliding Window Log: request allowed',
    algorithm: 'sliding-window-log',
    note: '5 req in any rolling 60s window, keyed by user.id (falls back to IP).',
  });
});

// ─── 3. Sliding Window Counter ────────────────────────────────────────────────
// Blends current + previous window counters — approximate but cheapest on Redis.
// Redis keys: demo:swc:key:currWindowStart  +  demo:swc:key:prevWindowStart
const slidingWindowCounterLimiter = createExpressRateLimiter({
  algorithm: 'sliding-window-counter',
  store,
  limit: 10,
  windowMs: 30_000,
  keyGenerator: byApiKey('x-api-key'), // falls back to IP
});

app.get('/api/sliding-window-counter', slidingWindowCounterLimiter, (_req, res) => {
  res.json({
    message: 'Sliding Window Counter: request allowed',
    algorithm: 'sliding-window-counter',
    note: '10 req/30s keyed by x-api-key header. Approximate (weighted blend).',
  });
});

// ─── 4. Token Bucket ──────────────────────────────────────────────────────────
// Hash in Redis holds {tokens, lastRefill}. Refills at 2 tokens/sec up to 10.
// Redis key: demo:tb:127.0.0.1  (hash, TTL = windowMs * 2)
const tokenBucketLimiter = createExpressRateLimiter({
  algorithm: 'token-bucket',
  store,
  limit: 10,        // bucket capacity
  windowMs: 60_000,
  refillRate: 2,    // 2 tokens/sec
  keyGenerator: byIp(),
});

app.get('/api/token-bucket', tokenBucketLimiter, (_req, res) => {
  res.json({
    message: 'Token Bucket: request allowed',
    algorithm: 'token-bucket',
    note: 'Bucket capacity 10, refills 2/sec. Burst of 10 allowed, then smoothed.',
  });
});

// ─── 5. Combined key: per-user per-route ─────────────────────────────────────
// Each user gets their own counter on this route specifically.
// Redis key example: demo:fw:alice:GET:/api/orders
const perUserPerRouteLimiter = createExpressRateLimiter({
  algorithm: 'sliding-window-log',
  store,
  limit: 3,
  windowMs: 60_000,
  keyGenerator: combined(byUserId('user.id'), byRoute()),
});

app.get('/api/orders', perUserPerRouteLimiter, (_req, res) => {
  res.json({
    message: 'Orders: request allowed',
    algorithm: 'sliding-window-log + combined key',
    note: '3 req/min per (user × route). Different users never share quota.',
  });
});

// ─── 6. Custom 429 handler ───────────────────────────────────────────────────
const strictLimiter = createExpressRateLimiter({
  algorithm: 'fixed-window',
  store,
  limit: 2,
  windowMs: 60_000,
  keyGenerator: byIp(),
  onLimitReached: (_req, res, info) => {
    const expressRes = res as express.Response;
    expressRes.status(429).json({
      error: 'Slow down!',
      retryAfter: info.retryAfter,
      limit: info.limit,
      resetAt: new Date(info.resetTime * 1000).toISOString(),
    });
  },
});

app.get('/api/strict', strictLimiter, (_req, res) => {
  res.json({
    message: 'Strict endpoint: request allowed',
    note: 'Only 2 req/min. Custom 429 body with ISO reset timestamp.',
  });
});

// ─── Health check (no rate limit) ────────────────────────────────────────────
app.get('/health', (_req, res) => res.json({ status: 'ok' }));

// ─── Global error handler ─────────────────────────────────────────────────────
app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error(err);
  res.status(500).json({ error: 'Internal Server Error' });
});

// ─── Start ────────────────────────────────────────────────────────────────────
const PORT = process.env['PORT'] ?? 3006;

redis.connect().then(() => {
  app.listen(PORT, () => {
    console.log(`\nDemo server running on http://localhost:${PORT}\n`);
    console.log('Routes:');
    console.log('  GET /api/fixed-window           — Fixed Window       (5 req/min, by IP)');
    console.log('  GET /api/sliding-window-log     — Sliding Window Log (5 req/min, by user.id)');
    console.log('  GET /api/sliding-window-counter — Sliding Window Counter (10 req/30s, by API key)');
    console.log('  GET /api/token-bucket           — Token Bucket       (burst 10, refill 2/s, by IP)');
    console.log('  GET /api/orders                 — Combined key       (3 req/min per user × route)');
    console.log('  GET /api/strict                 — Custom 429 handler (2 req/min, by IP)');
    console.log('  GET /health                     — No rate limit');
  });
}).catch((err) => {
  console.error('[redis] failed to connect on startup:', err.message);
  process.exit(1);
});

// Graceful shutdown — close Redis when the process stops
process.on('SIGTERM', () => redis.quit());
process.on('SIGINT', () => redis.quit());

export default app;
