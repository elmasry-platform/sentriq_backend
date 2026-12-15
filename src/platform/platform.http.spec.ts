import request from 'supertest';
import { buildApp, Harness } from '../../test/harness';
import { PostgrestError } from '../supabase/postgrest.service';

const C = '2f42ca82-3c8d-45ac-8565-1eeb13e44ae3';
const G = '9f9e9d9c-9b9a-4999-8999-888888888888';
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

  it('lists companies with the contract envelope and the keyset query', async () => {
    h.setRows({ v_platform_companies: [{ id: C, code: 'NSM-01', name: 'Northstar', name_ar: 'نورث ستار', status: 'active', profile_complete: true, active_module_count: 3 }] });
    const res = await auth(request(h.app.getHttpServer()).get('/v1/platform/companies?status=active&q=north'));
    expect(res.status).toBe(200);
    expect(res.body.items[0]).toMatchObject({ id: C, code: 'NSM-01', nameAr: 'نورث ستار', profileComplete: true, activeModuleCount: 3 });
    expect(h.sel[0].query).toMatchObject({ select: '*', order: 'name.asc,id.asc', limit: '50', status: 'eq.active' });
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
      p_superadmin_name: 'Ahmed', p_superadmin_email: 'a@example.com', p_client_request_id: 'idem-key-0001',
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
    h.setRows({ v_platform_companies: [{ id: C, status: 'suspended' }] });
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
    expect(h.rpc.find((c) => c.fn === 'platform_entitlement_patch')?.args).toEqual({ p_tenant: C, p_entitlement: E, p_state: 'enabled', p_duration_days: 400, p_expires_date: '2027-12-15' });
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
    h.setRows({ v_platform_invitations: [{ id: P, recipient_name: 'R', email: 'r@example.com', tenant_id: C, company_name: 'Northstar', role_scope: 'company_admin', status: 'pending' }] });
    h.setRpc((fn) => (fn === 'platform_invitation_issue' ? P : null));
    const ok = await auth(request(h.app.getHttpServer()).post('/v1/platform/invitations')).set('Idempotency-Key', 'idem-key-0002').send({ recipientName: 'R', email: 'R@Example.com', companyId: C, roleScope: 'company_admin' });
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ id: P, recipientName: 'R', companyId: C, status: 'pending' });
    expect(h.rpc.find((c) => c.fn === 'platform_invitation_issue')?.args).toEqual({ p_recipient_name: 'R', p_email: 'r@example.com', p_tenant: C, p_role_scope: 'company_admin', p_client_request_id: 'idem-key-0002' });
  });

  it('an invitation can only move to pending or revoked', async () => {
    const res = await auth(request(h.app.getHttpServer()).patch(`/v1/platform/invitations/${P}`)).send({ status: 'accepted' });
    expect(res.status).toBe(400);
    expect(h.rpc.filter((c) => c.fn === 'platform_invitation_set_status')).toHaveLength(0);
  });

  it('a missing company is 404 company_not_found with both messages', async () => {
    h.setRows({ v_platform_companies: [] });
    const res = await auth(request(h.app.getHttpServer()).get(`/v1/platform/companies/${C}`));
    expect(res.status).toBe(404);
    expect(res.body.error).toMatchObject({ code: 'company_not_found' });
    expect(res.body.error.messageAr).toMatch(/[\u0600-\u06FF]/);
  });

  it('requires a bearer token', async () => {
    expect((await request(h.app.getHttpServer()).get('/v1/platform/companies')).status).toBe(401);
  });
});
