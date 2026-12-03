import { ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { IdentityService } from './identity.service';
import { AppConfig } from '../config/env';

const config: AppConfig = {
  port: 3000,
  nodeEnv: 'test',
  supabaseUrl: 'https://ref.supabase.co',
  supabaseAnonKey: 'anon',
};

function mockFetch(status: number, body: unknown) {
  return jest.fn().mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  } as unknown as Response);
}

describe('IdentityService', () => {
  afterEach(() => jest.restoreAllMocks());

  it('returns the user for a valid token', async () => {
    jest.spyOn(globalThis, 'fetch').mockImplementation(mockFetch(200, { id: 'u-1', email: 'a@b.c' }));
    const service = new IdentityService(config);
    await expect(service.verifyAccessToken('tok')).resolves.toEqual({ id: 'u-1', email: 'a@b.c' });
    const [, init] = (globalThis.fetch as jest.Mock).mock.calls[0];
    expect(init.headers.authorization).toBe('Bearer tok');
    expect(init.headers.apikey).toBe('anon');
  });

  it('rejects an expired or invalid token with 401', async () => {
    jest.spyOn(globalThis, 'fetch').mockImplementation(mockFetch(403, { message: 'bad jwt' }));
    const service = new IdentityService(config);
    await expect(service.verifyAccessToken('tok')).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('maps an unreachable provider to 503', async () => {
    jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('ECONNREFUSED'));
    const service = new IdentityService(config);
    await expect(service.verifyAccessToken('tok')).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('rejects a 200 payload without a user id', async () => {
    jest.spyOn(globalThis, 'fetch').mockImplementation(mockFetch(200, {}));
    const service = new IdentityService(config);
    await expect(service.verifyAccessToken('tok')).rejects.toBeInstanceOf(UnauthorizedException);
  });
});

describe('IdentityService auth cache (AUTH_CACHE_TTL_SECONDS; off by default)', () => {
  afterEach(() => { jest.restoreAllMocks(); jest.useRealTimers(); });
  const jwt = (expSec: number) => `h.${Buffer.from(JSON.stringify({ exp: expSec })).toString('base64url')}.s`;
  const withTtl = (s?: number) => new IdentityService({ ...config, authCacheSeconds: s });

  it('off by default: every request asks Supabase Auth', async () => {
    const f = jest.spyOn(globalThis, 'fetch').mockImplementation(mockFetch(200, { id: 'u-1' }));
    const s = withTtl(undefined);
    await s.verifyAccessToken('tok'); await s.verifyAccessToken('tok');
    expect(f).toHaveBeenCalledTimes(2);
  });
  it('on: a verified token is remembered for the TTL, then asked again', async () => {
    jest.useFakeTimers({ now: new Date('2026-11-28T00:00:00Z') });
    const f = jest.spyOn(globalThis, 'fetch').mockImplementation(mockFetch(200, { id: 'u-1' }));
    const s = withTtl(15);
    await s.verifyAccessToken('tok'); await s.verifyAccessToken('tok');
    expect(f).toHaveBeenCalledTimes(1);
    jest.setSystemTime(new Date('2026-11-28T00:00:16Z'));
    await s.verifyAccessToken('tok');
    expect(f).toHaveBeenCalledTimes(2);
  });
  it('a failure is never cached, and a different token is a different entry', async () => {
    const f = jest.spyOn(globalThis, 'fetch').mockImplementationOnce(mockFetch(401, {})).mockImplementation(mockFetch(200, { id: 'u-1' }));
    const s = withTtl(15);
    await expect(s.verifyAccessToken('tok')).rejects.toBeInstanceOf(UnauthorizedException);
    await s.verifyAccessToken('tok'); await s.verifyAccessToken('tok'); await s.verifyAccessToken('other');
    expect(f).toHaveBeenCalledTimes(3);
  });
  it('never outlives the token own exp', async () => {
    jest.useFakeTimers({ now: new Date('2026-11-28T00:00:00Z') });
    const f = jest.spyOn(globalThis, 'fetch').mockImplementation(mockFetch(200, { id: 'u-1' }));
    const s = withTtl(60); const t = jwt(Date.parse('2026-11-28T00:00:05Z') / 1000);
    await s.verifyAccessToken(t);
    jest.setSystemTime(new Date('2026-11-28T00:00:06Z'));
    await s.verifyAccessToken(t);
    expect(f).toHaveBeenCalledTimes(2);
  });
  it('returns a COPY of the cached user: changing a returned object never changes later results', async () => {
    jest.spyOn(globalThis, 'fetch').mockImplementation(mockFetch(200, { id: 'u-1', email: 'a@b.c' }));
    const s = withTtl(15);
    const first = await s.verifyAccessToken('tok');
    first.id = 'attacker'; first.email = 'x@y.z';
    const second = await s.verifyAccessToken('tok');
    expect(second).toEqual({ id: 'u-1', email: 'a@b.c' });
    second.id = 'changed';
    expect(await s.verifyAccessToken('tok')).toEqual({ id: 'u-1', email: 'a@b.c' });
    expect(second).not.toBe(await s.verifyAccessToken('tok'));
  });
});
