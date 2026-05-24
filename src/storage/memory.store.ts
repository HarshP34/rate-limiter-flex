import type { IStorage, TokenBucketState } from '../types/index';

interface CounterEntry {
  count: number;
  resetTime: number;
  expiresAt: number;
}

interface LogEntry {
  timestamps: number[];
}

export class MemoryStore implements IStorage {
  private counters = new Map<string, CounterEntry>();
  private logs = new Map<string, LogEntry>();
  private buckets = new Map<string, { state: TokenBucketState; expiresAt: number }>();
  private sweepTimer: ReturnType<typeof setInterval>;

  /**
   * @param sweepIntervalMs  How often to purge expired entries (default: 5 min).
   *                         Pass 0 to disable automatic sweeping.
   */
  constructor(sweepIntervalMs = 5 * 60 * 1000) {
    this.sweepTimer = sweepIntervalMs > 0
      ? setInterval(() => this.sweep(), sweepIntervalMs).unref()
      : (null as unknown as ReturnType<typeof setInterval>);
  }

  /** Remove all expired entries from every map immediately. */
  sweep(): void {
    const now = Date.now();

    for (const [key, entry] of this.counters) {
      if (now >= entry.expiresAt) this.counters.delete(key);
    }

    for (const [key, entry] of this.logs) {
      if (entry.timestamps.length === 0) this.logs.delete(key);
    }

    for (const [key, entry] of this.buckets) {
      if (now >= entry.expiresAt) this.buckets.delete(key);
    }
  }

  /** Stop the sweep timer. Call this when the store is no longer needed. */
  destroy(): void {
    if (this.sweepTimer) clearInterval(this.sweepTimer);
  }

  async increment(key: string, windowMs: number): Promise<{ count: number; resetTime: number }> {
    const now = Date.now();
    let entry = this.counters.get(key);

    if (!entry || now >= entry.expiresAt) {
      const resetTime = Math.ceil((now + windowMs) / 1000);
      entry = { count: 1, resetTime, expiresAt: now + windowMs };
      this.counters.set(key, entry);
      return { count: 1, resetTime };
    }

    entry.count += 1;
    return { count: entry.count, resetTime: entry.resetTime };
  }

  async get(key: string): Promise<number | null> {
    const now = Date.now();
    const entry = this.counters.get(key);
    if (!entry || now >= entry.expiresAt) return null;
    return entry.count;
  }

  async set(key: string, value: number, ttlMs: number): Promise<void> {
    const now = Date.now();
    const resetTime = Math.ceil((now + ttlMs) / 1000);
    this.counters.set(key, { count: value, resetTime, expiresAt: now + ttlMs });
  }

  async addToLog(key: string, timestamp: number, windowMs: number): Promise<number> {
    const cutoff = timestamp - windowMs;
    let entry = this.logs.get(key);

    if (!entry) {
      entry = { timestamps: [] };
      this.logs.set(key, entry);
    }

    entry.timestamps = entry.timestamps.filter((t) => t > cutoff);
    entry.timestamps.push(timestamp);
    return entry.timestamps.length;
  }

  async removeOldLogs(key: string, before: number): Promise<void> {
    const entry = this.logs.get(key);
    if (!entry) return;
    entry.timestamps = entry.timestamps.filter((t) => t >= before);
  }

  async getTokenBucket(key: string): Promise<TokenBucketState | null> {
    const now = Date.now();
    const entry = this.buckets.get(key);
    if (!entry || now >= entry.expiresAt) return null;
    return entry.state;
  }

  async setTokenBucket(key: string, state: TokenBucketState, ttlMs: number): Promise<void> {
    this.buckets.set(key, { state, expiresAt: Date.now() + ttlMs });
  }
}
