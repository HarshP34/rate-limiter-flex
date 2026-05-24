import { RedisStore } from '../../src/storage/redis.store';
import type { RedisClientLike } from '../../src/types';

/**
 * In-memory Redis double that correctly executes the three Lua scripts
 * RedisStore relies on, plus bare GET/SET/HGETALL.
 * This avoids needing a real Redis process in unit tests.
 */
class FakeRedisClient implements RedisClientLike {
  private strings = new Map<string, { value: string; expiresAt: number }>();
  private sortedSets = new Map<string, Map<string, number>>(); // key → member→score
  private hashes = new Map<string, Map<string, string>>();
  private ttls = new Map<string, number>(); // key → expiresAt ms

  private isExpired(key: string): boolean {
    const exp = this.ttls.get(key);
    return exp !== undefined && Date.now() >= exp;
  }

  private pexpire(key: string, ms: number): void {
    this.ttls.set(key, Date.now() + ms);
  }

  private pttl(key: string): number {
    const exp = this.ttls.get(key);
    if (exp === undefined) return -1;
    return Math.max(0, exp - Date.now());
  }

  async get(key: string): Promise<string | null> {
    if (this.isExpired(key)) { this.strings.delete(key); return null; }
    return this.strings.get(key)?.value ?? null;
  }

  async set(key: string, value: string, _px: 'PX', ttlMs: number): Promise<unknown> {
    this.strings.set(key, { value, expiresAt: Date.now() + ttlMs });
    this.pexpire(key, ttlMs);
    return 'OK';
  }

  async del(key: string): Promise<unknown> {
    this.strings.delete(key);
    this.sortedSets.delete(key);
    this.hashes.delete(key);
    this.ttls.delete(key);
    return 1;
  }

  async hgetall(key: string): Promise<Record<string, string> | null> {
    if (this.isExpired(key)) { this.hashes.delete(key); return null; }
    const map = this.hashes.get(key);
    if (!map) return null;
    return Object.fromEntries(map);
  }

  async eval(script: string, _numkeys: number, ...args: (string | number)[]): Promise<unknown> {
    const key = String(args[0]);

    // INCREMENT_SCRIPT — detectable by 'INCR' presence
    if (script.includes("redis.call('INCR'")) {
      const windowMs = Number(args[1]);
      const now = Number(args[2]);
      const current = this.strings.get(key);
      let count: number;
      if (!current || this.isExpired(key)) {
        count = 1;
        this.strings.set(key, { value: '1', expiresAt: Date.now() + windowMs });
        this.pexpire(key, windowMs);
      } else {
        count = parseInt(current.value, 10) + 1;
        current.value = String(count);
      }
      const ttl = this.pttl(key);
      const resetTime = Math.ceil((now + ttl) / 1000);
      return [count, resetTime];
    }

    // ADD_LOG_SCRIPT — detectable by 'ZADD' presence
    if (script.includes("redis.call('ZADD'")) {
      const now = Number(args[1]);
      const windowMs = Number(args[2]);
      const cutoff = now - windowMs;
      let zset = this.sortedSets.get(key);
      if (!zset) { zset = new Map(); this.sortedSets.set(key, zset); }
      // prune old entries
      for (const [member, score] of zset) {
        if (score <= cutoff) zset.delete(member);
      }
      zset.set(String(now), now);
      this.pexpire(key, windowMs);
      return zset.size;
    }

    // SET_BUCKET_SCRIPT — detectable by 'HSET' presence
    if (script.includes("redis.call('HSET'")) {
      const tokens = String(args[1]);
      const lastRefill = String(args[2]);
      const ttlMs = Number(args[3]);
      let hash = this.hashes.get(key);
      if (!hash) { hash = new Map(); this.hashes.set(key, hash); }
      hash.set('tokens', tokens);
      hash.set('lastRefill', lastRefill);
      this.pexpire(key, ttlMs);
      return 1;
    }

    // REMOVE_OLD_LOGS_SCRIPT
    if (script.includes('ZREMRANGEBYSCORE')) {
      const before = Number(args[1]);
      const zset = this.sortedSets.get(key);
      if (zset) {
        for (const [member, score] of zset) {
          if (score <= before) zset.delete(member);
        }
      }
      return 1;
    }

    throw new Error(`FakeRedisClient: unrecognised eval script:\n${script}`);
  }

  /** Test helper: returns the raw TTL remaining on a key in ms, or -1 if not set. */
  getRemainingTtl(key: string): number {
    return this.pttl(key);
  }
}

function makeStore(keyPrefix?: string) {
  const client = new FakeRedisClient();
  return { store: new RedisStore(client, { keyPrefix }), client };
}

describe('RedisStore', () => {
  describe('increment', () => {
    it('starts at 1', async () => {
      const { store } = makeStore();
      const result = await store.increment('key1', 10_000);
      expect(result.count).toBe(1);
    });

    it('increments within same window', async () => {
      const { store } = makeStore();
      await store.increment('key1', 10_000);
      const result = await store.increment('key1', 10_000);
      expect(result.count).toBe(2);
    });

    it('returns a resetTime in the future', async () => {
      const { store } = makeStore();
      const result = await store.increment('key1', 10_000);
      expect(result.resetTime).toBeGreaterThan(Math.floor(Date.now() / 1000));
    });

    it('isolates different keys', async () => {
      const { store } = makeStore();
      await store.increment('keyA', 10_000);
      const result = await store.increment('keyB', 10_000);
      expect(result.count).toBe(1);
    });

    it('TTL is set on the key', async () => {
      const { store, client } = makeStore();
      await store.increment('key1', 10_000);
      expect(client.getRemainingTtl('rlf:key1')).toBeGreaterThan(0);
    });
  });

  describe('set', () => {
    it('stores value with millisecond TTL', async () => {
      const { store, client } = makeStore();
      await store.set('mykey', 5, 10_000);
      expect(await store.get('mykey')).toBe(5);
      expect(client.getRemainingTtl('rlf:mykey')).toBeGreaterThan(0);
    });
  });

  describe('addToLog', () => {
    it('counts entries within the window', async () => {
      const { store } = makeStore();
      const now = Date.now();
      const count = await store.addToLog('log1', now, 60_000);
      expect(count).toBe(1);
    });

    it('prunes entries older than the window', async () => {
      const { store } = makeStore();
      const now = Date.now();
      await store.addToLog('log1', now - 70_000, 60_000); // outside window
      const count = await store.addToLog('log1', now, 60_000);
      expect(count).toBe(1);
    });

    it('TTL is refreshed on each call', async () => {
      const { store, client } = makeStore();
      const now = Date.now();
      await store.addToLog('log1', now, 60_000);
      expect(client.getRemainingTtl('rlf:log1')).toBeGreaterThan(0);
    });
  });

  describe('removeOldLogs', () => {
    it('removes entries before the given threshold', async () => {
      const { store } = makeStore();
      const now = Date.now();
      await store.addToLog('log2', now - 5_000, 60_000);
      await store.addToLog('log2', now, 60_000);
      await store.removeOldLogs('log2', now + 1); // removes entries with score <= now
      const count = await store.addToLog('log2', now + 2, 60_000);
      expect(count).toBe(1);
    });
  });

  describe('token bucket', () => {
    it('returns null for unknown key', async () => {
      const { store } = makeStore();
      expect(await store.getTokenBucket('tb1')).toBeNull();
    });

    it('persists and retrieves state', async () => {
      const { store } = makeStore();
      await store.setTokenBucket('tb1', { tokens: 7.5, lastRefill: 1000 }, 60_000);
      const state = await store.getTokenBucket('tb1');
      expect(state?.tokens).toBeCloseTo(7.5);
      expect(state?.lastRefill).toBe(1000);
    });

    it('TTL is set atomically with the bucket write', async () => {
      const { store, client } = makeStore();
      await store.setTokenBucket('tb1', { tokens: 5, lastRefill: Date.now() }, 60_000);
      // TTL must be present — proves the atomic Lua script ran correctly
      expect(client.getRemainingTtl('rlf:tb1')).toBeGreaterThan(0);
    });
  });

  describe('keyPrefix', () => {
    it('defaults to "rlf"', async () => {
      const { store, client } = makeStore();
      await store.increment('user1', 10_000);
      // the key in Redis must carry the prefix
      expect(client.getRemainingTtl('rlf:user1')).toBeGreaterThan(0);
    });

    it('namespaces keys so two stores on the same client do not collide', async () => {
      const client = new FakeRedisClient();
      const storeA = new RedisStore(client, { keyPrefix: 'svcA' });
      const storeB = new RedisStore(client, { keyPrefix: 'svcB' });

      await storeA.increment('user1', 10_000);
      await storeA.increment('user1', 10_000); // svcA:user1 = 2

      const result = await storeB.increment('user1', 10_000); // svcB:user1 starts fresh
      expect(result.count).toBe(1);
    });
  });
});
