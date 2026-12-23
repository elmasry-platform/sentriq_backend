import 'reflect-metadata';
import { INestApplication, UnauthorizedException, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../app.module';
import { PostgrestService, PostgrestError } from '../supabase/postgrest.service';
import { SupabaseAuthGuard } from '../identity/supabase-auth.guard';

const T = '33333333-3333-4333-8333-333333333333';
const U = '11111111-1111-4111-8111-111111111111';
const S = '2f42ca82-3c8d-45ac-8565-1eeb13e44ae3';

type Rpc = { fn: string; args: Record<string, unknown> };
type Sel = { resource: string; query: Record<string, string>; profile?: string };

function makeApp() {
  const rpc: Rpc[] = [];
  const sel: Sel[] = [];
  let rows: Record<string, unknown>[] = [];
  let createAnswer: unknown = S;
  const pg = {
    rpc: jest.fn(async (fn: string, args: Record<string, unknown>): Promise<unknown> => { rpc.push({ fn, args }); if (fn === 'authorize' || fn === 'route_authorize') return fn === 'authorize' ? true : [{ allowed: true, reason_key: 'allowed' }];
      return null; }),
    rpcSingle: jest.fn(async (fn: string, args: Record<string, unknown>): Promise<unknown> => { rpc.push({ fn, args }); return fn === 'site_create' ? createAnswer : null; }),
    select: jest.fn(async (resource: string, query: Record<string, string>, _t: string, profile?: string): Promise<unknown> => { sel.push({ resource, query, profile }); return rows; }),
  };
  return {
    pg, rpc, sel,
    setRows: (r: Record<string, unknown>[]) => { rows = r; },
    setCreateAnswer: (v: unknown) => { createAnswer = v; },
  };
}

describe('GET /v1/sites - the site register (CONTRACT §4.1)', () => {
  let app: INestApplication;
  const mock = makeApp();
/**
 * The handler's own data calls. SupabaseAuthGuard reads the company's status once on every request that names a
 * company (`v_my_tenants`), which is a refusal gate rather than the handler's read: these assertions are about an
 * invalid request never reaching the handler's data call, so the gate's one read is not counted.
 */
const dataCalls = () => mock.sel.filter((call) => call.resource !== 'v_my_tenants');

  beforeAll(async () => {
    process.env.SUPABASE_URL = 'https://ref.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'anon';
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PostgrestService).useValue(mock.pg)
      .overrideGuard(SupabaseAuthGuard).useValue({
        canActivate: (c: { switchToHttp: () => { getRequest: () => { headers: Record<string, string | undefined>; accessToken?: string; authUser?: { id: string } } } }) => {
          const r = c.switchToHttp().getRequest();
          if (!r.headers.authorization) throw new UnauthorizedException('bearer_token_required');
          r.accessToken = 'tok';
          r.authUser = { id: U };
          return true;
        },
      })
      .compile();
    app = mod.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
  });
  afterAll(async () => { await app.close(); });
  beforeEach(() => { mock.rpc.length = 0; mock.sel.length = 0; mock.setRows([]); mock.setCreateAnswer(S); });

  const get = (path: string, tenant = T) => request(app.getHttpServer()).get(path).set('Authorization', 'Bearer tok').set('X-Tenant-Id', tenant);

  it('answers the contract envelope and reads api.v_sites with the caller token, the tenant filter and a keyset order', async () => {
    mock.setRows([{ id: S, name: 'Plant A', code: 'NSM-PN', status: 'active', name_ar: 'مصنع أ', location: 'Riyadh', site_lead_name: 'Omar' }]);
    const res = await get('/v1/sites');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ items: [{ id: S, companyId: null, code: 'NSM-PN', name: 'Plant A', nameAr: 'مصنع أ', location: 'Riyadh', locationAr: null, siteLeadName: 'Omar', status: 'active', orgUnitIds: [] }], nextCursor: null });
    expect(mock.sel[0]).toMatchObject({ resource: 'v_sites', profile: 'api' });
    expect(mock.sel[0].query).toMatchObject({ workspaceId: `eq.${T}`, select: '*', order: 'name.asc,id.asc', limit: '50' });
    expect(mock.sel[0].query.or).toBeUndefined();
  });

  it('carries the filters and a cursor into the database query', async () => {
    mock.setRows([{ id: S, name: 'Plant A', code: 'NSM-PN', status: 'active' }]);
    const paged = await get('/v1/sites?limit=1&status=active&q=plant');
    expect(paged.status).toBe(200);
    expect(paged.body.nextCursor).toBeTruthy();
    const pagedQuery = mock.sel[mock.sel.length - 1].query;
    expect(pagedQuery).toMatchObject({ status: 'eq.active', limit: '1' });
    expect(pagedQuery.or).toBe('(name.ilike.*plant*,code.ilike.*plant*,location.ilike.*plant*)');
    const next = await get(`/v1/sites?limit=1&cursor=${encodeURIComponent(paged.body.nextCursor)}`);
    expect(next.status).toBe(200);
    expect(mock.sel[mock.sel.length - 1].query.or).toBe(`(name.gt."Plant A",and(name.eq."Plant A",id.gt.${S}))`);
  });

  it('a tampered cursor is 400 invalid_cursor before any database call', async () => {
    const res = await get('/v1/sites?cursor=not-a-cursor');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('invalid_cursor');
    expect(dataCalls()).toHaveLength(0);
  });

  it('refuses a missing, malformed or conflicting tenant before any database call', async () => {
    for (const call of [
      request(app.getHttpServer()).get('/v1/sites').set('Authorization', 'Bearer tok'),
      get('/v1/sites', 'not-a-uuid'),
      request(app.getHttpServer()).get(`/v1/sites?tenantId=${T}`).set('Authorization', 'Bearer tok').set('X-Tenant-Id', U),
    ]) {
      const res = await call;
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('invalid_tenant_id');
      expect(typeof res.body.error.messageAr).toBe('string');
    }
    expect(dataCalls()).toHaveLength(0);
  });

  it('requires a bearer token', async () => {
    expect((await request(app.getHttpServer()).get('/v1/sites').set('X-Tenant-Id', T)).status).toBe(401);
  });

  it('a create without manage_structure is 403 capability_denied and writes nothing', async () => {
    mock.pg.rpc.mockImplementationOnce(async (fn: string, args: Record<string, unknown>): Promise<unknown> => { mock.rpc.push({ fn, args }); return false; });
    const res = await request(app.getHttpServer()).post('/v1/sites').set('Authorization', 'Bearer tok').set('X-Tenant-Id', T).send({ name: 'Plant C', code: 'nsm-c3' });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('capability_denied');
    expect(mock.rpc.filter((c) => c.fn === 'site_create')).toHaveLength(0);
  });

  it('a create asks the database, upper-cases the code and answers the stored site', async () => {
    mock.setRows([{ id: S, name: 'Plant C', code: 'NSM-C3', status: 'active' }]);
    const res = await request(app.getHttpServer()).post('/v1/sites').set('Authorization', 'Bearer tok').set('X-Tenant-Id', T).send({ name: 'Plant C', code: 'nsm-c3', location: 'Jeddah' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ id: S, code: 'NSM-C3' });
    const call = mock.rpc.find((c) => c.fn === 'site_create');
    expect(call?.args).toEqual({ p_tenant_id: T, p_name: 'Plant C', p_name_ar: 'Plant C', p_code: 'NSM-C3', p_location: 'Jeddah', p_location_ar: 'Jeddah', p_site_lead_name: null, p_status: 'active' });
  });

  it('a create whose RPC answers a jsonb row is 201 with that id, not a 502 after the write', async () => {
    // api.site_create returns jsonb ({"id":...,"code":...,"name":...}), not a uuid. Demanding a string here answered 502
    // database_error on a committed row, and every retry wrote another row.
    mock.setCreateAnswer({ id: S, code: 'NSM-C4', name: 'Plant D', status: 'active' });
    mock.setRows([{ id: S, name: 'Plant D', code: 'NSM-C4', status: 'active' }]);
    const res = await request(app.getHttpServer()).post('/v1/sites').set('Authorization', 'Bearer tok').set('X-Tenant-Id', T).send({ name: 'Plant D', code: 'nsm-c4' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ id: S, code: 'NSM-C4' });
    expect(mock.rpc.filter((c) => c.fn === 'site_create')).toHaveLength(1);
  });

  it('a create whose answer carries no id at all is still 502 database_error', async () => {
    mock.setCreateAnswer({ code: 'NSM-C5' });
    const res = await request(app.getHttpServer()).post('/v1/sites').set('Authorization', 'Bearer tok').set('X-Tenant-Id', T).send({ name: 'Plant E', code: 'nsm-c5' });
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('database_error');
  });

  it('a duplicate code is 409 code_taken, so the client never retries a write that already landed', async () => {
    mock.pg.rpcSingle.mockImplementationOnce(async (fn: string, args: Record<string, unknown>): Promise<unknown> => {
      mock.rpc.push({ fn, args });
      throw new PostgrestError(409, '23505', 'code_taken');
    });
    const res = await request(app.getHttpServer()).post('/v1/sites').set('Authorization', 'Bearer tok').set('X-Tenant-Id', T).send({ name: 'Plant C', code: 'nsm-c3' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('code_taken');
    expect(mock.rpc.filter((c) => c.fn === 'site_create')).toHaveLength(1);
  });

  it('a create with no name or code is 400 validation_failed with the field list and no database call', async () => {
    const res = await request(app.getHttpServer()).post('/v1/sites').set('Authorization', 'Bearer tok').set('X-Tenant-Id', T).send({ code: 'NSM-C3' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('validation_failed');
    expect(Array.isArray(res.body.error.details.fields)).toBe(true);
    expect(mock.rpc.filter((c) => c.fn === 'site_create')).toHaveLength(0);
  });
});
