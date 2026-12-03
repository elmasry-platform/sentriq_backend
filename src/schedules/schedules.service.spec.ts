import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { BadGatewayException, ConflictException, ForbiddenException, HttpException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { SchedulesService } from './schedules.service';
import { isRealDate, CancelDto, CreateScheduleDto, ListOccurrencesQuery, ListSchedulesQuery, ReassignDto, UpgradeDto } from './dto';
import { PostgrestError, PostgrestService } from '../supabase/postgrest.service';

const U = '11111111-1111-4111-8111-111111111111', V = '22222222-2222-4222-8222-222222222222';
const mk = (rpc: jest.Mock, select = jest.fn()) => new SchedulesService({ rpc, select } as unknown as PostgrestService);
const err = (m: string, code = '22023', status = 400) => jest.fn().mockRejectedValue(new PostgrestError(status, code, m));
const create = { tenantId: U, siteId: U, templateId: U, title: 'Daily fire check', frequency: 'weekly' as const, startDate: '2026-12-01', timezone: 'Africa/Cairo', dueAfterDays: 2, inspectorMembershipId: V };
const valid = async (C: new () => object, o: Record<string, unknown>) => (await validate(plainToInstance(C, o), { whitelist: true, forbidNonWhitelisted: true })).length;
const status = async (p: Promise<unknown>) => ((await p.catch((x: unknown) => x)) as HttpException);

describe('SchedulesService (DB 069 names; mocked, nothing here touches a database)', () => {
  it('create sends exactly the 069 argument names, defaults interval 1 and nulls', async () => {
    const rpc = jest.fn().mockResolvedValue({ scheduleId: 's1' });
    await mk(rpc).create('tokA', create);
    expect(rpc).toHaveBeenCalledWith('schedule_create', {
      p_tenant_id: U, p_site_id: U, p_template_id: U, p_title: 'Daily fire check', p_frequency: 'weekly', p_interval: 1, p_start_date: '2026-12-01', p_end_date: null,
      p_timezone: 'Africa/Cairo', p_due_after_days: 2, p_inspector_membership_id: V, p_reviewer_membership_id: null,
    }, 'tokA');
  });
  it('cancel, reassign and upgrade send the expected revision and the 069 names', async () => {
    const rpc = jest.fn().mockResolvedValue({});
    const s = mk(rpc);
    await s.cancel('t', U, { expectedRevision: 3, reason: 'site closed' });
    await s.reassign('t', U, { expectedRevision: 3, membershipId: V });
    await s.upgrade('t', U, { expectedRevision: 3 });
    expect(rpc.mock.calls).toEqual([
      ['schedule_cancel', { p_id: U, p_expected_revision: 3, p_reason: 'site closed' }, 't'],
      ['schedule_reassign', { p_id: U, p_expected_revision: 3, p_membership_id: V }, 't'],
      ['schedule_upgrade', { p_id: U, p_expected_revision: 3 }, 't'],
    ]);
  });
  it('error names: 404, 409 (revision P0409 never retried), 403 and 422 as the DB names them', async () => {
    const s = (m: string, c?: string) => mk(err(m, c));
    expect(await status(s('schedule_not_found').cancel('t', U, { expectedRevision: 1, reason: 'xxxxx' }))).toBeInstanceOf(NotFoundException);
    const rev = await status(s('schedule_revision_conflict', 'P0409').upgrade('t', U, { expectedRevision: 1 }));
    expect(rev).toBeInstanceOf(ConflictException); expect(rev.getResponse()).toEqual({ code: 'schedule_revision_conflict' });
    for (const m of ['schedule_already_cancelled', 'inspector_unchanged', 'schedule_version_unchanged']) expect(await status(s(m, '23514').upgrade('t', U, { expectedRevision: 1 }))).toBeInstanceOf(ConflictException);
    for (const m of ['template_not_published', 'template_retired', 'reason_too_short', 'inspector_no_site_access', 'reviewer_not_in_tenant', 'reviewer_same_as_inspector', 'schedule_timezone_invalid', 'schedule_frequency_invalid', 'schedule_interval_invalid', 'schedule_due_days_invalid', 'schedule_title_invalid', 'schedule_frequency_not_allowed', 'schedule_start_in_past', 'schedule_end_before_start']) {
      const e = await status(s(m).create('t', create)); expect({ m, c: e.getStatus() }).toEqual({ m, c: 422 }); expect(e.getResponse()).toEqual({ code: m });
    }
    const own = await status(s('cannot_reassign_own_schedule', '42501').reassign('t', U, { expectedRevision: 1, membershipId: V }));
    expect(own).toBeInstanceOf(ForbiddenException); expect(own.getResponse()).toEqual({ code: 'cannot_reassign_own_schedule' });
    expect(await status(mk(err('insufficient_privilege', '42501', 403)).create('t', create))).toBeInstanceOf(ForbiddenException);
  });
  it('reviewer_same_as_inspector is 422 on create and on reassign', async () => {
    const m = () => mk(err('reviewer_same_as_inspector'));
    for (const p of [m().create('t', create), m().reassign('t', U, { expectedRevision: 1, membershipId: V })]) {
      const e = await status(p); expect(e.getStatus()).toBe(422); expect(e.getResponse()).toEqual({ code: 'reviewer_same_as_inspector' });
    }
  });
  it('unknown database errors are a generic 502 with no DB text', async () => {
    const e = await status(mk(err('secret detail', 'XX000', 500)).create('t', create));
    expect(e).toBeInstanceOf(BadGatewayException); expect(JSON.stringify(e.getResponse())).not.toContain('secret');
  });
  it('list: workspace filter, newest first, paging, optional site and status', async () => {
    const select = jest.fn().mockResolvedValue([]);
    await mk(jest.fn(), select).list('tokA', plainToInstance(ListSchedulesQuery, { tenantId: U, siteId: V, status: 'active', limit: '10', offset: '5' }));
    expect(select).toHaveBeenCalledWith('v_schedules', { select: '*', workspaceId: `eq.${U}`, order: 'createdAt.desc,id.desc', limit: '10', offset: '5', siteId: `eq.${V}`, status: 'eq.active' }, 'tokA');
  });
  it('occurrences: schedule, overdue and a due date range (and-list), oldest due first', async () => {
    const select = jest.fn().mockResolvedValue([]);
    await mk(jest.fn(), select).occurrences('tokA', plainToInstance(ListOccurrencesQuery, { tenantId: U, scheduleId: V, overdue: 'true', dueFrom: '2026-12-01', dueTo: '2026-12-31' }));
    expect(select).toHaveBeenCalledWith('v_occurrences', expect.objectContaining({
      workspaceId: `eq.${U}`, scheduleId: `eq.${V}`, overdue: 'eq.true', and: '(dueDate.gte.2026-12-01,dueDate.lte.2026-12-31)', order: 'dueDate.asc,id.asc', limit: '200', offset: '0',
    }), 'tokA');
    await mk(jest.fn(), select).occurrences('t', plainToInstance(ListOccurrencesQuery, { tenantId: U }));
    expect(select.mock.calls[1][1].and).toBeUndefined(); expect(select.mock.calls[1][1].overdue).toBeUndefined();
  });
  it('DTO validation', async () => {
    expect(await valid(CreateScheduleDto, create)).toBe(0);
    expect(await valid(CreateScheduleDto, { ...create, reviewerMembershipId: V, endDate: '2027-01-01', interval: 2, dueAfterDays: 365 })).toBe(0);
    for (const bad of [{ title: '' }, { title: '   ' }, { title: 'x'.repeat(201) }, { frequency: 'once' }, { interval: 0 }, { interval: 53 }, { dueAfterDays: 366 }, { dueAfterDays: -1 }, { startDate: '12/01/2026' }, { inspectorMembershipId: 'x' }, { assigneeMembershipId: V }, { evil: 1 }]) {
      expect({ bad, n: (await valid(CreateScheduleDto, { ...create, ...bad })) > 0 }).toEqual({ bad, n: true });
    }
    expect(await valid(CreateScheduleDto, { ...create, inspectorMembershipId: undefined })).toBeGreaterThan(0);
    expect(await valid(CancelDto, { expectedRevision: 1, reason: 'abcde' })).toBe(0);
    expect(await valid(CancelDto, { expectedRevision: 1, reason: 'abcd' })).toBeGreaterThan(0);
    expect(await valid(CancelDto, { reason: 'abcde' })).toBeGreaterThan(0);
    expect(await valid(ReassignDto, { expectedRevision: 2, membershipId: V })).toBe(0);
    expect(await valid(ReassignDto, { expectedRevision: 2, membershipId: V, reason: 'old field' })).toBeGreaterThan(0);
    expect(await valid(UpgradeDto, { expectedRevision: 0 })).toBeGreaterThan(0);
    expect(await valid(ListSchedulesQuery, { tenantId: U, status: 'bogus' })).toBeGreaterThan(0);
    expect(await valid(ListOccurrencesQuery, { tenantId: U, overdue: 'maybe' })).toBeGreaterThan(0);
    expect(await valid(ListOccurrencesQuery, { tenantId: U, dueFrom: 'soon' })).toBeGreaterThan(0);
    expect(await valid(ListOccurrencesQuery, { tenantId: U, status: 'overdue' })).toBeGreaterThan(0);
    expect(await valid(ListOccurrencesQuery, { tenantId: U, limit: '501' })).toBeGreaterThan(0);
  });
  it('dates must be real calendar dates (a bad one would be a DB cast error and a 502)', async () => {
    for (const ok of ['2026-12-01', '2028-02-29', '2026-12-31']) expect(isRealDate(ok)).toBe(true);
    for (const bad of ['2026-13-45', '2026-02-31', '2027-02-29', '2026-00-10', '2026-12-00', '2026-4-1', '12/01/2026', '2026-12-01T00:00:00Z', '', null, 20261201]) expect({ bad, ok: isRealDate(bad) }).toEqual({ bad, ok: false });
    for (const f of ['startDate', 'endDate']) expect({ f, n: (await valid(CreateScheduleDto, { ...create, [f]: '2026-02-31' })) > 0 }).toEqual({ f, n: true });
    for (const f of ['dueFrom', 'dueTo']) expect({ f, n: (await valid(ListOccurrencesQuery, { tenantId: U, [f]: '2026-13-45' })) > 0 }).toEqual({ f, n: true });
    expect(await valid(ListOccurrencesQuery, { tenantId: U, dueFrom: '2028-02-29', dueTo: '2028-03-01' })).toBe(0);
  });
  it('UnprocessableEntityException is what 422 is (sanity)', () => { expect(new UnprocessableEntityException().getStatus()).toBe(422); });
});
