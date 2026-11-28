import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { BadGatewayException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { InspectionReadService } from './read.service';
import { ListInspectionsQuery, ReviewQueueQuery } from './read.dto';
import { PostgrestError, PostgrestService } from '../supabase/postgrest.service';

const T = '33333333-3333-4333-8333-333333333333', I = '44444444-4444-4444-8444-444444444444';
const svc = (select: jest.Mock) => new InspectionReadService({ select } as unknown as PostgrestService);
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
  it('list: mine filters by the verified user id (inspectorId), refuses without one, mine=false adds nothing', async () => {
    const select = jest.fn().mockResolvedValue([]);
    await svc(select).list('tok', q({ mine: true }), 'user-1');
    expect(select.mock.calls[0][1]).toMatchObject({ inspectorId: 'eq.user-1' });
    expect(() => svc(select).list('tok', q({ mine: true }))).toThrow(expect.objectContaining({ status: 401 }));
    await svc(select).list('tok', q({ mine: false }), 'user-1');
    expect(select.mock.calls[1][1].inspectorId).toBeUndefined();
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
});
