import { BadGatewayException, BadRequestException, ForbiddenException, HttpException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { DatabaseTimeoutException, isDbTimeout, normalizePostgrestError, PostgrestError, PostgrestService, LIST_READ_TIMEOUT_MS } from '../supabase/postgrest.service';
import { decodeCursor, encodeCursor } from '../common/keyset-cursor';
import { field, pick, withoutKeys } from '../common/row';
import { withInspectionStatus, withInspectionStatuses } from '../common/inspection-status';
import { fillResponsePrompts, needsQuestionText } from './response-prompts';
import { DEFAULT_LIST_LIMIT, ListInspectionsQuery, ReviewQueueQuery } from './read.dto';

/**
 * Thin reads over the api views (security_invoker: the caller's own RLS decides every row; user token forwarded, no service key).
 * Column names are the views' real names (DB read contracts). Known gaps, not hidden:
 *  - review-queue reads api.v_review_queue (present on TEST by catalog, definition md5 e6904de69aca2198e53ba10b90d0aadc on 2026-12-01; not exercised by Backend tests on TEST); flaggedQuestionIds (reviews) and photoRefs (findings) also arrive with 070 (both read with select=*);
 *  - v_findings needs findings.read: a reviewer with only the review key sees zero findings until 070 is applied;
 *  - v_inspection_history exists only after DB 062 and uses snake_case tenant_id; the view has no ORDER BY, so we sort by createdAt.
 */
/**
 * Every column api.v_inspections carries for CONTRACT 5.2's inspectionSummary. A contracted key left out of this list is
 * silently null on every row, which is how siteName went missing on the list route while the detail route (select=*)
 * had it; `read.service.spec.ts` asserts the two lists stay equal.
 */
export const CONTRACTED_SUMMARY_COLUMNS = ['code', 'formCode', 'formTitleEn', 'formTitleAr', 'formRevision', 'facilityArea',
  'inspectorName', 'siteName', 'titleAr', 'inCurrentCohort', 'scheduledDate', 'completedDate'] as const;

export const LIST_COLUMNS = ['id', 'workspaceId', 'siteId', 'templateId', 'templateVersion', 'title', 'inspectorId', 'inspectorMembershipId', 'status', 'currentStage', 'revision', 'createdAt', 'submittedAt', 'updatedAt',
  // CONTRACT §5.2's summary, projected by api.v_inspections from the journey columns (202612150024).
  ...CONTRACTED_SUMMARY_COLUMNS].join(',');

const QUEUE_COLUMNS = ['id', 'workspaceId', 'siteId', 'templateId', 'templateTitle', 'title', 'status', 'currentStage', 'inspectorMembershipId', 'revision', 'submittedAt', 'waitingHours', 'assignedToMe'].join(',');

/**
 * CONTRACT §5.2's inspection summary. `title` is the snapshot title taken at start; the Arabic title is the journey
 * column. A field is null only when the database has no value for it.
 */
export interface InspectionSummaryDto {
  id: string | null;
  companyId: string | null;
  code: string | null;
  titleEn: string | null;
  titleAr: string | null;
  formCode: string | null;
  formRevision: number | null;
  siteId: string | null;
  siteName: string | null;
  inspectorId: string | null;
  inspectorName: string | null;
  status: string | null;
  scheduledDate: string | null;
  completedDate: string | null;
  inCurrentCohort: boolean | null;
  facilityArea: string | null;
  /** The view's own identifiers, kept so the keyset order and the assignment are readable on the row itself. */
  inspectorMembershipId: string | null;
  updatedAt: string | null;
}

/**
 * The response an inspection route answers: the view row as it was (templateId, templateVersion, answers, currentStage,
 * ...) with the contracted journey keys added beside it. Nothing is renamed or removed.
 */
const INSPECTION_JOURNEY_COLUMNS = ['code', 'formCode', 'form_code', 'formTitleEn', 'form_title_en', 'formTitleAr', 'form_title_ar', 'formRevision',
  'form_revision', 'facilityArea', 'facility_area', 'inspectorName', 'inspector_name', 'titleAr', 'title_ar', 'inCurrentCohort',
  'in_current_cohort', 'scheduledDate', 'scheduled_date', 'completedDate', 'completed_date', 'siteName', 'site_name',
  // the api views project these in camelCase, so the same names are dropped when the database spells them that way
  'formCode', 'formTitleEn', 'formTitleAr', 'formRevision', 'facilityArea', 'inspectorName', 'titleAr', 'inCurrentCohort',
  'scheduledDate', 'completedDate', 'siteName'] as const;

export function inspectionResponseDto(row: Record<string, unknown>): InspectionSummaryDto & Record<string, unknown> {
  return { ...withoutKeys(row, INSPECTION_JOURNEY_COLUMNS), ...inspectionSummaryDto(row) };
}

export function inspectionSummaryDto(row: Record<string, unknown>): InspectionSummaryDto {
  // No fallback to templateVersion: it is the form version row's number, not the revision stored on the inspection.
  const formRevision = pick<number>(row, 'formRevision', 'form_revision');
  const cohort = pick<boolean>(row, 'inCurrentCohort', 'in_current_cohort');
  return {
    id: field(row, 'id'),
    companyId: field(row, 'workspaceId', 'workspace_id', 'companyId'),
    code: field(row, 'code'),
    titleEn: field(row, 'title', 'titleEn'),
    titleAr: field(row, 'titleAr', 'title_ar'),
    formCode: field(row, 'formCode', 'form_code'),
    formRevision: formRevision === undefined ? null : Number(formRevision),
    siteId: field(row, 'siteId', 'site_id'),
    siteName: field(row, 'siteName', 'site_name'),
    inspectorId: field(row, 'inspectorId'),
    inspectorName: field(row, 'inspectorName', 'inspector_name'),
    status: field(row, 'status'),
    scheduledDate: field(row, 'scheduledDate', 'scheduled_date'),
    completedDate: field(row, 'completedDate', 'completed_date'),
    inCurrentCohort: typeof cohort === 'boolean' ? cohort : null,
    facilityArea: field(row, 'facilityArea', 'facility_area'),
    inspectorMembershipId: field(row, 'inspectorMembershipId', 'inspector_membership_id'),
    updatedAt: field(row, 'updatedAt', 'updated_at'),
  };
}

@Injectable()
export class InspectionReadService {
  constructor(private readonly pg: PostgrestService) {}

  private fail(rawError: unknown): Error {
    const e = normalizePostgrestError(rawError);
    if (e instanceof HttpException) return e;
    if (!(e instanceof PostgrestError)) return e instanceof Error ? e : new Error('unknown_error');
    if (e.code === '42501' || e.status === 401 || e.status === 403) return new ForbiddenException({ code: 'forbidden' });
    if (isDbTimeout(e)) return new DatabaseTimeoutException(false);
    return new BadGatewayException('database_error');
  }
  private async run<T>(p: Promise<T>): Promise<T> { try { return await p; } catch (e) { throw this.fail(e); } }

  /**
   * One cheap yes/no from the DB (api.can_list_inspections(p_tenant_id, p_site_id), caller token only): may this caller see at least one inspection row of this tenant (and site)?
   * A caller with no grant would make the list scan every row before RLS hides them; false means the answer is an empty list, not an error.
   * The function is a superset of the row policy (it never says false while rows are visible), so true still goes through the normal list query and RLS.
   * Single attempt (no lock-timeout retry) so identity + check + list stays at 8.5 s worst case.
   * Anything other than a boolean is a broken answer: 502 database_error, never an empty list.
   */
  private async canList(token: string, tenantId: string, siteId?: string): Promise<boolean> {
    const answer = await this.run(this.pg.rpcSingle<unknown>('can_list_inspections', { p_tenant_id: tenantId, p_site_id: siteId ?? null }, token));
    if (typeof answer !== 'boolean') throw new BadGatewayException('database_error');
    return answer;
  }

  /**
   * mine=true filters on the column inspector_membership_id (indexed) instead of the view's joined inspectorId (iam.memberships.user_id).
   * One (tenant, user) pair has exactly one membership (unique (tenant_id, user_id)), so the rows are the same as with inspectorId = user: DB-side, inspectorId is memberships.user_id of inspector_membership_id.
   * The caller reads only their own row of api.v_memberships (policy membership_read: user_id = auth.uid()), forwarded JWT, no service key. Never taken from the request.
   * No row or an answer without a string id: null, the caller then gets an empty list (never someone else's rows).
   */
  private async ownMembershipId(token: string, tenantId: string, userId: string): Promise<string | null> {
    const rows = await this.run(this.pg.select<Array<{ membershipId?: unknown }>>('v_memberships', { select: 'membershipId', id: `eq.${userId}`, workspaceId: `eq.${tenantId}`, limit: '1' }, token));
    const id = rows[0]?.membershipId;
    return typeof id === 'string' && id.length > 0 ? id : null;
  }

  /** Rows only (kept for callers that do not page by cursor). */
  async list(token: string, q: ListInspectionsQuery, userId?: string): Promise<unknown[]> { return (await this.listPage(token, q, userId)).rows; }
  async reviewQueue(token: string, q: ReviewQueueQuery): Promise<unknown[]> { return (await this.queuePage(token, q)).rows; }

  /**
   * List WITHOUT answers (they can be large); the detail route returns them.
   * Keyset paging: with `cursor` the page starts strictly after the last row of the previous page in (updatedAt desc, id desc) order, no OFFSET, so a deep page costs the same as the first.
   * nextCursor is set when the page is full (a full last page gives one more, empty, page). offset and cursor together are 400.
   */
  async listPage(token: string, q: ListInspectionsQuery, userId?: string): Promise<{ rows: unknown[]; nextCursor: string | null }> {
    const limit = q.limit ?? DEFAULT_LIST_LIMIT;
    if (q.mine && !userId) throw new UnauthorizedException({ code: 'unauthorized' }); // before any DB call
    const query: Record<string, string> = {
      select: LIST_COLUMNS, workspaceId: `eq.${q.tenantId}`, order: 'updatedAt.desc,id.desc', limit: String(limit), offset: String(q.offset ?? 0),
    };
    if (q.siteId) query.siteId = `eq.${q.siteId}`;
    if (q.status?.length) query.status = `in.(${q.status.join(',')})`;
    // CONTRACT §5.2: the register's search box. Same shape as the actions register (v_actions): one ilike across the
    // columns a person searches by. `or` is free on this route (keyset paging does not use it).
    if (q.q && q.q.trim()) {
      const like = `*${q.q.trim().replace(/[*,()"]/g, '')}*`;
      query.or = `(title.ilike.${like},code.ilike.${like},inspectorName.ilike.${like},siteName.ilike.${like})`;
    }
    let cur: { t: string | null; i: string } | undefined;
    if (q.cursor !== undefined) {
      if (q.offset !== undefined) throw new BadRequestException({ code: 'cursor_with_offset' });
      cur = decodeCursor('list', q.cursor);
    }
    if (!(await this.canList(token, q.tenantId, q.siteId))) return { rows: [], nextCursor: null };
    if (q.mine) {
      if (!userId) throw new UnauthorizedException({ code: 'unauthorized' });
      const mid = await this.ownMembershipId(token, q.tenantId, userId);
      if (!mid) return { rows: [], nextCursor: null }; // no readable own membership in this tenant: nothing is "mine" (the old inspectorId filter matched nothing either)
      query.inspectorMembershipId = `eq.${mid}`;
    }
    type Row = { id?: string; updatedAt?: string };
    let rows: Row[];
    if (cur) {
      // Same rows and order as (updatedAt < t) OR (updatedAt = t AND id < i), run as two plain range queries instead of one OR predicate:
      // first the rest of the cursor's own updatedAt group, then (only if the page is not full) the older rows.
      rows = await this.run(this.pg.select<Row[]>('v_inspections', { ...query, updatedAt: `eq.${cur.t as string}`, id: `lt.${cur.i}`, offset: '0' }, token, 'api', LIST_READ_TIMEOUT_MS));
      if (rows.length < limit) {
        const older = await this.run(this.pg.select<Row[]>('v_inspections', { ...query, updatedAt: `lt.${cur.t as string}`, limit: String(limit - rows.length), offset: '0' }, token, 'api', LIST_READ_TIMEOUT_MS));
        rows = rows.concat(older);
      }
    } else {
      rows = await this.run(this.pg.select<Row[]>('v_inspections', query, token, 'api', LIST_READ_TIMEOUT_MS));
    }
    const last = rows[rows.length - 1];
    const nextCursor = rows.length === limit && last?.id && last.updatedAt ? encodeCursor('list', { t: last.updatedAt, i: last.id }) : null;
    return { rows: rows.map((r) => inspectionResponseDto(r as Record<string, unknown>)), nextCursor };
  }
  /** After DB 070 only. Oldest submission first (submittedAt asc, id asc; a null submittedAt sorts last). assignedToMe means "I hold the review key"; it can include the reader's own submissions (the DB refuses their decision). Keyset paging as in listPage. */
  async queuePage(token: string, q: ReviewQueueQuery): Promise<{ rows: unknown[]; nextCursor: string | null }> {
    const limit = q.limit ?? DEFAULT_LIST_LIMIT;
    const query: Record<string, string> = { select: QUEUE_COLUMNS, workspaceId: `eq.${q.tenantId}`, order: 'submittedAt.asc,id.asc', limit: String(limit), offset: String(q.offset ?? 0) };
    if (q.siteId) query.siteId = `eq.${q.siteId}`;
    if (q.assignedToMe !== undefined) query.assignedToMe = `eq.${q.assignedToMe}`;
    if (q.cursor !== undefined) {
      if (q.offset !== undefined) throw new BadRequestException({ code: 'cursor_with_offset' });
      const c = decodeCursor('queue', q.cursor);
      if (c.t === null) query.and = `(submittedAt.is.null,id.gt.${c.i})`;
      else query.or = `(submittedAt.gt.${c.t},and(submittedAt.eq.${c.t},id.gt.${c.i}),submittedAt.is.null)`;
    }
    if (!(await this.canList(token, q.tenantId, q.siteId))) return { rows: [], nextCursor: null };
    const rows = await this.run(this.pg.select<Array<{ id?: string; submittedAt?: string | null }>>('v_review_queue', query, token, 'api', LIST_READ_TIMEOUT_MS));
    const last = rows[rows.length - 1];
    const nextCursor = rows.length === limit && last?.id ? encodeCursor('queue', { t: last.submittedAt ?? null, i: last.id }) : null;
    return { rows: withInspectionStatuses(rows), nextCursor };
  }
  /** Detail with the full answers. An invisible row and a missing row give the same 404. */
  async get(token: string, id: string) {
    const rows = await this.run(this.pg.select<unknown[]>('v_inspections', { select: '*', id: `eq.${id}`, limit: '1' }, token));
    if (!rows.length) throw new NotFoundException({ code: 'inspection_not_found' });
    const row = rows[0] as Record<string, unknown>;
    await this.fillQuestionText(token, row);
    // submitted/approved are the journey's completed on the wire (the database keeps them as a superset).
    return withInspectionStatus(row);
  }

  /**
   * An inspection started before 202612150064 was seeded with no question text, so its record reads an answer
   * against a dash. The stored value always wins here; this only fills what is empty, from the form version the
   * inspection was pinned to, and it never writes anything back: a submitted inspection's evidence is not rewritten
   * for a display fix.
   *
   * The pinned version is read as the caller (api.form_version_get is security invoker), and hse.form_versions has
   * a policy that lets anyone who can see an inspection read the version it is pinned to, so an inspector gets the
   * same fill their reviewer does. A caller who cannot read it keeps the stored response rather than a failed route.
   */
  private async fillQuestionText(token: string, row: Record<string, unknown>): Promise<void> {
    if (!needsQuestionText(row.responses) && !needsQuestionText(row.answers)) return;
    const templateId = field(row, 'templateId', 'template_id');
    const version = pick<number>(row, 'templateVersion', 'template_version');
    if (!templateId || version === undefined || version === null) return;
    let definition: unknown;
    try {
      definition = await this.pg.rpc<unknown>('form_version_get', { p_template_id: templateId, p_version: Number(version) }, token);
    } catch {
      // A display fill that is not available is not a reason to fail the record.
      return;
    }
    if (row.responses !== undefined) row.responses = fillResponsePrompts(row.responses, definition);
    if (row.answers !== undefined) row.answers = fillResponsePrompts(row.answers, definition);
  }
  reviews(token: string, id: string) {
    return this.run(this.pg.select<unknown[]>('v_inspection_reviews', { select: '*', inspectionId: `eq.${id}`, order: 'at.asc,id.asc' }, token));
  }
  history(token: string, id: string) {
    return this.run(this.pg.select<unknown[]>('v_inspection_history', { select: '*', inspectionId: `eq.${id}`, order: 'createdAt.asc,id.asc' }, token));
  }
  findings(token: string, id: string) {
    return this.run(this.pg.select<unknown[]>('v_findings', { select: '*', inspectionId: `eq.${id}`, order: 'createdAt.asc,id.asc' }, token));
  }
}
