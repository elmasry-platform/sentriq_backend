import request from 'supertest';
import { buildApp, Harness } from '../../test/harness';
import { PostgrestError } from '../supabase/postgrest.service';

const T = '33333333-3333-4333-8333-333333333333';
const S = '2f42ca82-3c8d-45ac-8565-1eeb13e44ae3';
const U = '2f52f0c1-90c1-4546-ad66-f51dc3a03635';
const P = '3f52f0c1-90c1-4546-ad66-f51dc3a03636';

describe('the company workspace structure (CONTRACT §4.1, §4.2)', () => {
  let h: Harness;
  beforeAll(async () => { h = await buildApp(); });
  afterAll(async () => { await h.close(); });
  beforeEach(() => { h.rpc.length = 0; h.sel.length = 0; h.setRows([]); h.setRpc(() => null); h.setAuthorize(true); });

  const get = (path: string) => request(h.app.getHttpServer()).get(path).set('Authorization', 'Bearer tok').set('X-Tenant-Id', T);
  const post = (path: string, body: unknown) => request(h.app.getHttpServer()).post(path).set('Authorization', 'Bearer tok').set('X-Tenant-Id', T).send(body as object);
  const patch = (path: string, body: unknown) => request(h.app.getHttpServer()).patch(path).set('Authorization', 'Bearer tok').set('X-Tenant-Id', T).send(body as object);

  describe('organizational units', () => {
    it('lists units with their site links and the tenant filter', async () => {
      h.setRows({ v_org_units: [{ id: U, code: 'OU-01', name: 'Processing', name_ar: 'المعالجة', site_ids: [S] }] });
      const res = await get('/v1/org-units');
      expect(res.status).toBe(200);
      expect(res.body.items).toEqual([{ id: U, companyId: null, code: 'OU-01', name: 'Processing', nameAr: 'المعالجة', description: null, descriptionAr: null, siteIds: [S] }]);
      expect(h.sel[0].query).toMatchObject({ workspaceId: `eq.${T}`, order: 'name.asc,id.asc' });
    });

    it('creates a unit with its linked sites and upper-cases the code', async () => {
      h.setRpc((fn) => (fn === 'org_unit_create' ? U : null));
      h.setRows({ v_org_units: [{ id: U, code: 'OU-01', name: 'Processing', site_ids: [S] }] });
      const res = await post('/v1/org-units', { code: 'ou-01', name: 'Processing', linkedSiteIds: [S] });
      expect(res.status).toBe(201);
      expect(h.rpc.find((c) => c.fn === 'org_unit_create')?.args).toMatchObject({ p_tenant_id: T, p_code: 'OU-01', p_site_ids: [S] });
    });

    it('a jsonb row from org_unit_create is 201 with that id, not a 502 after the write', async () => {
      h.setRpc((fn) => (fn === 'org_unit_create' ? { id: U, code: 'OU-02', name: 'Packing' } : null));
      h.setRows({ v_org_units: [{ id: U, code: 'OU-02', name: 'Packing', site_ids: [] }] });
      const res = await post('/v1/org-units', { code: 'ou-02', name: 'Packing' });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ id: U, code: 'OU-02' });
    });

    it('an org_unit_create answer with no id at all is 502 database_error', async () => {
      h.setRpc((fn) => (fn === 'org_unit_create' ? { code: 'OU-03' } : null));
      const res = await post('/v1/org-units', { code: 'ou-03', name: 'Packing' });
      expect(res.status).toBe(502);
      expect(res.body.error.code).toBe('database_error');
    });

    it('a jsonb answer from org_unit_set_sites still answers the id list', async () => {
      h.setRpc((fn) => (fn === 'org_unit_set_sites' ? { siteIds: [S, U] } : null));
      const res = await request(h.app.getHttpServer()).put(`/v1/org-units/${U}/sites`).set('Authorization', 'Bearer tok').set('X-Tenant-Id', T).send({ siteIds: [S, U] });
      expect([200, 201]).toContain(res.status);
      expect(res.body).toEqual({ siteIds: [S, U] });
    });

    it('replaces the link set in one call', async () => {
      h.setRpc((fn) => (fn === 'org_unit_set_sites' ? [S, U] : null));
      const res = await request(h.app.getHttpServer()).put(`/v1/org-units/${U}/sites`).set('Authorization', 'Bearer tok').set('X-Tenant-Id', T).send({ siteIds: [S, U] });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ siteIds: [S, U] });
      expect(h.rpc.find((c) => c.fn === 'org_unit_set_sites')?.args).toEqual({ p_tenant_id: T, p_org_unit_id: U, p_site_ids: [S, U] });
    });

    it('a site outside the tenant is the database site_not_in_tenant, answered as 400', async () => {
      h.setRpc((fn) => { if (fn === 'org_unit_set_sites') throw new PostgrestError(400, 'P0001', 'site_not_in_tenant'); return null; });
      const res = await request(h.app.getHttpServer()).put(`/v1/org-units/${U}/sites`).set('Authorization', 'Bearer tok').set('X-Tenant-Id', T).send({ siteIds: [S] });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('site_not_in_tenant');
    });
  });

  describe('people', () => {
    it('lists the directory with the role, site and status filters', async () => {
      await get(`/v1/people?status=active&siteId=${S}&role=inspector`);
      expect(h.sel[0].query).toMatchObject({ workspaceId: `eq.${T}`, status: 'eq.active', primary_site_id: `eq.${S}`, membership_role: 'eq.inspector' });
    });

    it('creates a person and lower-cases the email', async () => {
      h.setRpc((fn) => (fn === 'person_create' ? P : null));
      h.setRows({ v_people: [{ id: P, name: 'Nour', email: 'nour@northstar.demo', membership_role: 'inspector', status: 'active', engagement_count: 1 }] });
      const res = await post('/v1/people', { name: 'Nour', email: 'Nour@Northstar.demo', membershipRole: 'inspector', primarySiteId: S });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ id: P, email: 'nour@northstar.demo', engagementCount: 1 });
      expect(h.rpc.find((c) => c.fn === 'person_create')?.args).toMatchObject({ p_tenant_id: T, p_email: 'nour@northstar.demo', p_membership_role: 'inspector', p_primary_site_id: S });
    });

    it('a jsonb row from person_create is 201 with that id, not a 502 after the write', async () => {
      h.setRpc((fn) => (fn === 'person_create' ? { id: P, name: 'Nour' } : null));
      h.setRows({ v_people: [{ id: P, name: 'Nour', email: 'nour@northstar.demo' }] });
      const res = await post('/v1/people', { name: 'Nour', email: 'nour@northstar.demo', membershipRole: 'inspector', primarySiteId: S });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ id: P });
    });

    it('a duplicate email from the database is 409 email_exists', async () => {
      h.setRpc((fn) => { if (fn === 'person_create') throw new PostgrestError(409, '23505', 'email_exists'); return null; });
      const res = await post('/v1/people', { name: 'Nour', email: 'nour@northstar.demo', membershipRole: 'inspector' });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('email_exists');
    });

    it('activating or suspending a person needs manage_user_lifecycle', async () => {
      h.setAuthorize(false);
      const denied = await patch(`/v1/people/${P}/status`, { status: 'suspended' });
      expect(denied.status).toBe(403);
      expect(denied.body.error.code).toBe('capability_denied');
      h.setAuthorize(true);
      h.setRows({ v_people: [{ id: P, name: 'Nour', status: 'suspended' }] });
      const ok = await patch(`/v1/people/${P}/status`, { status: 'suspended' });
      expect(ok.status).toBe(200);
      expect(h.rpc.find((c) => c.fn === 'person_set_status')?.args).toEqual({ p_tenant_id: T, p_person_id: P, p_status: 'suspended' });
    });

    it('a status outside active/suspended is refused', async () => {
      const res = await patch(`/v1/people/${P}/status`, { status: 'deleted' });
      expect(res.status).toBe(400);
    });
  });

  describe('engagements', () => {
    it('lists engagements with the remediation quick-filters the screen names', async () => {
      await get('/v1/engagements?remediation=missing_contractor');
      expect(h.sel[0].query).toMatchObject({ workspaceId: `eq.${T}`, needs_contractor_remediation: 'eq.true' });
      await get('/v1/engagements?remediation=missing_supervisor');
      expect(h.sel[1].query).toMatchObject({ requires_internal_supervisor: 'eq.true', internal_supervisor_id: 'is.null' });
    });

    it('creates an engagement and forces the contractor company only for a contractor worker', async () => {
      h.setRpc((fn) => (fn === 'engagement_create' ? U : null));
      h.setRows({ v_engagements: [{ id: U, person_id: P, engagement_type: 'contractor_worker', site_id: S, org_unit_id: U }] });
      await post('/v1/engagements', { personId: P, type: 'contractor_worker', siteId: S, orgUnitId: U, contractorCompany: 'ACME Contracting', startDate: '2026-12-01' });
      expect(h.rpc.find((c) => c.fn === 'engagement_create')?.args).toMatchObject({ p_contractor_company: 'ACME Contracting', p_engagement_type: 'contractor_worker' });
      h.rpc.length = 0;
      await post('/v1/engagements', { personId: P, type: 'direct_employee', siteId: S, orgUnitId: U, contractorCompany: 'ACME Contracting', startDate: '2026-12-01' });
      expect(h.rpc.find((c) => c.fn === 'engagement_create')?.args).toMatchObject({ p_contractor_company: null });
    });

    it('a jsonb row from engagement_create is created, not a 502 after the write', async () => {
      h.setRpc((fn) => (fn === 'engagement_create' ? { id: U, personId: P } : null));
      h.setRows({ v_engagements: [{ id: U, person_id: P, engagement_type: 'direct_employee', site_id: S, org_unit_id: U }] });
      const res = await post('/v1/engagements', { personId: P, type: 'direct_employee', siteId: S, orgUnitId: U, startDate: '2026-12-01' });
      expect([200, 201]).toContain(res.status);
      expect(res.body).toMatchObject({ id: U });
    });

    it('a jsonb row from engagement_note_add answers its id instead of a 502', async () => {
      h.setRpc((fn) => (fn === 'engagement_note_add' ? { id: U, text: 'Spoke to the supervisor' } : null));
      const res = await post(`/v1/engagements/${U}/notes`, { text: 'Spoke to the supervisor' });
      expect([200, 201]).toContain(res.status);
      expect(res.body).toEqual({ id: U });
    });

    it('a contractor engagement without a company is the database contractor_company_required, answered as 400', async () => {
      h.setRpc((fn) => { if (fn === 'engagement_create') throw new PostgrestError(400, 'P0001', 'contractor_company_required'); return null; });
      const res = await post('/v1/engagements', { personId: P, type: 'contractor_worker', siteId: S, orgUnitId: U, startDate: '2026-12-01' });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('contractor_company_required');
    });

    it('a second primary engagement is 400 multiple_primary_engagements', async () => {
      h.setRpc((fn) => { if (fn === 'engagement_create') throw new PostgrestError(400, 'P0001', 'multiple_primary_engagements'); return null; });
      const res = await post('/v1/engagements', { personId: P, type: 'direct_employee', siteId: S, orgUnitId: U, isPrimary: true, startDate: '2026-12-01' });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('multiple_primary_engagements');
    });

    it('a stale revision on update is 409 stale_revision', async () => {
      h.setRpc((fn) => { if (fn === 'engagement_update') throw new PostgrestError(409, 'P0001', 'stale_revision'); return null; });
      const res = await patch(`/v1/engagements/${U}`, { revision: 1, status: 'ended', endDate: '2026-12-31' });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('stale_revision');
    });

    it('an empty supervisor note is refused before the database', async () => {
      const res = await post(`/v1/engagements/${U}/notes`, { text: '   ' });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('empty_note');
      expect(h.rpc.filter((c) => c.fn === 'engagement_note_add')).toHaveLength(0);
    });

    it('a supervisor note is appended with the caller token and no manage_structure key', async () => {
      h.setRpc((fn) => (fn === 'engagement_note_add' ? U : null));
      h.setAuthorize(false);
      const res = await post(`/v1/engagements/${U}/notes`, { text: 'Checked harness tags on site.' });
      expect(res.status).toBe(201);
      expect(res.body).toEqual({ id: U });
      expect(h.rpc.find((c) => c.fn === 'engagement_note_add')?.args).toEqual({ p_tenant_id: T, p_engagement_id: U, p_text: 'Checked harness tags on site.' });
    });

    it('lists the notes of one engagement', async () => {
      h.setRows({ v_engagement_notes: [{ id: U, author_name: 'Omar', created_at: '2026-12-15T09:00:00Z', text: 'note' }] });
      const res = await get(`/v1/engagements/${U}/notes`);
      expect(res.status).toBe(200);
      expect(res.body.items).toEqual([{ id: U, authorName: 'Omar', createdAt: '2026-12-15T09:00:00Z', text: 'note' }]);
    });
  });
});
