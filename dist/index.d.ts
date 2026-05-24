import { Request, Response, NextFunction } from 'express';
import { FastifyRequest, FastifyReply } from 'fastify';

type AlgorithmType = 'fixed-window' | 'sliding-window-log' | 'sliding-window-counter' | 'token-bucket';
interface RateLimitInfo {
    limit: number;
    remaining: number;
    resetTime: number;
    retryAfter?: number;
}
interface RateLimiterOptions {
    algorithm: AlgorithmType;
    store: IStorage;
    limit: number;
    windowMs: number;
    keyGenerator?: (req: Request | FastifyRequest) => string;
    skip?: (req: Request | FastifyRequest) => boolean;
    onLimitReached?: (req: Request | FastifyRequest, res: Response | FastifyReply, info: RateLimitInfo) => void;
    /** Token bucket only: tokens added per second */
    refillRate?: number;
}
interface IStorage {
    increment(key: string, windowMs: number): Promise<{
        count: number;
        resetTime: number;
    }>;
    get(key: string): Promise<number | null>;
    set(key: string, value: number, ttlMs: number): Promise<void>;
    addToLog(key: string, timestamp: number, windowMs: number): Promise<number>;
    removeOldLogs(key: string, before: number): Promise<void>;
    getTokenBucket(key: string): Promise<TokenBucketState | null>;
    setTokenBucket(key: string, state: TokenBucketState, ttlMs: number): Promise<void>;
}
interface TokenBucketState {
    tokens: number;
    lastRefill: number;
}
/**
 * Minimum Redis API the RedisStore needs.
 * Satisfied by ioredis out of the box. Pass any client that implements this shape.
 */
interface RedisClientLike {
    eval(script: string, numkeys: number, ...args: (string | number)[]): Promise<unknown>;
    get(key: string): Promise<string | null>;
    /** PX = millisecond TTL, which is what RedisStore uses for precision */
    set(key: string, value: string, px: 'PX', ttlMs: number): Promise<unknown>;
    del(key: string): Promise<unknown>;
    hgetall(key: string): Promise<Record<string, string> | null>;
}
interface IAlgorithm {
    check(key: string, options: RateLimiterOptions): Promise<RateLimitInfo & {
        allowed: boolean;
    }>;
}
type ExpressMiddleware = (req: Request, res: Response, next: NextFunction) => void;
type FastifyMiddleware = (req: FastifyRequest, reply: FastifyReply) => Promise<void>;

declare function createExpressRateLimiter(options: RateLimiterOptions): ExpressMiddleware;

declare function createFastifyRateLimiter(options: RateLimiterOptions): FastifyMiddleware;

interface RedisStoreOptions {
    /**
     * Prefix applied to every key written to Redis.
     * Useful when sharing a Redis instance across multiple apps or services.
     * Default: "rlf" (rate-limiter-flex).
     *
     * @example "myapp" → keys look like "myapp:fw:127.0.0.1:1746540000"
     */
    keyPrefix?: string;
}
declare class RedisStore implements IStorage {
    private readonly client;
    private readonly prefix;
    constructor(client: RedisClientLike, options?: RedisStoreOptions);
    private k;
    increment(key: string, windowMs: number): Promise<{
        count: number;
        resetTime: number;
    }>;
    get(key: string): Promise<number | null>;
    set(key: string, value: number, ttlMs: number): Promise<void>;
    addToLog(key: string, timestamp: number, windowMs: number): Promise<number>;
    removeOldLogs(key: string, before: number): Promise<void>;
    getTokenBucket(key: string): Promise<TokenBucketState | null>;
    setTokenBucket(key: string, state: TokenBucketState, ttlMs: number): Promise<void>;
}

type AnyRequest = Request | FastifyRequest;
/** Rate limit by client IP (default behaviour). */
declare function byIp(): (req: AnyRequest) => string;
/**
 * Rate limit by a user ID field on the request object.
 * Falls back to IP when the field is absent (e.g. unauthenticated requests).
 *
 * @param field  Path to user ID on req — dot-notation supported, e.g. `"user.id"` or `"userId"`
 */
declare function byUserId(field?: string): (req: AnyRequest) => string;
/**
 * Rate limit by an API key header.
 * Falls back to IP when the header is absent.
 *
 * @param header  Header name (case-insensitive), default `"x-api-key"`
 */
declare function byApiKey(header?: string): (req: AnyRequest) => string;
/**
 * Rate limit per route (method + path), shared across all clients.
 * Useful for global endpoint-level throttling.
 */
declare function byRoute(): (req: AnyRequest) => string;
/**
 * Combine two key strategies — useful for "per-user per-route" limits.
 *
 * @example
 * keyGenerator: combined(byUserId(), byRoute())
 * // → "42:GET:/api/items"
 */
declare function combined(...generators: Array<(req: AnyRequest) => string>): (req: AnyRequest) => string;

export { type AlgorithmType, type ExpressMiddleware, type FastifyMiddleware, type IAlgorithm, type IStorage, type RateLimitInfo, type RateLimiterOptions, type RedisClientLike, RedisStore, type TokenBucketState, byApiKey, byIp, byRoute, byUserId, combined, createExpressRateLimiter, createFastifyRateLimiter };
