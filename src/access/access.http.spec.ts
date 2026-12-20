import request from 'supertest';
import { buildApp, Harness } from '../../test/harness';
import { PostgrestError } from '../supabase/postgrest.service';

const T = '33333333-3333-4333-8333-333333333333';
const R = '2f42ca82-3c8d-45ac-8565-1eeb13e44ae3';
const P = '2f52f0c1-90c1-4546-ad66-f51dc3a03635';
// The membership the person carries: what the access-rule functions key on.
const M = '9c1f6b0a-3d2e-4b7f-9a55-1f0d2c3b4a69';
const personRow = { id: P, membership_id: M };

describe('company access, invitations and the module view (CONTRACT §4.3)', () => {
  let h: Harness;
  beforeAll(async () => { h = await buildApp(); });
  afterAll(async () => { await h.close(); });
  beforeEach(() => { h.rpc.length = 0; h.sel.length = 0; h.setRows([]); h.setRpc(() => null); h.setAuthorize(true); });

  const get = (path: string) => request(h.app.getHttpServer()).get(path).set('Authorization', 'Bearer tok').set('X-Tenant-Id', T);
  const patch = (path: string, body: unknown) => request(h.app.getHttpServer()).patch(path).set('Authorization', 'Bearer tok').set('X-Tenant-Id', T).send(body as object);
  const post = (path: string, body?: unknown) => request(h.app.getHttpServer()).post(path).set('Authorization', 'Bearer tok').set('X-Tenant-Id', T).send(body as object);

  it('lists the rules of one person with the bilingual labels and the deny reason', async () => {
    h.setRows({ v_people: [personRow], v_company_access_rules: [{ id: R, person_id: M, capability_key: 'verify_critical_closure', capability_label: 'Verify critical closure', capability_label_ar: 'اعتماد الإغلاق الحرج', scope_type: 'task', scope_detail: 'Critical and high only', scope_detail_ar: 'الحرج والمرتفع فقط', rule: 'denied', explicit_deny_reason: 'Separation of duties', explicit_deny_reason_ar: 'فصل المهام' }] });
    const res = await get(`/v1/access-rules?personId=${P}`);
    expect(res.status).toBe(200);
    expect(res.body.items[0]).toMatchObject({ capabilityKey: 'verify_critical_closure', capabilityLabelAr: 'اعتماد الإغلاق الحرج', rule: 'denied', explicitDenyReasonAr: 'فصل المهام' });

    // Every catalogue key has an Arabic name (label_ar is NOT NULL), so the screen shows it with the key beside it.
    h.setRows({ v_people: [personRow], v_company_access_rules: [{ id: R, person_id: M, capability_key: 'export', capability_label: 'Export', capability_label_ar: 'التصدير', scope_type: 'company', rule: 'allowed' }] });
    const named = await get(`/v1/access-rules?personId=${P}`);
    expect(named.body.items[0]).toMatchObject({ capabilityKey: 'export', capabilityLabel: 'Export', capabilityLabelAr: 'التصدير' });
    // The read resolves the person to the membership before it filters, so the screen's person id works.
    expect(h.sel[0].query).toMatchObject({ workspaceId: `eq.${T}`, id: `eq.${P}` });
    expect(h.sel[1].query).toMatchObject({ workspaceId: `eq.${T}`, person_id: `eq.${M}` });
  });

  it('a rule set to denied without a reason is refused before the database', async () => {
    const res = await patch(`/v1/access-rules/${R}`, { rule: 'denied' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('deny_reason_required');
    expect(h.rpc.filter((c) => c.fn === 'company_access_rule_set')).toHaveLength(0);
  });

  it('a denied rule with a reason is written through the one writer the create uses', async () => {
    const row = { id: R, person_id: M, capability_key: 'manage_inspections', scope_type: 'company', scope_id: null, expires_at: '2027-01-31', rule: 'allowed' };
    h.setRows({ v_company_access_rules: [{ ...row, rule: 'denied', explicit_deny_reason: 'Separation of duties' }] });
    const res = await patch(`/v1/access-rules/${R}`, { rule: 'denied', explicitDenyReason: 'Separation of duties' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: R, rule: 'denied' });
    // One writer owns the table: the PATCH goes through company_access_rule_set, addressed by the row's own identity,
    // and carries the rule's expiry forward so a state change never silently drops it.
    expect(h.rpc.find((c) => c.fn === 'company_access_rule_set')?.args).toEqual({
      p_tenant_id: T,
      p_person_id: M,
      p_capability_key: 'manage_inspections',
      p_scope_type: 'company',
      p_scope_id: null,
      p_rule: 'denied',
      p_reason: 'Separation of duties',
      p_expires_at: '2027-01-31',
    });
    expect(h.rpc.filter((c) => c.fn === 'set_company_access_rule')).toHaveLength(0);
  });

  it('setting a rule back to inherited deletes it through the same function', async () => {
    h.setRows({ v_company_access_rules: [{ id: R, person_id: P, capability_key: 'manage_inspections', scope_type: 'company', scope_id: null, rule: 'allowed' }] });
    const res = await patch(`/v1/access-rules/${R}`, { rule: 'inherited' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: R, personId: P, capabilityKey: 'manage_inspections', rule: 'inherited' });
    expect(h.rpc.find((c) => c.fn === 'company_access_rule_set')?.args).toMatchObject({ p_person_id: P, p_capability_key: 'manage_inspections', p_rule: 'inherited', p_reason: null });
    expect(h.rpc.filter((c) => c.fn === 'set_company_access_rule')).toHaveLength(0);
  });

  it('a scope the database cannot grant is 409 scope_not_grantable', async () => {
    h.setRows({ v_company_access_rules: [{ id: R, person_id: P, capability_key: 'verify_critical_closure', scope_type: 'task', scope_id: null, rule: 'inherited' }] });
    h.setRpc((fn) => { if (fn === 'company_access_rule_set') throw new PostgrestError(400, 'P0001', 'scope_not_grantable'); return null; });
    const res = await patch(`/v1/access-rules/${R}`, { rule: 'allowed' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('scope_not_grantable');
  });

  it('access rule writes need manage_company_access', async () => {
    h.setAuthorize(false);
    const res = await patch(`/v1/access-rules/${R}`, { rule: 'allowed' });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('capability_denied');
  });

  it('creates a rule through the database function and answers it with the catalogue names', async () => {
    h.setRpc((fn) => (fn === 'company_access_rule_set' ? { id: R } : null));
    h.setRows({ v_people: [personRow], v_company_access_rules: [{ id: R, person_id: M, capability_key: 'manage_inspections', capability_label: 'Manage inspections', capability_label_ar: 'إدارة التفتيشات', scope_type: 'company', rule: 'allowed' }] });
    const res = await post('/v1/access-rules', { personId: P, capabilityKey: 'manage_inspections', rule: 'allowed' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ id: R, capabilityKey: 'manage_inspections', capabilityLabelAr: 'إدارة التفتيشات', rule: 'allowed' });
    expect(h.rpc.find((c) => c.fn === 'company_access_rule_set')?.args).toEqual({
      p_tenant_id: T,
      p_person_id: M,
      p_capability_key: 'manage_inspections',
      p_scope_type: 'company',
      p_scope_id: null,
      p_rule: 'allowed',
      p_reason: null,
      p_expires_at: null,
    });
  });

  it('a new deny without a reason is refused before the database', async () => {
    const res = await post('/v1/access-rules', { personId: P, capabilityKey: 'manage_inspections', rule: 'denied' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('deny_reason_required');
    expect(h.rpc.filter((c) => c.fn === 'company_access_rule_set')).toHaveLength(0);
  });

  it('a person with no membership in the company is refused with its own code, not not_found', async () => {
    h.setRows({ v_people: [{ id: P, membership_id: null }] });
    const res = await post('/v1/access-rules', { personId: P, capabilityKey: 'manage_inspections', rule: 'allowed' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('person_without_membership');
    expect(res.body.error.messageAr).toBeTruthy();
    expect(h.rpc.filter((c) => c.fn === 'company_access_rule_set')).toHaveLength(0);
  });

  it('creating a rule needs manage_company_access', async () => {
    h.setAuthorize(false);
    const res = await post('/v1/access-rules', { personId: P, capabilityKey: 'manage_inspections', rule: 'allowed' });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('capability_denied');
  });

  it('lists and creates company invitations', async () => {
    h.setRows({ v_company_invitations: [{ id: P, recipient_name: 'Nour', email: 'nour@northstar.demo', role_label: 'Inspector', site_scope: 'NSM-PN', issued_date: '2026-12-15', expires_date: '2026-12-29', status: 'pending' }] });
    const list = await get('/v1/company-invitations?status=pending');
    expect(list.status).toBe(200);
    expect(list.body.items[0]).toMatchObject({ recipientName: 'Nour', roleLabel: 'Inspector', expiresDate: '2026-12-29' });

    h.setRpc((fn) => (fn === 'company_invitation_create' ? P : null));
    const created = await post('/v1/company-invitations', { recipientName: 'Nour', email: 'Nour@Northstar.demo', roleLabel: 'Inspector', siteScope: 'NSM-PN' });
    expect(created.status).toBe(201);
    expect(h.rpc.find((c) => c.fn === 'company_invitation_create')?.args).toEqual({ p_tenant_id: T, p_recipient_name: 'Nour', p_email: 'nour@northstar.demo', p_role_label: 'Inspector', p_site_scope: 'NSM-PN' });
  });

  it('a second pending invitation for the same email is 409 invitation_pending', async () => {
    h.setRpc((fn) => { if (fn === 'company_invitation_create') throw new PostgrestError(409, '23505', 'invitation_pending'); return null; });
    const res = await post('/v1/company-invitations', { recipientName: 'Nour', email: 'nour@northstar.demo', roleLabel: 'Inspector' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('invitation_pending');
  });

  it('only an expired invitation can be resent', async () => {
    h.setRpc((fn) => { if (fn === 'company_invitation_resend') throw new PostgrestError(400, 'P0001', 'not_resendable'); return null; });
    const res = await post(`/v1/company-invitations/${P}/resend`);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('not_resendable');
  });

  it('a resend returns the refreshed invitation', async () => {
    h.setRpc((fn) => (fn === 'company_invitation_resend' ? P : null));
    h.setRows({ v_company_invitations: [{ id: P, status: 'pending', issued_date: '2026-12-15', expires_date: '2026-12-29' }] });
    const res = await post(`/v1/company-invitations/${P}/resend`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: P, status: 'pending', expiresDate: '2026-12-29' });
  });

  it('serves the capability catalogue with both names and the keys as identifiers', async () => {
    h.setRpc((fn) => (fn === 'list_permission_catalog'
      ? [
          { permission_key: 'hse.forms.approve', module_key: 'hse', feature_key: null, label: 'Approve forms', label_ar: 'اعتماد النماذج', module_label: 'Health, Safety and Environment', module_label_ar: 'الصحة والسلامة والبيئة' },
          { permission_key: 'export', module_key: 'hse', feature_key: null, label: 'Export People records', label_ar: 'تصدير سجلات الأفراد', module_label: 'Health, Safety and Environment', module_label_ar: 'الصحة والسلامة والبيئة' },
        ]
      : null));
    const res = await get('/v1/access-rules/catalogue');
    expect(res.status).toBe(200);
    // The Arabic label arrives unchanged, with the key beside it as the identifier and no English in the Arabic field.
    expect(res.body.items).toEqual([
      { permissionKey: 'hse.forms.approve', moduleKey: 'hse', featureKey: null, labelEn: 'Approve forms', labelAr: 'اعتماد النماذج', moduleLabelEn: 'Health, Safety and Environment', moduleLabelAr: 'الصحة والسلامة والبيئة' },
      { permissionKey: 'export', moduleKey: 'hse', featureKey: null, labelEn: 'Export People records', labelAr: 'تصدير سجلات الأفراد', moduleLabelEn: 'Health, Safety and Environment', moduleLabelAr: 'الصحة والسلامة والبيئة' },
    ]);
    expect(h.rpc.find((c) => c.fn === 'list_permission_catalog')?.args).toEqual({});
  });

  it('the module name arrives in both languages, so the client needs no module map', async () => {
    h.setRpc((fn) => (fn === 'list_permission_catalog'
      ? [
          { permission_key: 'incident_mgmt.report.read', module_key: 'incident_mgmt', feature_key: null, label: 'Read incident reports', label_ar: 'قراءة تقارير الحوادث', module_label: 'Incident management', module_label_ar: 'إدارة الحوادث' },
          { permission_key: 'analytics_export.read', module_key: 'analytics_export', feature_key: null, label: 'Read analytics exports', label_ar: 'قراءة صادرات التحليلات', module_label: 'Analytics export', module_label_ar: 'تصدير التحليلات' },
        ]
      : null));
    const res = await get('/v1/access-rules/catalogue');
    expect(res.status).toBe(200);
    // The real Arabic module names from the catalogue come back unchanged, beside the module key.
    expect(res.body.items.map((i: { moduleKey: string; moduleLabelAr: string; moduleLabelEn: string }) => [i.moduleKey, i.moduleLabelEn, i.moduleLabelAr])).toEqual([
      ['incident_mgmt', 'Incident management', 'إدارة الحوادث'],
      ['analytics_export', 'Analytics export', 'تصدير التحليلات'],
    ]);
  });

  it('the catalogue is read-only and the database decides who may see it', async () => {
    // The RPC refuses anyone who is neither a platform operator nor a company superadmin; that refusal is a 403.
    h.setRpc((fn) => { if (fn === 'list_permission_catalog') throw new PostgrestError(403, '42501', 'permission_catalog_not_allowed'); return null; });
    const refused = await get('/v1/access-rules/catalogue');
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe('capability_denied');
    // Nothing writes: no other RPC is called, and the route has no write verb.
    expect(h.rpc.filter((c) => c.fn === 'list_permission_catalog')).toHaveLength(1);
    const write = await request(h.app.getHttpServer()).post('/v1/access-rules/catalogue').set('Authorization', 'Bearer tok').set('X-Tenant-Id', T);
    expect(write.status).toBe(404);
  });

  it('the module view carries the catalogue Arabic name beside the module key', async () => {
    h.setRows({ v_company_entitlements: [{ id: R, module_key: 'hse', name: 'HSE core', name_ar: 'السلامة والصحة المهنية', state: 'enabled', duration_days: 365 }] });
    const res = await get('/v1/company/entitlements');
    expect(res.status).toBe(200);
    expect(res.body.items[0]).toMatchObject({ moduleKey: 'hse', name: 'HSE core', nameAr: 'السلامة والصحة المهنية', state: 'enabled' });
  });

  it('the company module view is read-only and needs view_company_entitlements', async () => {
    h.setRows({ v_company_entitlements: [{ id: R, module_key: 'hse_core', state: 'enabled', duration_days: 365 }] });
    const ent = await get('/v1/company/entitlements');
    expect(ent.status).toBe(200);
    expect(ent.body.items[0]).toMatchObject({ moduleKey: 'hse_core', state: 'enabled', durationDays: 365 });
    h.rpc.length = 0;
    await get('/v1/company/exceptions');
    // One composed question carries both the rule-row and the role-model decision (see capability.guard.ts).
    expect(h.rpc[0]).toMatchObject({ fn: 'route_authorize', args: { p_capability: 'core.entitlements.read', p_action: 'read' } });
    expect(h.rpc.filter((c) => c.fn === 'authorize')).toEqual([]);
    expect(h.sel[h.sel.length - 1].resource).toBe('v_superadmin_exceptions');
  });
});
