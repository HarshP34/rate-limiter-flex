import { byIp, byUserId, byApiKey, byRoute, combined } from '../src/key-generators';

function makeReq(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ip: '1.2.3.4',
    method: 'GET',
    path: '/api/items',
    headers: {},
    ...overrides,
  };
}

describe('byIp', () => {
  it('returns req.ip', () => {
    expect(byIp()(makeReq() as never)).toBe('1.2.3.4');
  });

  it('falls back to socket.remoteAddress when ip is absent', () => {
    const req = makeReq({ ip: undefined, socket: { remoteAddress: '5.6.7.8' } });
    expect(byIp()(req as never)).toBe('5.6.7.8');
  });

  it('falls back to "unknown" when both are absent', () => {
    expect(byIp()(makeReq({ ip: undefined }) as never)).toBe('unknown');
  });
});

describe('byUserId', () => {
  it('returns nested user.id by default', () => {
    const req = makeReq({ user: { id: '42' } });
    expect(byUserId()(req as never)).toBe('42');
  });

  it('supports a flat field name', () => {
    const req = makeReq({ userId: 'abc' });
    expect(byUserId('userId')(req as never)).toBe('abc');
  });

  it('supports numeric IDs', () => {
    const req = makeReq({ user: { id: 99 } });
    expect(byUserId()(req as never)).toBe('99');
  });

  it('falls back to IP when field is missing', () => {
    expect(byUserId()(makeReq() as never)).toBe('1.2.3.4');
  });
});

describe('byApiKey', () => {
  it('returns x-api-key header by default', () => {
    const req = makeReq({ headers: { 'x-api-key': 'secret-key' } });
    expect(byApiKey()(req as never)).toBe('secret-key');
  });

  it('supports a custom header name', () => {
    const req = makeReq({ headers: { authorization: 'Bearer token123' } });
    expect(byApiKey('authorization')(req as never)).toBe('Bearer token123');
  });

  it('falls back to IP when header is absent', () => {
    expect(byApiKey()(makeReq() as never)).toBe('1.2.3.4');
  });

  it('handles array header values', () => {
    const req = makeReq({ headers: { 'x-api-key': ['key-a', 'key-b'] } });
    expect(byApiKey()(req as never)).toBe('key-a');
  });
});

describe('byRoute', () => {
  it('returns METHOD:path', () => {
    expect(byRoute()(makeReq() as never)).toBe('GET:/api/items');
  });

  it('uppercases the method', () => {
    const req = makeReq({ method: 'post', path: '/submit' });
    expect(byRoute()(req as never)).toBe('POST:/submit');
  });

  it('uses url when path is absent (Fastify)', () => {
    const req = makeReq({ path: undefined, url: '/fastify-route' });
    expect(byRoute()(req as never)).toBe('GET:/fastify-route');
  });
});

describe('combined', () => {
  it('joins multiple generators with colon', () => {
    const req = makeReq({ user: { id: '7' } });
    const gen = combined(byUserId(), byRoute());
    expect(gen(req as never)).toBe('7:GET:/api/items');
  });

  it('works with a single generator', () => {
    expect(combined(byIp())(makeReq() as never)).toBe('1.2.3.4');
  });
});
