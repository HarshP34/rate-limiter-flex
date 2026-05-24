import { MemoryStore } from '../../src/storage/memory.store';

describe('MemoryStore', () => {
  let store: MemoryStore;

  beforeEach(() => {
    store = new MemoryStore(0); // disable auto-sweep; we call it manually in tests
  });

  afterEach(() => {
    store.destroy();
  });

  describe('increment', () => {
    it('starts at 1', async () => {
      const result = await store.increment('key1', 1000);
      expect(result.count).toBe(1);
    });

    it('increments on repeated calls within window', async () => {
      await store.increment('key1', 1000);
      const result = await store.increment('key1', 1000);
      expect(result.count).toBe(2);
    });

    it('resets after TTL expires', async () => {
      await store.increment('key1', 50);
      await new Promise((r) => setTimeout(r, 60));
      const result = await store.increment('key1', 50);
      expect(result.count).toBe(1);
    });
  });

  describe('get', () => {
    it('returns null for unknown key', async () => {
      expect(await store.get('missing')).toBeNull();
    });

    it('returns current count after increment', async () => {
      await store.increment('k', 1000);
      expect(await store.get('k')).toBe(1);
    });
  });

  describe('addToLog / removeOldLogs', () => {
    it('counts within window', async () => {
      const now = Date.now();
      const count = await store.addToLog('log1', now, 1000);
      expect(count).toBe(1);
    });

    it('removes timestamps outside window', async () => {
      const now = Date.now();
      await store.addToLog('log1', now - 2000, 1000);
      const count = await store.addToLog('log1', now, 1000);
      expect(count).toBe(1); // old entry removed
    });
  });

  describe('token bucket', () => {
    it('returns null for unknown key', async () => {
      expect(await store.getTokenBucket('tb1')).toBeNull();
    });

    it('persists and retrieves bucket state', async () => {
      await store.setTokenBucket('tb1', { tokens: 4.5, lastRefill: 1000 }, 5000);
      const state = await store.getTokenBucket('tb1');
      expect(state?.tokens).toBe(4.5);
      expect(state?.lastRefill).toBe(1000);
    });
  });

  describe('sweep', () => {
    it('removes expired counter entries', async () => {
      await store.increment('expired', 50);
      await store.increment('alive', 10_000);

      await new Promise((r) => setTimeout(r, 60));
      store.sweep();

      // expired key should be gone; alive key should remain readable
      expect(await store.get('expired')).toBeNull();
      expect(await store.get('alive')).toBe(1);
    });

    it('removes expired bucket entries', async () => {
      await store.setTokenBucket('tb-expired', { tokens: 5, lastRefill: Date.now() }, 50);
      await store.setTokenBucket('tb-alive', { tokens: 5, lastRefill: Date.now() }, 10_000);

      await new Promise((r) => setTimeout(r, 60));
      store.sweep();

      expect(await store.getTokenBucket('tb-expired')).toBeNull();
      expect(await store.getTokenBucket('tb-alive')).not.toBeNull();
    });

    it('removes empty log entries', async () => {
      // Add a log entry that immediately falls outside window on next addToLog call
      const now = Date.now();
      await store.addToLog('log-empty', now - 2000, 1000);
      // Force the stale timestamp out by adding a new one (filter runs inside addToLog)
      await store.addToLog('log-empty', now, 1000);
      // Now manually clear it to simulate an all-expired log
      await store.removeOldLogs('log-empty', now + 1);
      store.sweep();

      // After sweep the empty log key should not exist in the map
      // Verify by adding a fresh entry — count should be 1 (no leftover state)
      const count = await store.addToLog('log-empty', Date.now(), 1000);
      expect(count).toBe(1);
    });

    it('auto-sweep timer fires and cleans up', async () => {
      const autoStore = new MemoryStore(50); // sweep every 50ms
      await autoStore.increment('stale', 10); // 10ms TTL — will expire fast

      await new Promise((r) => setTimeout(r, 120)); // wait for sweep to fire
      expect(await autoStore.get('stale')).toBeNull();
      autoStore.destroy();
    });
  });
});
