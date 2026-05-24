import type { Request } from 'express';
import type { FastifyRequest } from 'fastify';

type AnyRequest = Request | FastifyRequest;

function getIp(req: AnyRequest): string {
  const r = req as unknown as Record<string, unknown>;
  return (r['ip'] as string | undefined)
    ?? ((r['socket'] as Record<string, unknown> | undefined)?.['remoteAddress'] as string | undefined)
    ?? 'unknown';
}

function getPath(req: AnyRequest): string {
  const r = req as unknown as Record<string, unknown>;
  return (r['path'] as string | undefined)
    ?? (r['url'] as string | undefined)
    ?? '/';
}

/** Rate limit by client IP (default behaviour). */
export function byIp(): (req: AnyRequest) => string {
  return (req) => getIp(req);
}

/**
 * Rate limit by a user ID field on the request object.
 * Falls back to IP when the field is absent (e.g. unauthenticated requests).
 *
 * @param field  Path to user ID on req — dot-notation supported, e.g. `"user.id"` or `"userId"`
 */
export function byUserId(field = 'user.id'): (req: AnyRequest) => string {
  const parts = field.split('.');
  return (req) => {
    let value: unknown = req;
    for (const part of parts) {
      value = (value as Record<string, unknown>)?.[part];
    }
    return typeof value === 'string' || typeof value === 'number'
      ? String(value)
      : getIp(req);
  };
}

/**
 * Rate limit by an API key header.
 * Falls back to IP when the header is absent.
 *
 * @param header  Header name (case-insensitive), default `"x-api-key"`
 */
export function byApiKey(header = 'x-api-key'): (req: AnyRequest) => string {
  const lower = header.toLowerCase();
  return (req) => {
    const r = req as unknown as Record<string, unknown>;
    const headers = r['headers'] as Record<string, string | string[] | undefined> | undefined;
    const value = headers?.[lower];
    if (typeof value === 'string' && value.length > 0) return value;
    if (Array.isArray(value) && value[0]) return value[0];
    return getIp(req);
  };
}

/**
 * Rate limit per route (method + path), shared across all clients.
 * Useful for global endpoint-level throttling.
 */
export function byRoute(): (req: AnyRequest) => string {
  return (req) => {
    const r = req as unknown as Record<string, unknown>;
    const method = (r['method'] as string | undefined) ?? 'GET';
    return `${method.toUpperCase()}:${getPath(req)}`;
  };
}

/**
 * Combine two key strategies — useful for "per-user per-route" limits.
 *
 * @example
 * keyGenerator: combined(byUserId(), byRoute())
 * // → "42:GET:/api/items"
 */
export function combined(
  ...generators: Array<(req: AnyRequest) => string>
): (req: AnyRequest) => string {
  return (req) => generators.map((g) => g(req)).join(':');
}
