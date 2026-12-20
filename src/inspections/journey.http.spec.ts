import request from 'supertest';
import { buildApp, Harness, MEMBERSHIP_ID } from '../../test/harness';
import { PostgrestError } from '../supabase/postgrest.service';

const T = '33333333-3333-4333-8333-333333333333';
const F = '2f42ca82-3c8d-45ac-8565-1eeb13e44ae3';
const A = '2f52f0c1-90c1-4546-ad66-f51dc3a03635';
const I = '3f52f0c1-90c1-4546-ad66-f51dc3a03636';
const S = '4f52f0c1-90c1-4546-ad66-f51dc3a03637';
const R = '5f52f0c1-90c1-4546-ad66-f51dc3a03638';

describe('the HSE journey routes (CONTRACT §5)', () => {
  let h: Harness;
  beforeAll(async () => { h = await buildApp(); });
  afterAll(async () => { await h.close(); });
  beforeEach(() => { h.rpc.length = 0; h.sel.length = 0; h.setRows([]); h.setRpc(() => null); h.setAuthorize(true); });

  const auth = (r: request.Test) => r.set('Authorization', 'Bearer tok').set('X-Tenant-Id', T);

  describe('the public library and the form actions', () => {
    it('lists the library templates, optionally by category', async () => {
      h.setRows({ v_library_templates: [{ id: I, code: 'LIB-EQP-01', category: 'equipment', title_en: 'Forklift', title_ar: 'رافعة شوكية', section_count: 4, question_count: 18 }] });
      const res = await auth(request(h.app.getHttpServer()).get('/v1/library/templates?category=equipment'));
      expect(res.status).toBe(200);
      expect(res.body.items[0]).toMatchObject({ code: 'LIB-EQP-01', titleAr: 'رافعة شوكية', sectionCount: 4, questionCount: 18 });
      expect(h.sel[0].query).toMatchObject({ category: 'eq.equipment', order: 'updated_at.desc,code.asc' });
    });

    it('a template that is not there is 404 template_not_found', async () => {
      const res = await auth(request(h.app.getHttpServer()).get(`/v1/library/templates/${I}`));
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('template_not_found');
    });

    it('copies a template into the company forms as a new draft', async () => {
      h.setRpc((fn) => (fn === 'hse_form_from_template' ? F : null));
      h.setRows({ v_forms: [{ id: F, code: 'FRM-001', revision: 1, status: 'draft' }] });
      const res = await auth(request(h.app.getHttpServer()).post('/v1/forms/from-template')).send({ templateId: I });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ id: F, status: 'draft', revision: 1 });
      expect(h.rpc.find((c) => c.fn === 'hse_form_from_template')?.args).toEqual({ p_tenant: T, p_template: I, p_title_en: null, p_title_ar: null });
    });

    it('publishing needs publish_forms, never manage_forms alone', async () => {
      h.setAuthorize(false);
      const res = await auth(request(h.app.getHttpServer()).post(`/v1/forms/${F}/publish`)).send({ revision: 2 });
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('capability_denied');
      expect(h.rpc.find((c) => c.fn === 'route_authorize')?.args).toMatchObject({ p_capability: 'hse.forms.approve' });
    });

    it('a publish answers the version and the timestamp', async () => {
      h.setRpc((fn) => (fn === 'hse_form_publish' ? { version: 2, published_at: '2026-12-15T10:00:00Z' } : null));
      const res = await auth(request(h.app.getHttpServer()).post(`/v1/forms/${F}/publish`)).send({ revision: 2 });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ version: 2, publishedAt: '2026-12-15T10:00:00Z' });
      expect(h.rpc.find((c) => c.fn === 'hse_form_publish')?.args).toEqual({ p_form: F, p_revision: 2 });
    });

    it('publishing an already published revision is 409 already_published', async () => {
      h.setRpc((fn) => { if (fn === 'hse_form_publish') throw new PostgrestError(400, 'P0001', 'already_published'); return null; });
      const res = await auth(request(h.app.getHttpServer()).post(`/v1/forms/${F}/publish`)).send({ revision: 2 });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('already_published');
    });
  });

  describe('findings', () => {
    it('widens the register filters the contract names', async () => {
      await auth(request(h.app.getHttpServer()).get(`/v1/findings?tenantId=${T}&severity=critical&siteId=${S}&q=guard`));
      expect(h.sel[0].query).toMatchObject({ workspaceId: `eq.${T}`, severity: 'eq.critical', site_id: `eq.${S}`, order: 'createdAt.desc' });
      expect(h.sel[0].query.or).toContain('title.ilike.*guard*');
    });

    it('answers the case file with its traceability and audit timeline', async () => {
      h.setRows({
        v_findings: [{ id: F, workspaceId: T, code: 'FND-201', severity: 'high', status: 'open', title_en: 'Guard missing', source_question_code: 'Q-1.1', linked_action_ids: [A] }],
        v_record_timeline: [{ id: R, record_type: 'finding', record_id: F, action_en: 'Finding raised', created_at: '2026-12-15T09:00:00Z' }],
      });
      const res = await auth(request(h.app.getHttpServer()).get(`/v1/findings/${F}`));
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ id: F, code: 'FND-201', severity: 'high', linkedActionIds: [A] });
      expect(res.body.timeline).toHaveLength(1);
      expect(h.sel.find((c) => c.resource === 'v_record_timeline')?.query).toMatchObject({ record_type: 'eq.finding', record_id: `eq.${F}` });
    });

    it('a finding that is not there is 404 not_found', async () => {
      const res = await auth(request(h.app.getHttpServer()).get(`/v1/findings/${F}`));
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('not_found');
    });

    it('the review step needs manage_inspections and moves only to under_review or closed', async () => {
      h.setAuthorize(false);
      const denied = await auth(request(h.app.getHttpServer()).patch(`/v1/findings/${F}`)).send({ status: 'under_review', note: 'reviewing the evidence', revision: 1 });
      expect(denied.status).toBe(403);
      h.setAuthorize(true);
      const bad = await auth(request(h.app.getHttpServer()).patch(`/v1/findings/${F}`)).send({ status: 'open', note: 'reopen' });
      expect(bad.status).toBe(400);
      h.setRows({ v_findings: [{ id: F, status: 'under_review' }] });
      const ok = await auth(request(h.app.getHttpServer()).patch(`/v1/findings/${F}`)).send({ status: 'under_review', note: 'reviewing the evidence', revision: 1 });
      expect(ok.status).toBe(200);
      expect(h.rpc.find((c) => c.fn === 'hse_finding_set_status')?.args).toEqual({ p_finding: F, p_status: 'under_review', p_note: 'reviewing the evidence', p_revision: 1 });
    });

    it('an invalid transition from the database is 409 invalid_transition', async () => {
      h.setRpc((fn) => { if (fn === 'hse_finding_set_status') throw new PostgrestError(400, 'P0001', 'invalid_transition'); return null; });
      const res = await auth(request(h.app.getHttpServer()).patch(`/v1/findings/${F}`)).send({ status: 'closed', note: 'closing', revision: 1 });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('invalid_transition');
    });
  });

  describe('corrective actions', () => {
    it('creates an action with an assignee and an independent reviewer', async () => {
      h.setRpc((fn) => (fn === 'hse_action_create' ? { id: A, code: 'ACT-101' } : null));
      const res = await auth(request(h.app.getHttpServer()).post('/v1/actions')).send({
        findingId: F, titleEn: 'Replace guard', scopeDescriptionEn: 'Fit the new guard and verify', priority: 'high',
        assigneeId: A, reviewerId: R, dueDate: '2026-12-31',
      });
      expect(res.status).toBe(201);
      expect(res.body).toEqual({ id: A, code: 'ACT-101' });
      expect(h.rpc.find((c) => c.fn === 'hse_action_create')?.args).toEqual({
        p_finding: F, p_title_en: 'Replace guard', p_title_ar: 'Replace guard', p_scope_en: 'Fit the new guard and verify',
        p_priority: 'high', p_assignee: A, p_reviewer: R, p_due_date: '2026-12-31',
      });
    });

    it('the same person as assignee and reviewer is refused before the database', async () => {
      const res = await auth(request(h.app.getHttpServer()).post('/v1/actions')).send({
        findingId: F, scopeDescriptionEn: 'Fit the new guard', priority: 'high', assigneeId: A, reviewerId: A, dueDate: '2026-12-31',
      });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('assignee_equals_reviewer');
      expect(h.rpc.filter((c) => c.fn === 'hse_action_create')).toHaveLength(0);
    });

    it('a lifecycle move goes through the transition function with the revision', async () => {
      h.setRows({ v_actions: [{ id: A, status: 'in_progress', revision: 2 }] });
      const res = await auth(request(h.app.getHttpServer()).post(`/v1/actions/${A}/transitions`)).send({ to: 'in_progress', revision: 1 });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ id: A, status: 'in_progress', revision: 2 });
      expect(h.rpc.find((c) => c.fn === 'hse_action_transition')?.args).toEqual({ p_action: A, p_to: 'in_progress', p_note: null, p_reason: null, p_attach_evidence: false, p_revision: 1 });
    });

    it('a stale revision is 409 stale_revision and a self closure is 403 self_closure_forbidden', async () => {
      h.setRpc((fn) => { if (fn === 'hse_action_transition') throw new PostgrestError(409, 'P0001', 'stale_revision'); return null; });
      const stale = await auth(request(h.app.getHttpServer()).post(`/v1/actions/${A}/transitions`)).send({ to: 'closure_requested', revision: 1, note: 'done' });
      expect(stale.status).toBe(409);
      expect(stale.body.error.code).toBe('stale_revision');
      h.setRpc((fn) => { if (fn === 'hse_action_transition') throw new PostgrestError(403, '42501', 'self_closure_forbidden'); return null; });
      const self = await auth(request(h.app.getHttpServer()).post(`/v1/actions/${A}/transitions`)).send({ to: 'closed', revision: 2 });
      expect(self.status).toBe(403);
      expect(self.body.error.code).toBe('self_closure_forbidden');
      expect(self.body.error.messageAr).toMatch(/[\u0600-\u06FF]/);
    });

    it('a return needs a reason of at least five characters', async () => {
      const res = await auth(request(h.app.getHttpServer()).post(`/v1/actions/${A}/transitions`)).send({ to: 'in_progress', reason: 'no', revision: 2 });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('reason_required');
      expect(h.rpc.filter((c) => c.fn === 'hse_action_transition')).toHaveLength(0);
    });
  });

  describe('inspections', () => {
    it('starts an inspection from a published form and answers the snapshot responses and the revision it moved to', async () => {
      h.setRpc((fn) => (fn === 'hse_inspection_start' ? { id: I, code: 'INS-2026-101', status: 'in_progress', responses: [{ questionId: 'q1' }] } : null));
      // Start moves draft to in_progress and bumps the revision; the route reads it back so the first save can send it.
      h.setRows({ v_memberships: [{ membershipId: MEMBERSHIP_ID, status: 'active' }], v_inspections: [{ id: I, revision: 2, status: 'in_progress' }] });
      const res = await auth(request(h.app.getHttpServer()).post('/v1/inspections')).send({ formId: F, siteId: S, facilityArea: 'Bay 4' });
      expect(res.status).toBe(201);
      expect(res.body).toEqual({ id: I, code: 'INS-2026-101', status: 'in_progress', responses: [{ questionId: 'q1' }], revision: 2 });
      expect(h.sel.find((c) => c.resource === 'v_inspections')?.query).toMatchObject({ id: `eq.${I}`, select: 'revision' });
      // No inspectorId in the body: the inspection belongs to the caller, so p_inspector is the caller's own membership
      // (a null there is a NOT NULL violation, which used to surface as a 502).
      expect(h.rpc.find((c) => c.fn === 'hse_inspection_start')?.args).toEqual({ p_tenant: T, p_form: F, p_site: S, p_facility_area: 'Bay 4', p_inspector: MEMBERSHIP_ID, p_title_en: null });
    });

    it('a named inspector is passed through as the membership the inspection belongs to', async () => {
      const INSPECTOR = '6f52f0c1-90c1-4546-ad66-f51dc3a03639';
      h.setRpc((fn) => (fn === 'hse_inspection_start' ? { id: I, code: 'INS-2026-102', status: 'in_progress', responses: [] } : null));
      h.setRows({ v_memberships: [{ membershipId: MEMBERSHIP_ID, status: 'active' }], v_inspections: [{ id: I, revision: 2 }] });
      const res = await auth(request(h.app.getHttpServer()).post('/v1/inspections')).send({ formId: F, siteId: S, inspectorId: INSPECTOR });
      expect(res.status).toBe(201);
      expect(h.rpc.find((c) => c.fn === 'hse_inspection_start')?.args).toMatchObject({ p_inspector: INSPECTOR });
    });

    it('a NOT NULL violation is a 400 naming the column, never a 502 database_error', async () => {
      // What the database answered before the inspector defaulted: the insert hit the NOT NULL column and the route
      // reported a database fault for a request the client can fix.
      h.setRows({ v_memberships: [{ membershipId: MEMBERSHIP_ID, status: 'active' }] });
      h.setRpc((fn) => {
        if (fn === 'hse_inspection_start') throw new PostgrestError(400, '23502', 'null value in column "inspector_membership_id" of relation "inspections" violates not-null constraint', undefined, 'Failing row contains (…).');
        return null;
      });
      const res = await auth(request(h.app.getHttpServer()).post('/v1/inspections')).send({ formId: F, siteId: S });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('validation_failed');
      expect(res.body.error.details.fields).toEqual([{ field: 'inspector_membership_id', constraints: ['not_null'] }]);
      expect(JSON.stringify(res.body)).not.toContain('Failing row');
    });

    it('an unpublished form is 400 form_not_published', async () => {
      h.setRows({ v_memberships: [{ membershipId: MEMBERSHIP_ID, status: 'active' }] });
      h.setRpc((fn) => { if (fn === 'hse_inspection_start') throw new PostgrestError(400, 'P0001', 'form_not_published'); return null; });
      const res = await auth(request(h.app.getHttpServer()).post('/v1/inspections')).send({ formId: F, siteId: S });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('form_not_published');
    });

    it('a site outside the delegation is 403 site_outside_delegation', async () => {
      h.setRows({ v_memberships: [{ membershipId: MEMBERSHIP_ID, status: 'active' }] });
      h.setRpc((fn) => { if (fn === 'hse_inspection_start') throw new PostgrestError(403, '42501', 'site_outside_delegation'); return null; });
      const res = await auth(request(h.app.getHttpServer()).post('/v1/inspections')).send({ formId: F, siteId: S });
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('site_outside_delegation');
    });

    it('a draft keeps the status and answers the answered/total counts and the revision it moved to', async () => {
      h.setRpc((fn) => (fn === 'hse_inspection_save_responses' ? { saved_at: '2026-12-15T10:00:00Z', answered_count: 1, total_count: 2 } : null));
      h.setRows({ v_inspections: [{ id: I, revision: 2 }] });
      const res = await auth(request(h.app.getHttpServer()).put(`/v1/inspections/${I}/responses`)).send({ revision: 1, responses: [{ questionId: 'q1', value: 'yes' }, { questionId: 'q2', value: '' }] });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ savedAt: '2026-12-15T10:00:00Z', answeredCount: 1, totalCount: 2, revision: 2 });
      expect(h.rpc.find((c) => c.fn === 'hse_inspection_save_responses')?.args).toMatchObject({ p_inspection: I, p_revision: 1 });
    });

    it('a submit answers the derived findings and their codes', async () => {
      h.setRpc((fn) => (fn === 'hse_inspection_submit' ? { finding_ids: [F], codes: ['FND-201'] } : null));
      const res = await auth(request(h.app.getHttpServer()).post(`/v1/inspections/${I}/submit`)).send({ revision: 2, responses: [{ questionId: 'q1', value: 'no', flagged: true }] });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: 'completed', derivedFindingIds: [F], codes: ['FND-201'] });
    });

    it('a second submit is 409 already_submitted and a finished inspection cannot be drafted', async () => {
      h.setRpc((fn) => { if (fn === 'hse_inspection_submit') throw new PostgrestError(400, 'P0001', 'already_submitted'); return null; });
      const res = await auth(request(h.app.getHttpServer()).post(`/v1/inspections/${I}/submit`)).send({ revision: 2, responses: [] });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('already_submitted');
      h.setRpc((fn) => { if (fn === 'hse_inspection_save_responses') throw new PostgrestError(400, 'P0001', 'inspection_not_in_progress'); return null; });
      const draft = await auth(request(h.app.getHttpServer()).put(`/v1/inspections/${I}/responses`)).send({ revision: 2, responses: [] });
      expect(draft.status).toBe(409);
      expect(draft.body.error.code).toBe('inspection_not_in_progress');
    });
  });
});
