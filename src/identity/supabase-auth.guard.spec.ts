import { ExecutionContext, HttpException, UnauthorizedException } from '@nestjs/common';
import { SupabaseAuthGuard } from './supabase-auth.guard';
import { IdentityService } from './identity.service';
import { PostgrestService } from '../supabase/postgrest.service';

function context(headers: Record<string, string>): ExecutionContext {
  const req = { headers } as Record<string, unknown>;
  return {
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
}

describe('SupabaseAuthGuard', () => {
  const identity = { verifyAccessToken: jest.fn() } as unknown as IdentityService;
  /** The company-status read. No request below names a company unless the test says so, so it is not called. */
  const postgrest = (status: string | Error | null = 'active') => {
    const select = status instanceof Error ? jest.fn().mockRejectedValue(status) : jest.fn().mockResolvedValue(status === null ? [] : [{ status }]);
    return { service: { select } as unknown as PostgrestService, select };
  };
  const TENANT = '11111111-1111-4111-8111-111111111111';

  beforeEach(() => jest.resetAllMocks());

  it('rejects a missing Authorization header', async () => {
    const guard = new SupabaseAuthGuard(identity, postgrest().service);
    await expect(guard.canActivate(context({}))).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects a non-Bearer scheme', async () => {
    const guard = new SupabaseAuthGuard(identity, postgrest().service);
    await expect(guard.canActivate(context({ authorization: 'Basic abc' }))).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('refuses a suspended company before the route runs', async () => {
    (identity.verifyAccessToken as jest.Mock).mockResolvedValue({ id: 'u-1' });
    const guard = new SupabaseAuthGuard(identity, postgrest('suspended').service);
    const error = (await guard
      .canActivate(context({ authorization: 'Bearer tok', 'x-tenant-id': TENANT }))
      .then(() => null, (e) => e)) as HttpException;
    expect(error.getStatus()).toBe(409);
    expect((error.getResponse() as { code?: string }).code).toBe('company_suspended');
  });

  it('fails open when the status read itself fails: the request continues to the route', async () => {
    (identity.verifyAccessToken as jest.Mock).mockResolvedValue({ id: 'u-1' });
    const guard = new SupabaseAuthGuard(identity, postgrest(new Error('504 timeout')).service);
    await expect(guard.canActivate(context({ authorization: 'Bearer tok', 'x-tenant-id': TENANT }))).resolves.toBe(true);
  });

  it('attaches the verified user and token to the request', async () => {
    (identity.verifyAccessToken as jest.Mock).mockResolvedValue({ id: 'u-1' });
    const guard = new SupabaseAuthGuard(identity, postgrest().service);
    const ctx = context({ authorization: 'Bearer tok' });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    const req = ctx.switchToHttp().getRequest() as Record<string, unknown>;
    expect(req.authUser).toEqual({ id: 'u-1' });
    expect(req.accessToken).toBe('tok');
    expect(identity.verifyAccessToken).toHaveBeenCalledWith('tok');
  });
});
