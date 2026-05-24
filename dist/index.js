'use strict';

// src/algorithms/fixed-window.ts
var FixedWindowAlgorithm = class {
  async check(key, options) {
    const store = options.store;
    const windowStart = Math.floor(Date.now() / options.windowMs) * options.windowMs;
    const storeKey = `rl:fw:${key}:${windowStart}`;
    const { count, resetTime } = await store.increment(storeKey, options.windowMs);
    const remaining = Math.max(0, options.limit - count);
    const allowed = count <= options.limit;
    return {
      limit: options.limit,
      remaining,
      resetTime,
      allowed,
      retryAfter: allowed ? void 0 : resetTime - Math.floor(Date.now() / 1e3)
    };
  }
};

// src/algorithms/sliding-window-log.ts
var SlidingWindowLogAlgorithm = class {
  async check(key, options) {
    const store = options.store;
    const now = Date.now();
    const storeKey = `rl:swl:${key}`;
    const count = await store.addToLog(storeKey, now, options.windowMs);
    const allowed = count <= options.limit;
    const remaining = Math.max(0, options.limit - count);
    const resetTime = Math.ceil((now + options.windowMs) / 1e3);
    if (!allowed) {
      await store.removeOldLogs(storeKey, now + 1);
    }
    return {
      limit: options.limit,
      remaining: allowed ? remaining : 0,
      resetTime,
      allowed,
      retryAfter: allowed ? void 0 : Math.ceil(options.windowMs / 1e3)
    };
  }
};

// src/algorithms/sliding-window-counter.ts
var SlidingWindowCounterAlgorithm = class {
  async check(key, options) {
    const store = options.store;
    const now = Date.now();
    const { windowMs } = options;
    const currWindowStart = Math.floor(now / windowMs) * windowMs;
    const prevWindowStart = currWindowStart - windowMs;
    const elapsed = now - currWindowStart;
    const currKey = `rl:swc:${key}:${currWindowStart}`;
    const prevKey = `rl:swc:${key}:${prevWindowStart}`;
    const [currCount, prevCount] = await Promise.all([
      store.get(currKey).then((v) => v ?? 0),
      store.get(prevKey).then((v) => v ?? 0)
    ]);
    const prevWeight = (windowMs - elapsed) / windowMs;
    const approximateCount = prevCount * prevWeight + currCount;
    const allowed = approximateCount < options.limit;
    const resetTime = Math.ceil((currWindowStart + windowMs) / 1e3);
    if (allowed) {
      await store.increment(currKey, windowMs);
    }
    const remaining = Math.max(0, Math.floor(options.limit - approximateCount - (allowed ? 1 : 0)));
    return {
      limit: options.limit,
      remaining,
      resetTime,
      allowed,
      retryAfter: allowed ? void 0 : resetTime - Math.floor(now / 1e3)
    };
  }
};

// src/algorithms/token-bucket.ts
var TokenBucketAlgorithm = class {
  async check(key, options) {
    const store = options.store;
    const capacity = options.limit;
    const refillRate = options.refillRate ?? capacity / (options.windowMs / 1e3);
    const now = Date.now();
    const storeKey = `rl:tb:${key}`;
    let state = await store.getTokenBucket(storeKey);
    if (!state) {
      state = { tokens: capacity, lastRefill: now };
    }
    const elapsed = (now - state.lastRefill) / 1e3;
    const refilled = Math.min(capacity, state.tokens + elapsed * refillRate);
    const allowed = refilled >= 1;
    const newTokens = allowed ? refilled - 1 : refilled;
    await store.setTokenBucket(storeKey, { tokens: newTokens, lastRefill: now }, options.windowMs * 2);
    const secondsUntilToken = allowed ? 0 : Math.ceil((1 - refilled) / refillRate);
    const resetTime = Math.ceil((now + secondsUntilToken * 1e3) / 1e3);
    return {
      limit: capacity,
      remaining: Math.floor(newTokens),
      resetTime,
      allowed,
      retryAfter: allowed ? void 0 : secondsUntilToken
    };
  }
};

// src/rate-limiter.ts
function resolveAlgorithm(type) {
  switch (type) {
    case "fixed-window":
      return new FixedWindowAlgorithm();
    case "sliding-window-log":
      return new SlidingWindowLogAlgorithm();
    case "sliding-window-counter":
      return new SlidingWindowCounterAlgorithm();
    case "token-bucket":
      return new TokenBucketAlgorithm();
  }
}
function resolveOptions(options) {
  return {
    keyGenerator: options.keyGenerator ?? ((req) => {
      const r = req;
      return r["ip"] ?? r["socket"]?.["remoteAddress"] ?? "unknown";
    }),
    skip: options.skip ?? (() => false),
    ...options
  };
}

// src/middleware/express.middleware.ts
function createExpressRateLimiter(options) {
  const resolved = resolveOptions(options);
  const algorithm = resolveAlgorithm(options.algorithm);
  return async function rateLimiterMiddleware(req, res, next) {
    if (resolved.skip(req)) {
      next();
      return;
    }
    const key = resolved.keyGenerator(req);
    const info = await algorithm.check(key, resolved);
    res.setHeader("X-RateLimit-Limit", info.limit);
    res.setHeader("X-RateLimit-Remaining", info.remaining);
    res.setHeader("X-RateLimit-Reset", info.resetTime);
    if (!info.allowed) {
      res.setHeader("Retry-After", info.retryAfter ?? 1);
      if (resolved.onLimitReached) {
        resolved.onLimitReached(req, res, info);
        return;
      }
      res.status(429).json({ error: "Too Many Requests", retryAfter: info.retryAfter ?? 1 });
      return;
    }
    next();
  };
}

// src/middleware/fastify.middleware.ts
function createFastifyRateLimiter(options) {
  const resolved = resolveOptions(options);
  const algorithm = resolveAlgorithm(options.algorithm);
  return async function rateLimiterHook(req, reply) {
    if (resolved.skip(req)) return;
    const key = resolved.keyGenerator(req);
    const info = await algorithm.check(key, resolved);
    reply.header("X-RateLimit-Limit", info.limit);
    reply.header("X-RateLimit-Remaining", info.remaining);
    reply.header("X-RateLimit-Reset", info.resetTime);
    if (!info.allowed) {
      reply.header("Retry-After", info.retryAfter ?? 1);
      if (resolved.onLimitReached) {
        resolved.onLimitReached(req, reply, info);
        return;
      }
      reply.status(429).send({ error: "Too Many Requests", retryAfter: info.retryAfter ?? 1 });
    }
  };
}

// src/storage/redis.store.ts
var INCREMENT_SCRIPT = `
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
var ADD_LOG_SCRIPT = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local windowMs = tonumber(ARGV[2])
local cutoff = now - windowMs
redis.call('ZREMRANGEBYSCORE', key, '-inf', cutoff)
redis.call('ZADD', key, now, now)
redis.call('PEXPIRE', key, windowMs)
return redis.call('ZCARD', key)
`;
var SET_BUCKET_SCRIPT = `
local key = KEYS[1]
local tokens = ARGV[1]
local lastRefill = ARGV[2]
local ttlMs = tonumber(ARGV[3])
redis.call('HSET', key, 'tokens', tokens, 'lastRefill', lastRefill)
redis.call('PEXPIRE', key, ttlMs)
return 1
`;
var REMOVE_OLD_LOGS_SCRIPT = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[1])
return 1
`;
var RedisStore = class {
  constructor(client, options = {}) {
    this.client = client;
    this.prefix = options.keyPrefix ?? "rlf";
  }
  k(key) {
    return `${this.prefix}:${key}`;
  }
  async increment(key, windowMs) {
    const now = Date.now();
    const result = await this.client.eval(
      INCREMENT_SCRIPT,
      1,
      this.k(key),
      windowMs,
      now
    );
    return { count: result[0], resetTime: result[1] };
  }
  async get(key) {
    const val = await this.client.get(this.k(key));
    return val === null ? null : parseInt(val, 10);
  }
  async set(key, value, ttlMs) {
    await this.client.set(this.k(key), String(value), "PX", ttlMs);
  }
  async addToLog(key, timestamp, windowMs) {
    return await this.client.eval(
      ADD_LOG_SCRIPT,
      1,
      this.k(key),
      timestamp,
      windowMs
    );
  }
  async removeOldLogs(key, before) {
    await this.client.eval(
      REMOVE_OLD_LOGS_SCRIPT,
      1,
      this.k(key),
      before - 1
    );
  }
  async getTokenBucket(key) {
    const data = await this.client.hgetall(this.k(key));
    if (!data || !data["tokens"]) return null;
    return {
      tokens: parseFloat(data["tokens"]),
      lastRefill: parseInt(data["lastRefill"], 10)
    };
  }
  async setTokenBucket(key, state, ttlMs) {
    await this.client.eval(
      SET_BUCKET_SCRIPT,
      1,
      this.k(key),
      String(state.tokens),
      String(state.lastRefill),
      ttlMs
    );
  }
};

// src/key-generators.ts
function getIp(req) {
  const r = req;
  return r["ip"] ?? r["socket"]?.["remoteAddress"] ?? "unknown";
}
function getPath(req) {
  const r = req;
  return r["path"] ?? r["url"] ?? "/";
}
function byIp() {
  return (req) => getIp(req);
}
function byUserId(field = "user.id") {
  const parts = field.split(".");
  return (req) => {
    let value = req;
    for (const part of parts) {
      value = value?.[part];
    }
    return typeof value === "string" || typeof value === "number" ? String(value) : getIp(req);
  };
}
function byApiKey(header = "x-api-key") {
  const lower = header.toLowerCase();
  return (req) => {
    const r = req;
    const headers = r["headers"];
    const value = headers?.[lower];
    if (typeof value === "string" && value.length > 0) return value;
    if (Array.isArray(value) && value[0]) return value[0];
    return getIp(req);
  };
}
function byRoute() {
  return (req) => {
    const r = req;
    const method = r["method"] ?? "GET";
    return `${method.toUpperCase()}:${getPath(req)}`;
  };
}
function combined(...generators) {
  return (req) => generators.map((g) => g(req)).join(":");
}

exports.RedisStore = RedisStore;
exports.byApiKey = byApiKey;
exports.byIp = byIp;
exports.byRoute = byRoute;
exports.byUserId = byUserId;
exports.combined = combined;
exports.createExpressRateLimiter = createExpressRateLimiter;
exports.createFastifyRateLimiter = createFastifyRateLimiter;
//# sourceMappingURL=index.js.map
//# sourceMappingURL=index.js.map