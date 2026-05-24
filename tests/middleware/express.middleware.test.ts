import { createExpressRateLimiter } from '../../src/middleware/express.middleware';
import { MemoryStore } from '../../src/storage/memory.store';
import type { RateLimiterOptions } from '../../src/types';

function makeMocks() {
  const req: Record<string, unknown> = { ip: '127.0.0.1' };
  const headers: Record<string, string | number> = {};
  let statusCode = 200;
  let body: unknown = null;

  const res = {
    setHeader: (k: string, v: string | number) => { headers[k] = v; },
    status: (code: number) => { statusCode = code; return res; },
    json: (b: unknown) => { body = b; },
  };
  const next = jest.fn();
  return { req, res, headers, getStatus: () => statusCode, getBody: () => body, next };
}

function makeOptions(overrides: Partial<RateLimiterOptions> = {}): RateLimiterOptions {
  return {
    algorithm: 'fixed-window',
    store: new MemoryStore(),
    limit: 3,
    windowMs: 60_000,
    ...overrides,
  };
}

describe('Express middleware', () => {
  it('calls next() for allowed requests', async () => {
    const { req, res, next } = makeMocks();
    const mw = createExpressRateLimiter(makeOptions());
    await mw(req as never, res as never, next);
    expect(next).toHaveBeenCalled();
  });

  it('sets X-RateLimit headers on allowed request', async () => {
    const { req, res, next, headers } = makeMocks();
    const mw = createExpressRateLimiter(makeOptions({ limit: 10 }));
    await mw(req as never, res as never, next);
    expect(headers['X-RateLimit-Limit']).toBe(10);
    expect(headers['X-RateLimit-Remaining']).toBe(9);
    expect(headers['X-RateLimit-Reset']).toBeGreaterThan(0);
  });

  it('returns 429 when limit exceeded', async () => {
    const opts = makeOptions({ limit: 1 });
    const mw = createExpressRateLimiter(opts);
    const { req, res, next } = makeMocks();
    await mw(req as never, res as never, next); // consume limit
    next.mockReset();

    const m2 = makeMocks();
    await mw(m2.req as never, m2.res as never, m2.next);
    expect(m2.getStatus()).toBe(429);
    expect(m2.next).not.toHaveBeenCalled();
    expect(m2.headers['Retry-After']).toBeGreaterThan(0);
  });

  it('skips rate limiting when skip() returns true', async () => {
    const opts = makeOptions({ limit: 1, skip: () => true });
    const mw = createExpressRateLimiter(opts);
    for (let i = 0; i < 5; i++) {
      const { req, res, next } = makeMocks();
      await mw(req as never, res as never, next);
      expect(next).toHaveBeenCalled();
    }
  });

  it('uses custom keyGenerator', async () => {
    const store = new MemoryStore();
    const opts = makeOptions({
      limit: 1,
      store,
      keyGenerator: (req) => ((req as unknown) as Record<string, unknown>)['userId'] as string,
    });
    const mw = createExpressRateLimiter(opts);

    const { req: r1, res: res1, next: n1 } = makeMocks();
    (r1 as Record<string, unknown>)['userId'] = 'alice';
    await mw(r1 as never, res1 as never, n1);
    expect(n1).toHaveBeenCalled();

    const { req: r2, res: res2, next: n2 } = makeMocks();
    (r2 as Record<string, unknown>)['userId'] = 'alice';
    await mw(r2 as never, res2 as never, n2);
    expect(n2).not.toHaveBeenCalled(); // alice hit her limit

    const { req: r3, res: res3, next: n3 } = makeMocks();
    (r3 as Record<string, unknown>)['userId'] = 'bob';
    await mw(r3 as never, res3 as never, n3);
    expect(n3).toHaveBeenCalled(); // bob is unaffected
  });

  it('calls onLimitReached instead of default 429 handler', async () => {
    const onLimitReached = jest.fn();
    const opts = makeOptions({ limit: 1, onLimitReached });
    const mw = createExpressRateLimiter(opts);
    const { req, res, next } = makeMocks();
    await mw(req as never, res as never, next);
    const { req: r2, res: res2, next: n2 } = makeMocks();
    await mw(r2 as never, res2 as never, n2);
    expect(onLimitReached).toHaveBeenCalledTimes(1);
  });
});
