import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { BadGatewayException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { CONTRACTED_SUMMARY_COLUMNS, inspectionSummaryDto, InspectionReadService } from './read.service';
import { ListInspectionsQuery, ReviewQueueQuery } from './read.dto';
import { PostgrestError, PostgrestService, LIST_READ_TIMEOUT_MS } from '../supabase/postgrest.service';

const T = '33333333-3333-4333-8333-333333333333', I = '44444444-4444-4444-8444-444444444444';
const svc = (select: jest.Mock, rpc: jest.Mock = jest.fn().mockResolvedValue(true)) => new InspectionReadService({ select, rpcSingle: rpc } as unknown as PostgrestService);
const q = (o: Record<string, unknown>) => plainToInstance(ListInspectionsQuery, { tenantId: T, ...o });
const errs = async (o: Record<string, unknown>) => (await validate(q(o), { whitelist: true, forbidNonWhitelisted: true })).length;

describe('inspection read routes (thin views)', () => {
  it('list: filters by workspaceId, never selects answers, orders newest first, default limit 50', async () => {
    const select = jest.fn().mockResolvedValue([]);
    await svc(select).list('tok', q({}));
    const [view, query, token] = select.mock.calls[0];
    expect(view).toBe('v_inspections'); expect(token).toBe('tok');
    expect(query).toMatchObject({ workspaceId: `eq.${T}`, order: 'updatedAt.desc,id.desc', limit: '50', offset: '0' });
    expect(query.select.split(',')).not.toContain('answers');
    expect(query.select).toContain('revision');
  });
  it('list: mine filters by the caller own membership id (read from v_memberships with the verified user id), refuses without a user, mine=false adds nothing', async () => {
    const select = jest.fn().mockImplementation(async (v: string) => (v === 'v_memberships' ? [{ membershipId: 'mem-1' }] : []));
    await svc(select).list('tok', q({ mine: true }), 'user-1');
    expect(select.mock.calls[0][0]).toBe('v_memberships'); expect(select.mock.calls[0][1]).toMatchObject({ id: 'eq.user-1', workspaceId: `eq.${T}`, limit: '1' });
    expect(select.mock.calls[1][1]).toMatchObject({ inspectorMembershipId: 'eq.mem-1' }); expect(select.mock.calls[1][1].inspectorId).toBeUndefined();
    await expect(svc(select).list('tok', q({ mine: true }))).rejects.toMatchObject({ status: 401 });
    select.mockClear();
    await svc(select).list('tok', q({ mine: false }), 'user-1');
    expect(select.mock.calls).toHaveLength(1); expect(select.mock.calls[0][1].inspectorMembershipId).toBeUndefined();
  });
  it('list: the search box is one ilike across title, code, inspector and site, and the list read uses the longer read ceiling', async () => {
    const select = jest.fn().mockResolvedValue([]);
    await svc(select).list('t', q({ q: 'pump, (A)*' }));
    const [view, query, , , timeoutMs] = select.mock.calls[0];
    expect(view).toBe('v_inspections');
    expect(query.or).toBe('(title.ilike.*pump A*,code.ilike.*pump A*,inspectorName.ilike.*pump A*,siteName.ilike.*pump A*)');
    expect(timeoutMs).toBe(LIST_READ_TIMEOUT_MS);
    select.mockClear();
    await svc(select).list('t', q({ q: '   ' }));
    expect(select.mock.calls[0][1].or).toBeUndefined();
  });
  it('list: status and site filters; a reviewer queue is status=submitted,in_review', async () => {
    const select = jest.fn().mockResolvedValue([]);
    await svc(select).list('t', plainToInstance(ListInspectionsQuery, { tenantId: T, siteId: I, status: 'submitted,in_review', limit: '10', offset: '20' }));
    expect(select.mock.calls[0][1]).toMatchObject({ siteId: `eq.${I}`, status: 'in.(submitted,in_review)', limit: '10', offset: '20' });
  });
  it('list query validation: tenantId required, status names, limit 1..200, no unknown fields', async () => {
    expect(await errs({})).toBe(0);
    expect(await errs({ tenantId: 'x' })).toBeGreaterThan(0);
    expect(await errs({ status: 'submitted,in_review' })).toBe(0);
    expect(await errs({ status: 'bogus' })).toBeGreaterThan(0);
    expect(await errs({ status: 'draft,draft' })).toBeGreaterThan(0);
    expect(await errs({ limit: '0' })).toBeGreaterThan(0);
    expect(await errs({ limit: '201' })).toBeGreaterThan(0);
    expect(await errs({ limit: '200' })).toBe(0);
    expect(await errs({ offset: '-1' })).toBeGreaterThan(0);
    expect(await errs({ evil: '1' })).toBeGreaterThan(0);
  });
  it('detail: full row with answers; missing or invisible is the same 404 inspection_not_found', async () => {
    const select = jest.fn().mockResolvedValueOnce([{ id: I, answers: [] }]).mockResolvedValueOnce([]);
    expect(await svc(select).get('t', I)).toEqual({ id: I, answers: [] });
    expect(select.mock.calls[0][1]).toMatchObject({ select: '*', id: `eq.${I}`, limit: '1' });
    await expect(svc(select).get('t', I)).rejects.toBeInstanceOf(NotFoundException);
  });
  it('reviews, history and findings use their views and the inspection id, sorted oldest first (history by createdAt)', async () => {
    const select = jest.fn().mockResolvedValue([]);
    const s = svc(select);
    await s.reviews('t', I); await s.history('t', I); await s.findings('t', I);
    expect(select.mock.calls.map((c) => c[0])).toEqual(['v_inspection_reviews', 'v_inspection_history', 'v_findings']);
    for (const c of select.mock.calls) expect(c[1]).toMatchObject({ inspectionId: `eq.${I}` });
    expect(select.mock.calls[0][1].order).toBe('at.asc,id.asc');
    expect(select.mock.calls[1][1].order).toBe('createdAt.asc,id.asc');
    expect(select.mock.calls[2][1].order).toBe('createdAt.asc,id.asc');
  });
  it('database errors: RLS or auth is 403 forbidden, anything else is a generic 502 with no DB text', async () => {
    const fail = (e: unknown) => svc(jest.fn().mockRejectedValue(e)).reviews('t', I).catch((x) => x);
    expect(await fail(new PostgrestError(403, '42501', 'x'))).toBeInstanceOf(ForbiddenException);
    const bad = await fail(new PostgrestError(500, 'XX000', 'secret detail'));
    expect(bad).toBeInstanceOf(BadGatewayException);
    expect(JSON.stringify(bad.getResponse())).not.toContain('secret');
  });
  it('review queue (DB 070): view, workspace filter, oldest first, assignedToMe filter, validation', async () => {
    const select = jest.fn().mockResolvedValue([]);
    await svc(select).reviewQueue('t', plainToInstance(ReviewQueueQuery, { tenantId: T, siteId: I, assignedToMe: 'true', limit: '5' }));
    const [view, query] = select.mock.calls[0];
    expect(view).toBe('v_review_queue');
    expect(query).toMatchObject({ workspaceId: `eq.${T}`, siteId: `eq.${I}`, assignedToMe: 'eq.true', order: 'submittedAt.asc,id.asc', limit: '5', offset: '0' });
    expect(query.select.split(',')).toEqual(['id', 'workspaceId', 'siteId', 'templateId', 'templateTitle', 'title', 'status', 'currentStage', 'inspectorMembershipId', 'revision', 'submittedAt', 'waitingHours', 'assignedToMe']);
    await svc(select).reviewQueue('t', plainToInstance(ReviewQueueQuery, { tenantId: T }));
    expect(select.mock.calls[1][1].assignedToMe).toBeUndefined();
    const e = async (o: Record<string, unknown>) => (await validate(plainToInstance(ReviewQueueQuery, o), { whitelist: true, forbidNonWhitelisted: true })).length;
    expect(await e({ tenantId: T })).toBe(0);
    expect(await e({ tenantId: T, assignedToMe: 'false' })).toBe(0);
    expect(await e({ tenantId: T, assignedToMe: 'maybe' })).toBeGreaterThan(0);
    expect(await e({})).toBeGreaterThan(0);
    expect(await e({ tenantId: T, evil: 1 })).toBeGreaterThan(0);
  });
  it('reviews and findings select * so flaggedQuestionIds and photoRefs pass through once 070 exists', async () => {
    const select = jest.fn().mockResolvedValue([{ id: 'x', flaggedQuestionIds: ['q1'], photoRefs: ['a'] }]);
    expect(await svc(select).reviews('t', I)).toEqual([{ id: 'x', flaggedQuestionIds: ['q1'], photoRefs: ['a'] }]);
    await svc(select).findings('t', I);
    expect(select.mock.calls.every((c) => c[1].select === '*')).toBe(true);
  });

  describe('can_list_inspections check before the list and the queue (mocked only)', () => {
    const rows = [{ id: 'x' }];
    it('list: asks api.can_list_inspections with exactly (p_tenant_id, p_site_id) and the caller token, then runs the same list query', async () => {
      const select = jest.fn().mockResolvedValue(rows); const rpc = jest.fn().mockResolvedValue(true);
      const listed = await svc(select, rpc).list('tok', q({ siteId: I }));
      expect(listed).toHaveLength(rows.length);
      expect(listed[0]).toMatchObject({ id: 'x' });
      expect(rpc).toHaveBeenCalledTimes(1);
      expect(rpc).toHaveBeenCalledWith('can_list_inspections', { p_tenant_id: T, p_site_id: I }, 'tok');
      expect(select).toHaveBeenCalledTimes(1); expect(select.mock.calls[0][0]).toBe('v_inspections');
    });
    it('list without a site sends p_site_id null', async () => {
      const rpc = jest.fn().mockResolvedValue(true);
      await svc(jest.fn().mockResolvedValue([]), rpc).list('tok', q({}));
      expect(rpc).toHaveBeenCalledWith('can_list_inspections', { p_tenant_id: T, p_site_id: null }, 'tok');
    });
    it('list: false is an empty list (not an error) and the list query is never sent', async () => {
      const select = jest.fn(); const rpc = jest.fn().mockResolvedValue(false);
      expect(await svc(select, rpc).list('tok', q({ mine: true }), 'u1')).toEqual([]);
      expect(select).not.toHaveBeenCalled();
    });
    it('queue: same check with (tenant, site), false is [] with no queue query, true runs v_review_queue unchanged', async () => {
      const select = jest.fn().mockResolvedValue(rows); const rpc = jest.fn().mockResolvedValue(true);
      expect(await svc(select, rpc).reviewQueue('tok', { tenantId: T, siteId: I } as never)).toEqual(rows);
      expect(rpc).toHaveBeenCalledWith('can_list_inspections', { p_tenant_id: T, p_site_id: I }, 'tok');
      expect(select.mock.calls[0][0]).toBe('v_review_queue');
      const s2 = jest.fn(); expect(await svc(s2, jest.fn().mockResolvedValue(false)).reviewQueue('tok', { tenantId: T } as never)).toEqual([]);
      expect(s2).not.toHaveBeenCalled();
    });
    it('a non-boolean answer (null, "true", object) is 502 database_error, never an empty list and never the list query', async () => {
      for (const bad of [null, 'true', 1, {}]) {
        const select = jest.fn();
        await expect(svc(select, jest.fn().mockResolvedValue(bad)).list('tok', q({}))).rejects.toMatchObject({ status: 502 });
        await expect(svc(select, jest.fn().mockResolvedValue(bad)).reviewQueue('tok', { tenantId: T } as never)).rejects.toMatchObject({ status: 502 });
        expect(select).not.toHaveBeenCalled();
      }
    });
    it('the check timing out is 504 database_timeout, a permission refusal is 403, an unknown error is 502; no list query in any case', async () => {
      const select = jest.fn();
      await expect(svc(select, jest.fn().mockRejectedValue(new PostgrestError(504, 'timeout', 't'))).list('tok', q({}))).rejects.toMatchObject({ status: 504 });
      await expect(svc(select, jest.fn().mockRejectedValue(new PostgrestError(403, '42501', 'x'))).list('tok', q({}))).rejects.toMatchObject({ status: 403 });
      await expect(svc(select, jest.fn().mockRejectedValue(new PostgrestError(500, 'XX000', 'x'))).reviewQueue('tok', { tenantId: T } as never)).rejects.toMatchObject({ status: 502 });
      expect(select).not.toHaveBeenCalled();
    });
    it('mine=true without a user id is still 401 before any DB call', async () => {
      const rpc = jest.fn();
      await expect(svc(jest.fn(), rpc).list('tok', q({ mine: true }))).rejects.toMatchObject({ status: 401 });
      expect(rpc).not.toHaveBeenCalled();
    });
    it('asks the view for every contracted summary column, so no contracted key can come back null because it was never selected', async () => {
      const select = jest.fn().mockResolvedValue([]);
      await svc(select, jest.fn().mockResolvedValue(true)).list('tok', q({}));
      const asked = String(select.mock.calls[0][1].select).split(',');
      for (const column of CONTRACTED_SUMMARY_COLUMNS) expect(asked).toContain(column);
      // And the DTO really answers each of them from the row, not from a neighbouring column.
      const row: Record<string, unknown> = {
        id: 'a', workspaceId: T, siteId: I, status: 'draft', title: 'Weekly walk',
        inspectorId: 'insp-1', inspectorMembershipId: 'mem-1', updatedAt: '2026-12-01T00:00:00Z',
      };
      for (const column of CONTRACTED_SUMMARY_COLUMNS) row[column] = `v-${column}`;
      row.formRevision = 3;
      row.inCurrentCohort = true;
      const out = inspectionSummaryDto(row);
      expect(out.siteName).toBe('v-siteName');
      for (const [key, value] of Object.entries(out)) {
        if (value === null) throw new Error(`${key} came back null although the row carried it`);
      }
    });

    it('the list answers CONTRACT 5.2 inspection summaries, one per view row', async () => {
      // The route no longer hands the portal-era view row straight back: every row carries the contracted names, and a
      // column the database has no value for is null rather than absent.
      const row = { id: 'a', workspaceId: T, siteId: I, status: 'draft', title: 'Weekly walk', code: 'INS-2026-101', formCode: 'FRM-001', formRevision: 3, inCurrentCohort: true, scheduledDate: '2026-12-01', inspectorName: 'Samir', titleAr: 'جولة أسبوعية' };
      const listed = await svc(jest.fn().mockResolvedValue([row]), jest.fn().mockResolvedValue(true)).list('tok', q({}));
      // Additive: the view row is still there under its own keys, and the contracted names are added beside it.
      expect(listed[0]).toMatchObject(row);
      expect(listed[0]).toMatchObject({
        id: 'a', companyId: T, code: 'INS-2026-101', titleEn: 'Weekly walk', titleAr: 'جولة أسبوعية', formCode: 'FRM-001', formRevision: 3,
        siteId: I, siteName: null, inspectorId: null, inspectorName: 'Samir', status: 'draft', scheduledDate: '2026-12-01',
        completedDate: null, inCurrentCohort: true, facilityArea: null,
      });
    });
  });
});
