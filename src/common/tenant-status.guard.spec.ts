import { ExecutionContext, HttpException } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AppModule } from '../app.module';
import { TenantStatusGuard, bearerOf, tenantIdFrom } from './tenant-status.guard';

const TENANT = '11111111-1111-4111-8111-111111111111';

const postgrest = (impl: jest.Mock) => ({ select: impl }) as never;

const context = (headers: Record<string, string>, query: Record<string, unknown> = {}, path = '/v1/x'): ExecutionContext =>
  ({
    switchToHttp: () => ({ getRequest: () => ({ headers, query, path, method: 'GET' }) }),
    getClass: () => ({ name: 'SomeController' }),
    getHandler: () => ({ name: 'someHandler' }),
  }) as unknown as ExecutionContext;

/** Only the two fields this guard decides: the status and the contract code. The envelope carries more. */
const refusal = async (p: Promise<boolean>): Promise<{ status: number; code?: string }> => {
  const error = (await p.then(() => null, (e) => e)) as HttpException;
  expect(error).toBeInstanceOf(HttpException);
  return { status: error.getStatus(), code: (error.getResponse() as { code?: string }).code };
};

describe('TenantStatusGuard', () => {
  it('a request that names no company is not its business', async () => {
    const select = jest.fn();
    const guard = new TenantStatusGuard(postgrest(select));
    expect(await guard.canActivate(context({ authorization: 'Bearer t' }))).toBe(true);
    expect(select).not.toHaveBeenCalled();
  });

  it('a suspended company is refused with company_suspended, on the header and on the query alike', async () => {
    const select = jest.fn().mockResolvedValue([{ status: 'suspended' }]);
    const guard = new TenantStatusGuard(postgrest(select));
    expect(await refusal(guard.canActivate(context({ authorization: 'Bearer t', 'x-tenant-id': TENANT })))).toEqual({
      status: 409,
      code: 'company_suspended',
    });
    expect(await refusal(guard.canActivate(context({ authorization: 'Bearer t' }, { tenantId: TENANT })))).toEqual({
      status: 409,
      code: 'company_suspended',
    });
  });

  it('an active company passes, and so does one whose status could not be read', async () => {
    const active = new TenantStatusGuard(postgrest(jest.fn().mockResolvedValue([{ status: 'active' }])));
    expect(await active.canActivate(context({ authorization: 'Bearer t', 'x-tenant-id': TENANT }))).toBe(true);

    const unreadable = new TenantStatusGuard(postgrest(jest.fn().mockRejectedValue(new Error('504 timeout'))));
    expect(await unreadable.canActivate(context({ authorization: 'Bearer t', 'x-tenant-id': TENANT }))).toBe(true);

    const noRow = new TenantStatusGuard(postgrest(jest.fn().mockResolvedValue([])));
    expect(await noRow.canActivate(context({ authorization: 'Bearer t', 'x-tenant-id': TENANT }))).toBe(true);
  });

  it('an unauthenticated request is left to the auth guard', async () => {
    const select = jest.fn();
    const guard = new TenantStatusGuard(postgrest(select));
    expect(await guard.canActivate(context({ 'x-tenant-id': TENANT }))).toBe(true);
    expect(select).not.toHaveBeenCalled();
  });

  it('the answer does not depend on which route asked: no path is exempt', async () => {
    const select = jest.fn().mockResolvedValue([{ status: 'suspended' }]);
    const guard = new TenantStatusGuard(postgrest(select));
    const paths = ['/v1/inspections', '/v1/company/people', '/v1/dashboard/summary', '/v1/access/access-rules', '/v1/reports/x'];
    for (const path of paths) {
      const answer = await refusal(guard.canActivate(context({ authorization: 'Bearer t', 'x-tenant-id': TENANT }, {}, path)));
      expect({ path, ...answer }).toEqual({ path, status: 409, code: 'company_suspended' });
    }
    expect(select).toHaveBeenCalledTimes(paths.length);
  });

  it('is registered as a global guard, so it runs for every route rather than the annotated ones', () => {
    const providers = (Reflect.getMetadata('providers', AppModule) ?? []) as Array<{ provide?: unknown; useClass?: unknown }>;
    const globals = providers.filter((p) => p?.provide === APP_GUARD).map((p) => p?.useClass);
    expect(globals).toContain(TenantStatusGuard);
  });

  it('stays out of a malformed or contradictory company, so a bad request still reaches no database', async () => {
    const select = jest.fn();
    const guard = new TenantStatusGuard(postgrest(select));
    expect(await guard.canActivate(context({ authorization: 'Bearer t', 'x-tenant-id': 'not-a-uuid' }))).toBe(true);
    expect(await guard.canActivate(context({ authorization: 'Bearer t' }, { tenantId: 'not-a-uuid' }))).toBe(true);
    expect(
      await guard.canActivate(context({ authorization: 'Bearer t', 'x-tenant-id': TENANT }, { tenantId: '22222222-2222-4222-8222-222222222222' })),
    ).toBe(true);
    expect(select).not.toHaveBeenCalled();
  });

  it('reads the company from the two places the handlers read it, and the token from the header', () => {
    expect(tenantIdFrom({ headers: { 'x-tenant-id': TENANT } })).toBe(TENANT);
    expect(tenantIdFrom({ headers: { 'x-tenant-id': 'not-a-uuid' } })).toBeUndefined();
    expect(tenantIdFrom({ query: { tenantId: TENANT } })).toBe(TENANT);
    expect(tenantIdFrom({ headers: {}, query: {} })).toBeUndefined();
    expect(bearerOf(`Bearer ${'abc'}`)).toBe('abc');
    expect(bearerOf('Basic abc')).toBeUndefined();
    expect(bearerOf(undefined)).toBeUndefined();
  });
});
