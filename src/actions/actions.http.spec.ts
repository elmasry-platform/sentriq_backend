import 'reflect-metadata';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../app.module';
import { applyHardening } from '../hardening';
import { PostgrestError, PostgrestService } from '../supabase/postgrest.service';
import { ActionsService } from './actions.service';
import { FindingsService } from '../findings/findings.service';

const T = '33333333-3333-4333-8333-333333333333';
const A = '44444444-4444-4444-8444-444444444444';
const F = '55555555-5555-4555-8555-555555555555';
const M = '66666666-6666-4666-8666-666666666666';
const U = '11111111-1111-4111-8111-111111111111';

const row = {
  id: A, workspaceId: T, siteId: '77777777-7777-4777-8777-777777777777', findingId: F,
  inspectionId: '88888888-8888-4888-8888-888888888888', title: 'Extinguisher condition', description: 'Missing or expired',
  ownerMembershipId: M, ownerId: U, priority: 'high', status: 'open', responseDueAt: null, planDueAt: null,
  closureDueAt: null, revision: 1, createdAt: '2026-12-06T20:00:00Z', updatedAt: '2026-12-06T20:00:00Z',
};

/** The DB's own refusal, as PostgREST hands it back: the message is the exception name. */
const dbErr = (message: string, code = '22023') => new PostgrestError(400, code, message);

describe('ActionsService', () => {
  it('lists a tenant newest first, with the tenant filter the view does not carry', async () => {
    const calls: Array<{ resource: string; query: Record<string, string> }> = [];
    const pg = {
      select: async (resource: string, query: Record<string, string>) => {
        calls.push({ resource, query });
        return [row];
      },
    } as unknown as PostgrestService;
    const out = await new ActionsService(pg).list('tok', { tenantId: T });
    expect(calls[0].resource).toBe('v_actions');
    expect(calls[0].query).toEqual({ workspaceId: `eq.${T}`, select: '*', order: 'createdAt.desc', limit: '50', offset: '0' });
    // Additive: every portal-era key is still on the response, and the contracted journey keys sit beside them.
    expect(out[0]).toMatchObject(row);
    // assigneeId is its own column now: the legacy ownerId is not a fallback for it, so it stays null on a row that has none.
    expect(out[0]).toMatchObject({ id: row.id, titleEn: row.title, priority: row.priority, status: row.status, siteId: row.siteId, revision: row.revision, assigneeId: null });
  });

  it('filters by inspection, finding and status when asked', async () => {
    const calls: Array<Record<string, string>> = [];
    const pg = { select: async (_r: string, q: Record<string, string>) => { calls.push(q); return []; } } as unknown as PostgrestService;
    await new ActionsService(pg).list('tok', { tenantId: T, inspectionId: 'i1', findingId: F, status: 'in_progress', limit: 10, offset: 20 });
    expect(calls[0].inspectionId).toBe('eq.i1');
    expect(calls[0].findingId).toBe(`eq.${F}`);
    expect(calls[0].status).toBe('eq.in_progress');
    expect(calls[0].limit).toBe('10');
    expect(calls[0].offset).toBe('20');
  });

  it('mine=true narrows to the caller own active membership via userId, and fails closed without one', async () => {
    const queries: Array<{ resource: string; query: Record<string, string> }> = [];
    const pg = {
      select: async (resource: string, query: Record<string, string>) => {
        queries.push({ resource, query });
        if (resource === 'v_memberships') return [{ membershipId: M }];
        return [row];
      },
    } as unknown as PostgrestService;
    await new ActionsService(pg).list('tok', { tenantId: T, mine: 'true' }, U);
    expect(queries[0]).toEqual({
      resource: 'v_memberships',
      query: { id: `eq.${U}`, workspaceId: `eq.${T}`, status: 'eq.active', select: 'membershipId', limit: '1' },
    });
    expect(queries[1].query.ownerMembershipId).toBe(`eq.${M}`);

    // Without a caller userId, fail closed with [] without touching DB.
    const uncalled = { select: jest.fn() } as unknown as PostgrestService;
    expect(await new ActionsService(uncalled).list('tok', { tenantId: T, mine: 'true' })).toEqual([]);
    expect((uncalled.select as jest.Mock)).not.toHaveBeenCalled();

    const none = { select: async () => [] } as unknown as PostgrestService;
    expect(await new ActionsService(none).list('tok', { tenantId: T, mine: 'true' }, U)).toEqual([]);
  });

  it('one action: an unreadable or missing id is the same 404, never an empty body', async () => {
    const pg = { select: async () => [] } as unknown as PostgrestService;
    await expect(new ActionsService(pg).get('tok', T, A)).rejects.toMatchObject({ status: 404, response: { code: 'action_not_found' } });
  });

  it('the case file carries the work scope and its own audit timeline', async () => {
    const scoped = { ...row, description: 'Fit the new guard and verify it holds', scopeDescriptionAr: null };
    const update = { id: 'u1', workspaceId: T, actionId: A, actorId: U, actorMembershipId: M, actorName: 'Ahmed Samir', status: 'in_progress', comment: 'Parts ordered', at: '2026-12-06T21:52:30Z' };
    const calls: Array<{ resource: string; query: Record<string, string> }> = [];
    const pg = {
      select: async (resource: string, query: Record<string, string>) => {
        calls.push({ resource, query });
        return resource === 'v_actions' ? [scoped] : [update];
      },
    } as unknown as PostgrestService;

    const out = await new ActionsService(pg).get('tok', T, A);

    // The English scope lives in `description` on a journey action; the screen reads scopeDescriptionEn and used to get nothing.
    expect(out.scopeDescriptionEn).toBe('Fit the new guard and verify it holds');
    // The timeline is the action's own lifecycle rows, in the shape the case file renders.
    expect(calls[1]).toEqual({ resource: 'v_action_updates', query: { workspaceId: `eq.${T}`, actionId: `eq.${A}`, select: '*', order: 'at.asc' } });
    expect(out.timeline).toEqual([{ id: 'u1', at: '2026-12-06T21:52:30Z', actorName: 'Ahmed Samir', actorRole: null, actionEn: 'Status set to in progress', note: 'Parts ordered' }]);
  });

  it('names the assignee and the reviewer from the membership the action points at', async () => {
    const unowned = { ...row, assigneeId: M, assigneeName: null, reviewerId: '99999999-9999-4999-8999-999999999999', reviewerName: null };
    const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
    const pg = {
      select: async () => [unowned],
      rpc: async (fn: string, args: Record<string, unknown>) => {
        calls.push({ fn, args });
        return [
          { membership_id: M, display_name: 'Ahmed Samir' },
          { membership_id: '99999999-9999-4999-8999-999999999999', display_name: 'Mona Abdelrahman' },
        ];
      },
    } as unknown as PostgrestService;

    const out = await new ActionsService(pg).list('tok', { tenantId: T });

    // The em dash in the register was a stored column that a pre-journey action left null, not an absent owner.
    expect(out[0].assigneeName).toBe('Ahmed Samir');
    expect(out[0].reviewerName).toBe('Mona Abdelrahman');
    // The names come from api.member_display_names, which reads the roster for a member of this company; the
    // tenant-scoped view cannot, because a company_admin only reads a slice of it.
    expect(calls).toEqual([{ fn: 'member_display_names', args: { p_tenant: T, p_memberships: [M, '99999999-9999-4999-8999-999999999999'] } }]);
  });

  it('a membership read the caller may not make leaves the name empty instead of failing the page', async () => {
    const unowned = { ...row, assigneeId: M, assigneeName: null, reviewerId: null, reviewerName: null };
    const pg = {
      select: async () => [unowned],
      rpc: async () => {
        throw new PostgrestError(403, '42501', 'permission denied for function member_display_names');
      },
    } as unknown as PostgrestService;

    const out = await new ActionsService(pg).list('tok', { tenantId: T });
    expect(out[0].assigneeName).toBeNull();
    expect(out[0].id).toBe(row.id);
  });

  it('creates through api.action_create with the finding as the source of site and inspection', async () => {
    let seen: { fn: string; args: Record<string, unknown> } | null = null;
    const pg = { rpcSingle: async (fn: string, args: Record<string, unknown>) => { seen = { fn, args }; return A; } } as unknown as PostgrestService;
    const out = await new ActionsService(pg).create('tok', { tenantId: T, findingId: F, ownerMembershipId: M, planDueAt: '2026-12-20T00:00:00Z' });
    expect(out).toEqual({ id: A });
    expect(seen!.fn).toBe('action_create');
    expect(seen!.args).toMatchObject({ p_tenant_id: T, p_finding_id: F, p_owner_membership_id: M, p_plan_due_at: '2026-12-20T00:00:00Z', p_title: null, p_priority: null });
  });

  it('translates the database refusals: conflict, unprocessable owner, and the guard transition sentence', async () => {
    const fail = (e: Error) => ({ rpcSingle: async () => { throw e; } }) as unknown as PostgrestService;
    await expect(new ActionsService(fail(dbErr('action_revision_conflict', 'SY001'))).update('tok', A, { tenantId: T, expectedRevision: 1 }))
      .rejects.toMatchObject({ status: 409, response: { code: 'action_revision_conflict' } });
    await expect(new ActionsService(fail(dbErr('action_owner_invalid'))).create('tok', { tenantId: T, findingId: F, ownerMembershipId: M }))
      .rejects.toMatchObject({ status: 422, response: { code: 'action_owner_invalid' } });
    await expect(new ActionsService(fail(dbErr('assigned action fields or transition are restricted', '42501'))).update('tok', A, { tenantId: T, expectedRevision: 1, status: 'closed' }))
      .rejects.toMatchObject({ status: 403, response: { code: 'action_transition_not_permitted' } });
  });

  it('maps every refusal PR #45 raises, so an authorization failure is never a success and never a conflict', async () => {
    const fail = (e: Error) => ({ rpcSingle: async () => { throw e; } }) as unknown as PostgrestService;
    // api.action_update checks permission BEFORE it compares the revision, so a caller without the right
    // gets 403 and cannot use the difference between 403 and 409 to probe for an action's revision.
    await expect(new ActionsService(fail(dbErr('insufficient_privilege', '42501'))).update('tok', A, { tenantId: T, expectedRevision: 9 }))
      .rejects.toMatchObject({ status: 403, response: { code: 'action_transition_not_permitted' } });
    // A finding on a draft inspection the caller may not read answers exactly like a missing finding.
    await expect(new ActionsService(fail(dbErr('finding_not_found', '22023'))).create('tok', { tenantId: T, findingId: F, ownerMembershipId: M }))
      .rejects.toMatchObject({ status: 404, response: { code: 'finding_not_found' } });
    await expect(new ActionsService(fail(dbErr('action_status_invalid', '22023'))).update('tok', A, { tenantId: T, expectedRevision: 1, status: 'closed' }))
      .rejects.toMatchObject({ status: 422, response: { code: 'action_status_invalid' } });
    await expect(new ActionsService(fail(dbErr('action_comment_invalid', '22023'))).comment('tok', A, { tenantId: T, comment: '   ' }))
      .rejects.toMatchObject({ status: 422, response: { code: 'action_comment_invalid' } });
    await expect(new ActionsService(fail(dbErr('action_read_not_permitted', '42501'))).comment('tok', A, { tenantId: T, comment: 'note' }))
      .rejects.toMatchObject({ status: 403, response: { code: 'action_read_not_permitted' } });
    await expect(new ActionsService(fail(dbErr('not_authenticated', '42501'))).create('tok', { tenantId: T, findingId: F, ownerMembershipId: M }))
      .rejects.toMatchObject({ status: 403 });
  });

  it('reads the history rows api.v_action_updates returns, actor name included', async () => {
    const row = { id: 'u1', workspaceId: T, actionId: A, actorId: U, status: 'open', comment: 'Started', at: '2026-12-06T20:00:00Z', actorMembershipId: M, actorName: 'Mona' };
    let seen: { resource: string; query: Record<string, string> } | null = null;
    const pg = { select: async (resource: string, query: Record<string, string>) => { seen = { resource, query }; return [row]; } } as unknown as PostgrestService;
    const out = await new ActionsService(pg).updates('tok', T, A);
    expect(seen!.resource).toBe('v_action_updates');
    expect(seen!.query).toMatchObject({ workspaceId: `eq.${T}`, actionId: `eq.${A}`, order: 'at.asc', select: '*' });
    expect(out[0]).toMatchObject({ actorName: 'Mona', actorMembershipId: M, status: 'open' });
  });

  it('updates with the revision the caller read and returns the new one', async () => {
    let seen: { fn: string; args: Record<string, unknown> } | null = null;
    const pg = { rpcSingle: async (fn: string, args: Record<string, unknown>) => { seen = { fn, args }; return 2; } } as unknown as PostgrestService;
    expect(await new ActionsService(pg).update('tok', A, { tenantId: T, expectedRevision: 1, status: 'in_progress' })).toEqual({ revision: 2 });
    expect(seen!.fn).toBe('action_update');
    expect(seen!.args).toMatchObject({ p_action_id: A, p_expected_revision: 1, p_status: 'in_progress', p_owner_membership_id: null });
  });
});

describe('FindingsService', () => {
  it('reads a company findings newest first and can narrow to one inspection', async () => {
    const calls: Array<{ resource: string; query: Record<string, string> }> = [];
    const pg = { select: async (resource: string, query: Record<string, string>) => { calls.push({ resource, query }); return [{ id: F, title: 'x' }]; } } as unknown as PostgrestService;
    const out = await new FindingsService(pg).list('tok', { tenantId: T, inspectionId: 'i1' });
    expect(calls[0].resource).toBe('v_findings');
    expect(calls[0].query).toMatchObject({ workspaceId: `eq.${T}`, inspectionId: 'eq.i1', order: 'createdAt.desc' });
    // CONTRACT §5.3: a finding list answers finding summaries - the English title is lifted out of `title`.
    expect(out[0]).toMatchObject({ id: F, titleEn: 'x', severity: null, linkedActionIds: [] });
  });
});

describe('actions and findings over HTTP (sent to DB (mock))', () => {
  const USER = { id: U, email: 'u@example.com' };
  let app: INestApplication;
  let seen: Array<{ url: string; method: string; headers: Record<string, string>; body?: string }>;
  const authResponse = { ok: true, status: 200, json: () => Promise.resolve(USER) } as unknown as Response;
  const json = (body: unknown, status = 200) => ({ ok: true, status, text: () => Promise.resolve(JSON.stringify(body)), json: () => Promise.resolve(body) }) as unknown as Response;

  beforeAll(async () => {
    process.env.SUPABASE_URL = 'https://ref.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'anon';
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    applyHardening(app);
    // Same strict pipeline main.ts installs, so the DTO rules are the ones under test.
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
  });
  afterAll(async () => { await app.close(); });

  beforeEach(() => {
    seen = [];
    jest.spyOn(globalThis, 'fetch').mockImplementation((url: unknown, init?: { method?: string; headers?: Record<string, string>; body?: string }) => {
      const u = String(url);
      if (u.includes('/auth/v1/user')) return Promise.resolve(authResponse);
      seen.push({ url: u, method: init?.method ?? 'GET', headers: (init?.headers ?? {}) as Record<string, string>, body: init?.body });
      if (u.includes('/rest/v1/rpc/action_create')) return Promise.resolve(json(A, 200));
      if (u.includes('/rest/v1/v_actions')) return Promise.resolve(json([row]));
      if (u.includes('/rest/v1/v_findings')) return Promise.resolve(json([{ id: F, title: 'Extinguisher condition', priority: 'high', status: 'open' }]));
      return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({ message: 'unexpected call' }), text: () => Promise.resolve('{}') } as unknown as Response);
    });
  });

/**
 * The handler's own database calls. SupabaseAuthGuard reads the company's status once on every request that names a
 * company (`v_my_tenants`) before any handler runs; that read is a refusal gate, not the handler's data call, so the
 * assertions below index this list rather than every call the request made.
 */
const dataCalls = () => seen.filter((call) => !call.url.includes('/v_my_tenants'));
  afterEach(() => jest.restoreAllMocks());

  it('GET /v1/actions returns the tenant rows through api.v_actions with the caller token', async () => {
    const res = await request(app.getHttpServer()).get(`/v1/actions?tenantId=${T}`).set('Authorization', 'Bearer tok');
    expect(res.status).toBe(200);
    expect(res.body[0]).toMatchObject({ id: row.id, priority: row.priority, status: row.status });
    const url = new URL(dataCalls()[0].url);
    expect(url.pathname).toBe('/rest/v1/v_actions');
    expect(url.searchParams.get('workspaceId')).toBe(`eq.${T}`);
    expect(dataCalls()[0].headers.authorization).toBe('Bearer tok');
    expect(dataCalls()[0].headers['Accept-Profile']).toBe('api');
  });

  it('GET /v1/actions?mine=true resolves caller active membership via authUser.id (F-BE-07)', async () => {
    jest.spyOn(globalThis, 'fetch').mockImplementation((url: unknown, init?: { method?: string; headers?: Record<string, string>; body?: string }) => {
      const u = String(url);
      if (u.includes('/auth/v1/user')) return Promise.resolve(authResponse);
      seen.push({ url: u, method: init?.method ?? 'GET', headers: (init?.headers ?? {}) as Record<string, string>, body: init?.body });
      if (u.includes('/rest/v1/v_memberships')) return Promise.resolve(json([{ membershipId: M }]));
      if (u.includes('/rest/v1/v_actions')) return Promise.resolve(json([row]));
      return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({ message: 'unexpected' }), text: () => Promise.resolve('{}') } as unknown as Response);
    });
    const res = await request(app.getHttpServer()).get(`/v1/actions?tenantId=${T}&mine=true`).set('Authorization', 'Bearer tok');
    expect(res.status).toBe(200);
    expect(res.body[0]).toMatchObject({ id: row.id, priority: row.priority, status: row.status });
    const memUrl = new URL(dataCalls()[0].url);
    expect(memUrl.pathname).toBe('/rest/v1/v_memberships');
    expect(memUrl.searchParams.get('id')).toBe(`eq.${U}`);
    expect(memUrl.searchParams.get('workspaceId')).toBe(`eq.${T}`);
    expect(memUrl.searchParams.get('status')).toBe('eq.active');
    const actUrl = new URL(dataCalls()[1].url);
    expect(actUrl.pathname).toBe('/rest/v1/v_actions');
    expect(actUrl.searchParams.get('ownerMembershipId')).toBe(`eq.${M}`);
  });

  it('GET /v1/findings returns a company findings and refuses a malformed tenantId before any database call', async () => {
    const ok = await request(app.getHttpServer()).get(`/v1/findings?tenantId=${T}`).set('Authorization', 'Bearer tok');
    expect(ok.status).toBe(200);
    expect(ok.body).toHaveLength(1);
    seen = [];
    const bad = await request(app.getHttpServer()).get('/v1/findings?tenantId=nope').set('Authorization', 'Bearer tok');
    expect(bad.status).toBe(400);
    expect(seen).toHaveLength(0);
  });

  it('POST /v1/actions creates and answers 201 with the new id', async () => {
    const res = await request(app.getHttpServer()).post('/v1/actions').set('Authorization', 'Bearer tok')
      .send({ tenantId: T, findingId: F, ownerMembershipId: M });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ id: A });
    const rpc = seen.find((s) => s.url.includes('/rpc/action_create'));
    expect(rpc).toBeDefined();
    expect(JSON.parse(rpc!.body as string)).toMatchObject({ p_tenant_id: T, p_finding_id: F, p_owner_membership_id: M });
  });

  it('POST /v1/actions refuses an unknown priority and a non-uuid owner without calling the database', async () => {
    for (const body of [
      { tenantId: T, findingId: F, ownerMembershipId: M, priority: 'urgent' },
      { tenantId: T, findingId: F, ownerMembershipId: 'nope' },
    ]) {
      seen = [];
      const res = await request(app.getHttpServer()).post('/v1/actions').set('Authorization', 'Bearer tok').send(body);
      expect(res.status).toBe(400);
      expect(seen).toHaveLength(0);
    }
  });

  it('requires a bearer token on both routes', async () => {
    expect((await request(app.getHttpServer()).get(`/v1/actions?tenantId=${T}`)).status).toBe(401);
    expect((await request(app.getHttpServer()).get(`/v1/findings?tenantId=${T}`)).status).toBe(401);
  });
});
