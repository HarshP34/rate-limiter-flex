import type { Request, Response, NextFunction } from 'express';
import type { FastifyRequest, FastifyReply } from 'fastify';

export type AlgorithmType =
  | 'fixed-window'
  | 'sliding-window-log'
  | 'sliding-window-counter'
  | 'token-bucket';

export interface RateLimitInfo {
  limit: number;
  remaining: number;
  resetTime: number; // unix seconds
  retryAfter?: number; // seconds (only when blocked)
}

export interface RateLimiterOptions {
  algorithm: AlgorithmType;
  store: IStorage;
  limit: number;
  windowMs: number;
  keyGenerator?: (req: Request | FastifyRequest) => string;
  skip?: (req: Request | FastifyRequest) => boolean;
  onLimitReached?: (
    req: Request | FastifyRequest,
    res: Response | FastifyReply,
    info: RateLimitInfo,
  ) => void;
  /** Token bucket only: tokens added per second */
  refillRate?: number;
}

export interface IStorage {
  increment(key: string, windowMs: number): Promise<{ count: number; resetTime: number }>;
  get(key: string): Promise<number | null>;
  set(key: string, value: number, ttlMs: number): Promise<void>;
  addToLog(key: string, timestamp: number, windowMs: number): Promise<number>;
  removeOldLogs(key: string, before: number): Promise<void>;
  getTokenBucket(key: string): Promise<TokenBucketState | null>;
  setTokenBucket(key: string, state: TokenBucketState, ttlMs: number): Promise<void>;
}

export interface TokenBucketState {
  tokens: number;
  lastRefill: number; // unix ms
}

/**
 * Minimum Redis API the RedisStore needs.
 * Satisfied by ioredis out of the box. Pass any client that implements this shape.
 */
export interface RedisClientLike {
  eval(script: string, numkeys: number, ...args: (string | number)[]): Promise<unknown>;
  get(key: string): Promise<string | null>;
  /** PX = millisecond TTL, which is what RedisStore uses for precision */
  set(key: string, value: string, px: 'PX', ttlMs: number): Promise<unknown>;
  del(key: string): Promise<unknown>;
  hgetall(key: string): Promise<Record<string, string> | null>;
}

export interface IAlgorithm {
  check(key: string, options: RateLimiterOptions): Promise<RateLimitInfo & { allowed: boolean }>;
}

export type ExpressMiddleware = (req: Request, res: Response, next: NextFunction) => void;

export type FastifyMiddleware = (
  req: FastifyRequest,
  reply: FastifyReply,
) => Promise<void>;
