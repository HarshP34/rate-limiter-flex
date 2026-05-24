import type { IStorage, TokenBucketState, RedisClientLike } from '../types/index';

// Atomically increment a counter and set TTL only on first write.
// Returns [count, resetTimeInSeconds].
const INCREMENT_SCRIPT = `
local key = KEYS[1]
local windowMs = tonumber(ARGV[1])
local now = tonumber(ARGV[2])
local count = redis.call('INCR', key)
if count == 1 then
  redis.call('PEXPIRE', key, windowMs)
end
local ttl = redis.call('PTTL', key)
if ttl < 0 then
  redis.call('PEXPIRE', key, windowMs)
  ttl = windowMs
end
local resetTime = math.ceil((now + ttl) / 1000)
return {count, resetTime}
`;

// Atomically prune old log entries, add current timestamp, refresh TTL.
// Returns the current count within the window.
const ADD_LOG_SCRIPT = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local windowMs = tonumber(ARGV[2])
local cutoff = now - windowMs
redis.call('ZREMRANGEBYSCORE', key, '-inf', cutoff)
redis.call('ZADD', key, now, now)
redis.call('PEXPIRE', key, windowMs)
return redis.call('ZCARD', key)
`;

// Atomically write token bucket state and set TTL in one script.
// Prevents the key from living forever if the process crashes between hmset and expire.
const SET_BUCKET_SCRIPT = `
local key = KEYS[1]
local tokens = ARGV[1]
local lastRefill = ARGV[2]
local ttlMs = tonumber(ARGV[3])
redis.call('HSET', key, 'tokens', tokens, 'lastRefill', lastRefill)
redis.call('PEXPIRE', key, ttlMs)
return 1
`;

// Atomically remove stale log entries for a key.
const REMOVE_OLD_LOGS_SCRIPT = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[1])
return 1
`;

export interface RedisStoreOptions {
  /**
   * Prefix applied to every key written to Redis.
   * Useful when sharing a Redis instance across multiple apps or services.
   * Default: "rlf" (rate-limiter-flex).
   *
   * @example "myapp" → keys look like "myapp:fw:127.0.0.1:1746540000"
   */
  keyPrefix?: string;
}

export class RedisStore implements IStorage {
  private readonly prefix: string;

  constructor(
    private readonly client: RedisClientLike,
    options: RedisStoreOptions = {},
  ) {
    this.prefix = options.keyPrefix ?? 'rlf';
  }

  private k(key: string): string {
    return `${this.prefix}:${key}`;
  }

  async increment(key: string, windowMs: number): Promise<{ count: number; resetTime: number }> {
    const now = Date.now();
    const result = (await this.client.eval(
      INCREMENT_SCRIPT,
      1,
      this.k(key),
      windowMs,
      now,
    )) as [number, number];
    return { count: result[0], resetTime: result[1] };
  }

  async get(key: string): Promise<number | null> {
    const val = await this.client.get(this.k(key));
    return val === null ? null : parseInt(val, 10);
  }

  async set(key: string, value: number, ttlMs: number): Promise<void> {
    await this.client.set(this.k(key), String(value), 'PX', ttlMs);
  }

  async addToLog(key: string, timestamp: number, windowMs: number): Promise<number> {
    return (await this.client.eval(
      ADD_LOG_SCRIPT,
      1,
      this.k(key),
      timestamp,
      windowMs,
    )) as number;
  }

  async removeOldLogs(key: string, before: number): Promise<void> {
    await this.client.eval(
      REMOVE_OLD_LOGS_SCRIPT,
      1,
      this.k(key),
      before - 1,
    );
  }

  async getTokenBucket(key: string): Promise<TokenBucketState | null> {
    const data = await this.client.hgetall(this.k(key));
    if (!data || !data['tokens']) return null;
    return {
      tokens: parseFloat(data['tokens']),
      lastRefill: parseInt(data['lastRefill'], 10),
    };
  }

  async setTokenBucket(key: string, state: TokenBucketState, ttlMs: number): Promise<void> {
    await this.client.eval(
      SET_BUCKET_SCRIPT,
      1,
      this.k(key),
      String(state.tokens),
      String(state.lastRefill),
      ttlMs,
    );
  }
}
