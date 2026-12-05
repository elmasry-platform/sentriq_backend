import {
  BadGatewayException, ConflictException, ForbiddenException, HttpException, Injectable, NotFoundException, UnprocessableEntityException,
} from '@nestjs/common';
import { PostgrestError, PostgrestService, BusyException, DatabaseTimeoutException, isDbTimeout, isLockTimeout, normalizePostgrestError } from '../supabase/postgrest.service';
import { CancelDto, CreateScheduleDto, ListOccurrencesQuery, ListSchedulesQuery, ReassignDto, UpgradeDto } from './dto';

/** DB 069 (DE draft v3, local, NOT on TEST): tables, api.schedule_create/cancel/reassign/upgrade, api.v_schedules, api.v_occurrences.
 *  The DB owns generation, the pinned version, and the provisional overdue rule. We only translate. Every DB error NAME is mapped to a stable code. */
const CONFLICT = ['schedule_already_cancelled', 'inspector_unchanged', 'schedule_version_unchanged'];
const UNPROCESSABLE = [
  'template_not_published', 'template_retired', 'reason_too_short', 'inspector_no_site_access', 'reviewer_not_in_tenant', 'reviewer_same_as_inspector',
  'schedule_timezone_invalid', 'schedule_frequency_invalid', 'schedule_interval_invalid', 'schedule_due_days_invalid', 'schedule_title_invalid',
  'schedule_start_in_past', 'schedule_end_before_start', 'schedule_start_too_far', 'schedule_end_too_far', 'schedule_frequency_not_allowed',
];

@Injectable()
export class SchedulesService {
  constructor(private readonly pg: PostgrestService) {}

  private fail(rawError: unknown): Error {
    const e = normalizePostgrestError(rawError);
    if (e instanceof HttpException) return e;
    if (!(e instanceof PostgrestError)) return e instanceof Error ? e : new Error('unknown_error');
    if (isLockTimeout(e)) return new BusyException();
    const m = e.message;
    if (e.code === 'P0409' || m === 'schedule_revision_conflict') return new ConflictException({ code: 'schedule_revision_conflict' });
    if (m === 'schedule_not_found') return new NotFoundException({ code: 'schedule_not_found' });
    if (CONFLICT.includes(m)) return new ConflictException({ code: m });
    if (UNPROCESSABLE.includes(m)) return new UnprocessableEntityException({ code: m });
    if (m === 'cannot_reassign_own_schedule') return new ForbiddenException({ code: m });
    if (e.code === '42501' || e.status === 401 || e.status === 403) return new ForbiddenException({ code: 'forbidden' });
    if (isDbTimeout(e)) return new DatabaseTimeoutException(true);
    return new BadGatewayException('database_error');
  }
  private async run<T>(p: Promise<T>): Promise<T> { try { return await p; } catch (e) { throw this.fail(e); } }

  list(token: string, q: ListSchedulesQuery) {
    const query: Record<string, string> = { select: '*', workspaceId: `eq.${q.tenantId}`, order: 'createdAt.desc,id.desc', limit: String(q.limit ?? 50), offset: String(q.offset ?? 0) };
    if (q.siteId) query.siteId = `eq.${q.siteId}`;
    if (q.status) query.status = `eq.${q.status}`;
    return this.run(this.pg.select('v_schedules', query, token));
  }
  occurrences(token: string, q: ListOccurrencesQuery) {
    const query: Record<string, string> = { select: '*', workspaceId: `eq.${q.tenantId}`, order: 'dueDate.asc,id.asc', limit: String(q.limit ?? 200), offset: String(q.offset ?? 0) };
    if (q.scheduleId) query.scheduleId = `eq.${q.scheduleId}`;
    if (q.overdue !== undefined) query.overdue = `eq.${q.overdue}`;
    // two filters on one column: PostgREST takes them as an `and` list
    const range: string[] = [];
    if (q.dueFrom) range.push(`dueDate.gte.${q.dueFrom}`);
    if (q.dueTo) range.push(`dueDate.lte.${q.dueTo}`);
    if (range.length) query.and = `(${range.join(',')})`;
    return this.run(this.pg.select('v_occurrences', query, token));
  }
  create(token: string, d: CreateScheduleDto) {
    return this.run(this.pg.rpc('schedule_create', {
      p_tenant_id: d.tenantId, p_site_id: d.siteId, p_template_id: d.templateId, p_title: d.title, p_frequency: d.frequency, p_interval: d.interval ?? 1,
      p_start_date: d.startDate, p_end_date: d.endDate ?? null, p_timezone: d.timezone, p_due_after_days: d.dueAfterDays,
      p_inspector_membership_id: d.inspectorMembershipId, p_reviewer_membership_id: d.reviewerMembershipId ?? null,
    }, token));
  }
  cancel(token: string, id: string, d: CancelDto) { return this.run(this.pg.rpc('schedule_cancel', { p_id: id, p_expected_revision: d.expectedRevision, p_reason: d.reason }, token)); }
  reassign(token: string, id: string, d: ReassignDto) { return this.run(this.pg.rpc('schedule_reassign', { p_id: id, p_expected_revision: d.expectedRevision, p_membership_id: d.membershipId }, token)); }
  upgrade(token: string, id: string, d: UpgradeDto) { return this.run(this.pg.rpc('schedule_upgrade', { p_id: id, p_expected_revision: d.expectedRevision }, token)); }
}
