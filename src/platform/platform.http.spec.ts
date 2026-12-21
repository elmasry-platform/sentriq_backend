import request from 'supertest';
import { buildApp, Harness } from '../../test/harness';
import { clientRequestId } from '../common/client-request-id';
import { PostgrestError } from '../supabase/postgrest.service';

const C = '2f42ca82-3c8d-45ac-8565-1eeb13e44ae3';
const G = '9f9e9d9c-9b9a-4999-8999-888888888888';
const O = '55555555-5555-4555-8555-555555555555';
const M = '66666666-6666-4666-8666-666666666666';
const X = '77777777-7777-4777-8777-777777777777';
const E = '2f52f0c1-90c1-4546-ad66-f51dc3a03635';
const P = '3f52f0c1-90c1-4546-ad66-f51dc3a03636';

describe('the platform control plane (CONTRACT §3)', () => {
  let h: Harness;
  beforeAll(async () => { h = await buildApp(); });
  afterAll(async () => { await h.close(); });
  beforeEach(() => { h.rpc.length = 0; h.sel.length = 0; h.setRows([]); h.setRpc(() => null); h.setAuthorize(true); });

  const auth = (r: request.Test) => r.set('Authorization', 'Bearer tok');
  const authorizeCall = () => h.rpc.find((c) => c.fn === 'authorize');

  it('every platform route asks the database for the platform capability before it does anything', async () => {
    await auth(request(h.app.getHttpServer()).get('/v1/platform/companies'));
    expect(authorizeCall()?.args).toEqual({ p_tenant_id: null, p_permission_key: 'platform.tenants.manage', p_action: 'read', p_site_id: null, p_org_unit_id: null, p_task_kind: null, p_task_id: null });
    h.rpc.length = 0;
    await auth(request(h.app.getHttpServer()).post('/v1/platform/operators')).send({ name: 'Salma', email: 's@example.com' });
    expect(authorizeCall()?.args).toMatchObject({ p_permission_key: 'platform.tenants.manage', p_action: 'write' });
  });

  it('a denied capability is 403 capability_denied and no write is attempted', async () => {
    h.setAuthorize(false);
    const res = await auth(request(h.app.getHttpServer()).post('/v1/platform/companies'))
      .set('Idempotency-Key', 'idem-key-0001')
      .send({ name: 'Northstar', code: 'NSM-01', superadminName: 'Ahmed', superadminEmail: 'a@example.com' });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('capability_denied');
    expect(h.rpc.filter((c) => c.fn === 'platform_company_provision')).toHaveLength(0);
  });

  it('lists companies through the platform RPC, with the contract envelope and the filters applied', async () => {
    // The register is read through api.platform_list_companies: the v_platform_companies view is emptied for an
    // operator by core.tenants' audit-boundary policy, so reading it answered zero companies.
    h.setRpc((fn) => (fn === 'platform_list_companies'
      ? { rows: [
          { id: C, code: 'NSM-01', name: 'Northstar', name_ar: 'نورث ستار', status: 'active', profile_complete: true, active_module_count: 3 },
          { id: G, code: 'OTH-02', name: 'Other', name_ar: 'أخرى', status: 'suspended', profile_complete: false, active_module_count: 0 },
        ] }
      : null));
    const res = await auth(request(h.app.getHttpServer()).get('/v1/platform/companies?status=active&q=north'));
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0]).toMatchObject({ id: C, code: 'NSM-01', nameAr: 'نورث ستار', profileComplete: true, activeModuleCount: 3 });
    expect(h.rpc.find((c) => c.fn === 'platform_list_companies')?.args).toEqual({ p_limit: 100, p_offset: 0 });
  });

  it('lists the operator roster through the platform RPC, naming the identity user_id as the operator id', async () => {
    // iam.platform_operators has RLS on with no SELECT policy, so the roster comes from
    // api.platform_operator_roster: the row carries user_id and the boolean active, not id and status.
    h.setRpc((fn) =>
      fn === 'platform_operator_roster'
        ? { rows: [{ user_id: O, name: 'Salma', email: 'salma@example.com', operator_role: 'owner', active: true, mfa_status: 'verified_aal2' }], limit: 100, offset: 0 }
        : null,
    );
    const res = await auth(request(h.app.getHttpServer()).get('/v1/platform/operators'));
    expect(res.status).toBe(200);
    expect(res.body.items[0]).toMatchObject({ id: O, name: 'Salma', email: 'salma@example.com', role: 'owner', status: 'active', mfaStatus: 'verified_aal2' });
    expect(h.rpc.find((c) => c.fn === 'platform_operator_roster')?.args).toEqual({ p_limit: 100, p_offset: 0 });
    expect(h.sel.filter((c) => c.resource === 'v_platform_operators')).toHaveLength(0);
  });

  it('lists audit events with the verified operator identity and company through platform read surfaces', async () => {
    h.setRows({
      v_platform_audit_events: [{
        id: '77', workspaceId: C, actorId: O, action: 'platform.company.enter',
        recordType: 'tenant', recordId: C, summary: { access: 'platform_owner_read_only' },
        at: '2026-12-21T10:00:00Z', note: 'support review',
      }],
      v_platform_company_names: [{ id: C, code: 'NSM-01', name: 'Northstar' }],
    });
    h.setRpc((fn) => fn === 'platform_operator_roster'
      ? { rows: [{ user_id: O, name: 'Salma', email: 'salma@example.com', operator_role: 'owner', active: true }] }
      : null);

    const res = await auth(request(h.app.getHttpServer()).get('/v1/platform/audit'));
    expect(res.status).toBe(200);
    expect(res.body.items[0]).toMatchObject({
      company: { id: C, name: 'Northstar', code: 'NSM-01' },
      actor: { id: O, name: 'Salma', email: 'salma@example.com', platformRole: 'owner', kind: 'platform_operator' },
      action: 'platform.company.enter',
      note: 'support review',
    });
    expect(h.rpc.find((call) => call.fn === 'platform_operator_roster')?.args).toEqual({ p_limit: 100, p_offset: 0 });
    expect(h.sel.some((call) => call.resource === 'v_platform_operators')).toBe(false);
    expect(h.sel.some((call) => call.resource === 'v_platform_companies')).toBe(false);
    expect(h.sel.some((call) => call.resource === 'v_platform_company_names')).toBe(true);
  });

  it('provisioning needs an Idempotency-Key and then sends it to the database', async () => {
    const body = { name: 'Northstar', code: 'nsm-01', superadminName: 'Ahmed', superadminEmail: 'A@Example.com', industry: 'Mining', region: 'Riyadh' };
    const missing = await auth(request(h.app.getHttpServer()).post('/v1/platform/companies')).send(body);
    expect(missing.status).toBe(400);
    expect(missing.body.error.code).toBe('validation_failed');
    expect(h.rpc.filter((c) => c.fn === 'platform_company_provision')).toHaveLength(0);

    // The database now writes the HSE grant the authorization model reads, and answers its id with the plan row's.
    h.setRpc((fn) => (fn === 'platform_company_provision' ? { id: C, code: 'NSM-01', entitlement_id: E, invitation_id: P, grant_id: G } : null));
    const ok = await auth(request(h.app.getHttpServer()).post('/v1/platform/companies')).set('Idempotency-Key', 'idem-key-0001').send(body);
    expect(ok.status).toBe(201);
    expect(ok.body).toEqual({ id: C, code: 'NSM-01', entitlementId: E, invitationId: P, grantId: G });
    expect(h.rpc.find((c) => c.fn === 'platform_company_provision')?.args).toEqual({
      p_name: 'Northstar', p_name_ar: 'Northstar', p_code: 'NSM-01', p_industry: 'Mining', p_region: 'Riyadh',
      p_superadmin_name: 'Ahmed', p_superadmin_email: 'a@example.com', p_client_request_id: clientRequestId('idem-key-0001'),
    });
  });

  it('a tenant code outside the NSM-01 shape is refused before the database', async () => {
    const res = await auth(request(h.app.getHttpServer()).post('/v1/platform/companies')).set('Idempotency-Key', 'idem-key-0001')
      .send({ name: 'N', code: 'northstar', superadminName: 'A', superadminEmail: 'a@example.com' });
    expect(res.status).toBe(400);
    expect(h.rpc.filter((c) => c.fn === 'platform_company_provision')).toHaveLength(0);
  });

  it('a status change without a reason is refused; with one it reaches the database', async () => {
    const noReason = await auth(request(h.app.getHttpServer()).patch(`/v1/platform/companies/${C}/status`)).send({ status: 'suspended' });
    expect(noReason.status).toBe(400);
    h.setRpc((fn) => (fn === 'platform_list_companies' ? { rows: [{ id: C, status: 'suspended' }] } : null));
    const ok = await auth(request(h.app.getHttpServer()).patch(`/v1/platform/companies/${C}/status`)).send({ status: 'suspended', reason: 'non-payment' });
    expect(ok.status).toBe(200);
    expect(h.rpc.find((c) => c.fn === 'platform_company_status')?.args).toEqual({ p_tenant: C, p_status: 'suspended', p_reason: 'non-payment' });
  });

  it('an entitlement patch with nothing to change is refused', async () => {
    const res = await auth(request(h.app.getHttpServer()).patch(`/v1/platform/companies/${C}/entitlements/${E}`)).send({});
    expect(res.status).toBe(400);
    expect(h.rpc.filter((c) => c.fn === 'platform_entitlement_patch')).toHaveLength(0);
  });

  it('an entitlement patch carries state, days and expiry', async () => {
    h.setRows({ v_company_entitlements: [{ id: E, module_key: 'hse_core', state: 'enabled', duration_days: 400, expires_date: '2027-12-15' }] });
    const res = await auth(request(h.app.getHttpServer()).patch(`/v1/platform/companies/${C}/entitlements/${E}`)).send({ state: 'enabled', durationDays: 400, expiresDate: '2027-12-15' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: E, moduleKey: 'hse_core', durationDays: 400 });
    expect(h.rpc.find((c) => c.fn === 'platform_entitlement_patch')?.args).toEqual({ p_tenant: C, p_entitlement: E, p_state: 'enabled', p_duration_days: 400, p_expires_date: '2027-12-15', p_module_key: null });
  });

  it('an exception needs a rationale and a future expiry', async () => {
    const noRationale = await auth(request(h.app.getHttpServer()).post(`/v1/platform/companies/${C}/exceptions`)).send({ targetPersonId: P, capabilityName: 'publish_forms', expiresDate: '2099-01-01' });
    expect(noRationale.status).toBe(400);
    const past = await auth(request(h.app.getHttpServer()).post(`/v1/platform/companies/${C}/exceptions`)).send({ targetPersonId: P, capabilityName: 'publish_forms', rationale: 'audit follow-up', expiresDate: '2020-01-01' });
    expect(past.status).toBe(400);
    expect(past.body.error.code).toBe('expiry_in_past');
  });

  it('a subowner attempt on an operator mutation answers the database owner_only, not a silent success', async () => {
    h.setRpc((fn) => { if (fn === 'platform_operator_add') throw new PostgrestError(400, 'P0001', 'owner_only'); return null; });
    const res = await auth(request(h.app.getHttpServer()).post('/v1/platform/operators')).send({ name: 'Salma', email: 's@example.com' });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('owner_only');
    expect(res.body.error.messageAr).toMatch(/[\u0600-\u06FF]/);
  });

  it('an operator address with no account answers the third outcome: the invitation path, not a field error', async () => {
    h.setRpc((fn) => {
      if (fn === 'platform_operator_add') {
        throw new PostgrestError(400, '22023', 'validation_failed', undefined, 'no auth user for that email; issue a platform invitation first');
      }
      return null;
    });
    const res = await auth(request(h.app.getHttpServer()).post('/v1/platform/operators')).send({ name: 'Salma', email: 'nobody@example.com' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('operator_invitation_required');
    expect(res.body.error.messageAr).toContain('دعوة');
  });

  it('an operator status outside active/deactivated is refused', async () => {
    const res = await auth(request(h.app.getHttpServer()).patch(`/v1/platform/operators/${P}/status`)).send({ status: 'paused' });
    expect(res.status).toBe(400);
  });

  it('a platform invitation carries the company and the role scope, with an idempotency key', async () => {
    const missingKey = await auth(request(h.app.getHttpServer()).post('/v1/platform/invitations')).send({ recipientName: 'R', email: 'r@example.com', companyId: C, roleScope: 'company_admin' });
    expect(missingKey.status).toBe(400);
    // The issue call answers the whole invitation, token included. Reading it back afterwards answered 404 for the
    // row it had just created, because that read went to the old iam.platform_invitations table.
    h.setRpc((fn) => (fn === 'platform_invitation_issue'
      ? { id: P, token: 'a'.repeat(64), tenantId: C, companyName: 'Northstar', recipientName: 'R', email: 'r@example.com', roleScope: 'company_admin', issuedAt: '2026-12-17', expiresAt: '2026-12-31', status: 'pending' }
      : null));
    const ok = await auth(request(h.app.getHttpServer()).post('/v1/platform/invitations')).set('Idempotency-Key', 'idem-key-0002').send({ recipientName: 'R', email: 'R@Example.com', companyId: C, roleScope: 'company_admin' });
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ id: P, recipientName: 'R', companyId: C, status: 'pending', companyName: 'Northstar' });
    expect(ok.body.acceptanceToken).toBe('a'.repeat(64));
    expect(h.rpc.find((c) => c.fn === 'platform_invitation_issue')?.args).toEqual({ p_recipient_name: 'R', p_email: 'r@example.com', p_tenant: C, p_role_scope: 'company_admin', p_client_request_id: clientRequestId('idem-key-0002') });
  });

  it('an invitation can only move to pending or revoked', async () => {
    const res = await auth(request(h.app.getHttpServer()).patch(`/v1/platform/invitations/${P}`)).send({ status: 'accepted' });
    expect(res.status).toBe(400);
    expect(h.rpc.filter((c) => c.fn === 'platform_invitation_set_status')).toHaveLength(0);
  });

  it('a missing company is 404 company_not_found with both messages', async () => {
    h.setRpc((fn) => (fn === 'platform_list_companies' ? { rows: [] } : null));
    const res = await auth(request(h.app.getHttpServer()).get(`/v1/platform/companies/${C}`));
    expect(res.status).toBe(404);
    expect(res.body.error).toMatchObject({ code: 'company_not_found' });
    expect(res.body.error.messageAr).toMatch(/[\u0600-\u06FF]/);
  });

  it('requires a bearer token', async () => {
    expect((await request(h.app.getHttpServer()).get('/v1/platform/companies')).status).toBe(401);
  });
});

/**
 * The id-or-name forms the database added for these four mutations: a platform operator works from what a person or a
 * plan screen shows, so the routes accept either the row id or the identifier they hold, and exactly one of the two.
 */
describe('the platform mutations take an id or the identifier the screen shows (CONTRACT §3)', () => {
  let h: Harness;
  beforeAll(async () => { h = await buildApp(); });
  afterAll(async () => { await h.close(); });
  beforeEach(() => { h.rpc.length = 0; h.sel.length = 0; h.setRows({}); h.setRpc(() => null); h.setAuthorize(true); });

  const auth = (r: request.Test) => r.set('Authorization', 'Bearer tok');
  const argsOf = (fn: string) => h.rpc.find((c) => c.fn === fn)?.args;

  it('an entitlement can be patched by module key instead of an entitlement id', async () => {
    h.setRpc((fn) => (fn === 'platform_entitlement_patch' ? { id: E, moduleKey: 'hse', state: 'enabled' } : null));
    h.setRows({ v_company_entitlements: [{ id: E, module_key: 'hse', state: 'enabled', duration_days: 365 }] });

    const res = await auth(request(h.app.getHttpServer()).patch(`/v1/platform/companies/${C}/entitlements/hse`)).send({ state: 'enabled' });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: E, moduleKey: 'hse', state: 'enabled' });
    expect(argsOf('platform_entitlement_patch')).toEqual({ p_tenant: C, p_entitlement: null, p_state: 'enabled', p_duration_days: null, p_expires_date: null, p_module_key: 'hse' });
    // The view row is read by the id the database resolved, so the response still carries the module label.
    expect(h.sel.find((c) => c.resource === 'v_company_entitlements')?.query).toMatchObject({ id: `eq.${E}` });
  });

  it('an exception can name the person by email, resolved inside this company only', async () => {
    h.setRpc((fn) => (fn === 'platform_exception_create' ? { id: X } : null));
    h.setRows({ v_superadmin_exceptions: [{ id: X, target_person_id: M, capability_name: 'hse.forms.approve', capability_name_ar: 'اعتماد النماذج', active: true }] });

    const res = await auth(request(h.app.getHttpServer()).post(`/v1/platform/companies/${C}/exceptions`))
      .send({ targetEmail: 'Nour.Samir@Example.com', capabilityName: 'hse.forms.approve', rationale: 'governance review', expiresDate: '2099-12-31' });

    expect(res.status).toBe(201);
    // The key identifies the capability and the catalogue's Arabic names it: both reach the screen.
    expect(res.body).toMatchObject({ capabilityName: 'hse.forms.approve', capabilityNameAr: 'اعتماد النماذج' });
    expect(argsOf('platform_exception_create')).toEqual({
      p_tenant: C, p_target_person: null, p_capability_name: 'hse.forms.approve', p_rationale: 'governance review',
      p_expires_date: '2099-12-31', p_target_email: 'nour.samir@example.com',
    });
  });

  it('an exception with both forms, or with neither, is refused before the database', async () => {
    const body = { capabilityName: 'hse.forms.approve', rationale: 'governance review', expiresDate: '2099-12-31' };
    const both = await auth(request(h.app.getHttpServer()).post(`/v1/platform/companies/${C}/exceptions`)).send({ ...body, targetPersonId: M, targetEmail: 'a@example.com' });
    expect(both.status).toBe(400);
    expect(both.body.code).toBe('validation_failed');
    const neither = await auth(request(h.app.getHttpServer()).post(`/v1/platform/companies/${C}/exceptions`)).send(body);
    expect(neither.status).toBe(400);
    expect(h.rpc.filter((c) => c.fn === 'platform_exception_create')).toEqual([]);
  });

  it('an operator can be deactivated by email instead of an id', async () => {
    h.setRpc((fn) => (fn === 'platform_operator_status' ? { id: O, status: 'deactivated' } : null));
    h.setRows({ v_platform_operators: [{ id: O, name: 'Salma', email: 'salma@example.com', status: 'deactivated' }] });

    const res = await auth(request(h.app.getHttpServer()).patch(`/v1/platform/operators/${encodeURIComponent('Salma@Example.com')}/status`)).send({ status: 'deactivated' });

    expect(res.status).toBe(200);
    expect(argsOf('platform_operator_status')).toEqual({ p_operator: null, p_status: 'deactivated', p_operator_email: 'salma@example.com' });
    expect(h.sel.find((c) => c.resource === 'v_platform_operators')?.query).toMatchObject({ id: `eq.${O}` });
  });

  it('an invitation can be revoked by the recipient address, and that form needs the company', async () => {
    const noCompany = await auth(request(h.app.getHttpServer()).patch(`/v1/platform/invitations/${encodeURIComponent('r@example.com')}`)).send({ status: 'revoked' });
    expect(noCompany.status).toBe(400);
    expect(noCompany.body.code).toBe('validation_failed');

    h.setRpc((fn) => {
      if (fn === 'platform_invitation_set_status') return { id: P, status: 'revoked' };
      if (fn === 'platform_list_invitations') return { rows: [{ id: P, status: 'revoked', tenant_id: C, email: 'r@example.com' }] };
      return null;
    });
    const ok = await auth(request(h.app.getHttpServer()).patch(`/v1/platform/invitations/${encodeURIComponent('r@example.com')}`)).send({ status: 'revoked', companyId: C });
    expect(ok.status).toBe(200);
    expect(argsOf('platform_invitation_set_status')).toEqual({ p_invitation: null, p_status: 'revoked', p_email: 'r@example.com', p_tenant: C });
  });

  it('a path segment that is neither an id nor an address is a field error, not a database call', async () => {
    const res = await auth(request(h.app.getHttpServer()).patch('/v1/platform/operators/not-an-id/status')).send({ status: 'deactivated' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('validation_failed');
    expect(h.rpc.filter((c) => c.fn === 'platform_operator_status')).toEqual([]);
  });

  it('the new refusal names are their own codes: an unknown address and an ambiguous one', async () => {
    h.setRpc((fn) => { if (fn === 'platform_operator_status') throw new PostgrestError(404, 'P0002', 'operator_not_found'); return null; });
    const missing = await auth(request(h.app.getHttpServer()).patch(`/v1/platform/operators/${encodeURIComponent('nobody@example.com')}/status`)).send({ status: 'deactivated' });
    expect(missing.status).toBe(404);
    expect(missing.body.code).toBe('operator_not_found');

    h.setRpc((fn) => { if (fn === 'platform_entitlement_patch') throw new PostgrestError(400, '22023', 'ambiguous_entitlement'); return null; });
    const ambiguous = await auth(request(h.app.getHttpServer()).patch(`/v1/platform/companies/${C}/entitlements/hse`)).send({ state: 'enabled' });
    expect(ambiguous.status).toBe(409);
    expect(ambiguous.body.code).toBe('ambiguous_entitlement');
    expect(ambiguous.body.error.messageAr).toContain('أكثر من صف');
  });
});
