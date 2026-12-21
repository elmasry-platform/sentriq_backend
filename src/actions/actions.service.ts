import { BadGatewayException, BadRequestException, ConflictException, ForbiddenException, HttpException, Injectable, Logger, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { BusyException, DatabaseTimeoutException, isDbTimeout, isLockTimeout, LIST_READ_TIMEOUT_MS, normalizePostgrestError, PostgrestError, PostgrestService } from '../supabase/postgrest.service';
import { ActionCommentDto, ActionTransitionDto, CreateActionDto, ListActionsQuery, UpdateActionDto } from './dto';
import { DB_ERROR_CODES, mapDbError } from '../common/db-errors';
import { field, pick, withoutKeys } from '../common/row';

/** One row of api.v_actions, named exactly as the view names it. */
export interface ActionRow {
  id: string;
  workspaceId: string;
  siteId: string;
  findingId: string;
  inspectionId: string;
  title: string;
  description: string | null;
  ownerMembershipId: string;
  ownerId: string | null;
  priority: string;
  status: string;
  responseDueAt: string | null;
  planDueAt: string | null;
  closureDueAt: string | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

/** One row of api.v_action_updates: the status history private.record_action_status keeps, plus any comment. */
/**
 * CONTRACT §5.4's action summary. The portal-era row is a subset: `title` is the English title, `priority` is the
 * register's priority, and `ownerId` is the assignee of a row written before the journey columns existed. A null here
 * means the database has no value for it, never that the mapper dropped it.
 */
export interface ActionSummaryDto {
  id: string | null;
  companyId: string | null;
  code: string | null;
  titleEn: string | null;
  titleAr: string | null;
  /** The contracted English scope of the corrective work, which the case file prints under "Corrective work scope". */
  scopeDescriptionEn: string | null;
  priority: string | null;
  status: string | null;
  siteId: string | null;
  siteName: string | null;
  assigneeId: string | null;
  assigneeName: string | null;
  reviewerId: string | null;
  reviewerName: string | null;
  sourceFindingCode: string | null;
  sourceInspectionCode: string | null;
  dueDate: string | null;
  revision: number | null;
  lastReturnReason: string | null;
}

/**
 * The response an action route answers: the view row as it was (title, description, ownerMembershipId, closureDueAt, ...)
 * with the contracted journey keys added beside it, so both shapes are readable and nothing is renamed or removed.
 */
const ACTION_JOURNEY_COLUMNS = ['code', 'title_ar', 'scope_description_ar', 'scope_description_en', 'scopeDescriptionEn', 'assignee_id', 'assignee_name', 'reviewer_id', 'reviewer_name',
  'created_date', 'response_due_date', 'due_date', 'closed_date', 'last_return_reason', 'source_finding_code', 'source_inspection_code',
  'facility_area', 'site_name',
  // the api views project these in camelCase, so the same names are dropped when the database spells them that way
  'titleAr', 'scopeDescriptionAr', 'assigneeId', 'assigneeName', 'reviewerId', 'reviewerName', 'createdDate', 'responseDueDate',
  'dueDate', 'closedDate', 'lastReturnReason', 'sourceFindingCode', 'sourceInspectionCode', 'facilityArea', 'siteName'] as const;

export function actionResponseDto(row: Record<string, unknown>): ActionSummaryDto & Record<string, unknown> {
  return { ...withoutKeys(row, ACTION_JOURNEY_COLUMNS), ...actionSummaryDto(row) };
}

export function actionSummaryDto(row: Record<string, unknown>): ActionSummaryDto {
  const revision = pick<number>(row, 'revision');
  return {
    id: field(row, 'id'),
    companyId: field(row, 'workspaceId', 'workspace_id', 'companyId'),
    code: field(row, 'code'),
    titleEn: field(row, 'title_en', 'titleEn', 'title'),
    titleAr: field(row, 'title_ar', 'titleAr'),
    // The scope the case file prints under "Corrective work scope". api.hse_action_create writes the English scope
    // into hse.corrective_actions.description and leaves scope_description_ar null, and api.v_actions carries no
    // scope_description_en column, so description is the only place the text can come from on a journey action.
    scopeDescriptionEn: field(row, 'scope_description_en', 'scopeDescriptionEn', 'description'),
    priority: field(row, 'priority'),
    status: field(row, 'status'),
    siteId: field(row, 'site_id', 'siteId'),
    siteName: field(row, 'site_name', 'siteName'),
    // No fallback to ownerId: an action with no assignee has none, even when a legacy owner column is set.
    assigneeId: field(row, 'assignee_id', 'assigneeId'),
    assigneeName: field(row, 'assignee_name', 'assigneeName'),
    reviewerId: field(row, 'reviewer_id', 'reviewerId'),
    reviewerName: field(row, 'reviewer_name', 'reviewerName'),
    sourceFindingCode: field(row, 'source_finding_code', 'sourceFindingCode'),
    sourceInspectionCode: field(row, 'source_inspection_code', 'sourceInspectionCode'),
    dueDate: field(row, 'due_date', 'dueDate'),
    revision: revision === undefined ? null : Number(revision),
    lastReturnReason: field(row, 'last_return_reason', 'lastReturnReason'),
  };
}

export interface ActionUpdateRow {
  id: string;
  workspaceId: string;
  actionId: string;
  actorId: string | null;
  status: string;
  comment: string | null;
  at: string;
  /** The acting membership and the name the database resolves for it (api.v_action_updates, migration 0005). */
  actorMembershipId?: string | null;
  actorName?: string | null;
}

/**
 * One entry of the case file's "Audit history & lifecycle log", in the shape the screen reads
 * (`{id, at, actorName, actorRole, actionEn, note}`). The lifecycle rows are the audited transitions of the action:
 * api.v_action_updates is written by the transition path, which is why it is the timeline and not a second source.
 */
export interface ActionTimelineEntry {
  id: string;
  at: string;
  actorName: string | null;
  actorRole: string | null;
  actionEn: string;
  note: string | null;
}

function actionTimelineEntry(update: ActionUpdateRow): ActionTimelineEntry {
  return {
    id: update.id,
    at: update.at,
    actorName: update.actorName ?? null,
    actorRole: null,
    actionEn: `Status set to ${update.status.replace(/_/g, ' ')}`,
    note: update.comment ?? null,
  };
}

export const ACTIONS_VIEW = 'v_actions';
export const ACTION_UPDATES_VIEW = 'v_action_updates';
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

/**
 * Corrective actions: the loop a finding starts. Every read is a PostgREST select on an api view with the
 * caller's own token, so RLS decides which actions and which history rows come back. Every write is an api
 * function, because that is the only way into the hse schema from the client side:
 *  - api.action_create  needs hse.actions.manage (the same key the insert policy requires);
 *  - api.action_update  leaves the transition rules to private.guard_action_update, which is where the
 *                       difference between a manager, the assignee and a closure reviewer already lives;
 *  - api.action_comment appends a note at the current status.
 * This service never decides who may do what: it translates the database's own answer.
 */
@Injectable()
export class ActionsService {
  private readonly logger = new Logger(ActionsService.name);
  constructor(private readonly pg: PostgrestService) {}

  async list(accessToken: string, q: ListActionsQuery, userId?: string): Promise<Array<ActionSummaryDto & Record<string, unknown>>> {
    const query: Record<string, string> = {
      workspaceId: `eq.${q.tenantId}`,
      select: '*',
      order: 'createdAt.desc',
      limit: String(Math.min(q.limit ?? DEFAULT_LIMIT, MAX_LIMIT)),
      offset: String(q.offset ?? 0),
    };
    if (q.inspectionId) query.inspectionId = `eq.${q.inspectionId}`;
    if (q.findingId) query.findingId = `eq.${q.findingId}`;
    if (q.status) query.status = `eq.${q.status}`;
    if (q.siteId) query.siteId = `eq.${q.siteId}`;
    if (q.priority) query.priority = `eq.${q.priority}`;
    // CONTRACT §5.4: the register's "overdue" tab and its search box.
    if (q.overdue === 'true') query.closureDueAt = `lt.${new Date().toISOString().slice(0, 10)}`;
    if (q.q && q.q.trim()) {
      // The register's own placeholder promises "Search ID, title, assignee", so the code and both people are
      // searched beside the text: typing an action's code into that box used to answer nothing.
      const like = `*${q.q.trim().replace(/[*,()"]/g, '')}*`;
      query.or = `(code.ilike.${like},title.ilike.${like},description.ilike.${like},"assigneeName".ilike.${like},"reviewerName".ilike.${like})`;
    }
    // mine=true narrows to the caller's own assignments; the owner column is the membership id, so the
    // caller's membership is resolved first. RLS still decides whether the row is visible at all.
    if (q.mine === 'true') {
      const membershipId = await this.myMembershipId(accessToken, q.tenantId, userId);
      if (!membershipId) return [];
      query.ownerMembershipId = `eq.${membershipId}`;
    }
    const rows = await this.run(this.pg.select<Record<string, unknown>[]>('v_actions', query, accessToken, 'api', LIST_READ_TIMEOUT_MS));
    const actions = (Array.isArray(rows) ? rows : []).map(actionResponseDto);
    await this.resolvePeopleNames(accessToken, q.tenantId, actions);
    return actions;
  }

  async get(accessToken: string, tenantId: string, id: string): Promise<ActionSummaryDto & Record<string, unknown>> {
    const rows = await this.run(this.pg.select<Record<string, unknown>[]>('v_actions', { workspaceId: `eq.${tenantId}`, id: `eq.${id}`, select: '*', limit: '1' }, accessToken));
    const row = Array.isArray(rows) ? rows[0] : undefined;
    // An action the caller may not read and an action that does not exist give the same answer, on purpose.
    if (!row) throw new NotFoundException({ code: 'action_not_found' });
    // The case file carries its own audit history: CONTRACT §5.4 fixes the timeline on this route, and the screen
    // reads it from here rather than calling /updates a second time.
    const timeline = (await this.updates(accessToken, tenantId, id)).map(actionTimelineEntry);
    const action = actionResponseDto(row);
    await this.resolvePeopleNames(accessToken, tenantId, [action]);
    return { ...action, timeline };
  }

  async updates(accessToken: string, tenantId: string, id: string): Promise<ActionUpdateRow[]> {
    const rows = await this.run(this.pg.select<ActionUpdateRow[]>('v_action_updates', { workspaceId: `eq.${tenantId}`, actionId: `eq.${id}`, select: '*', order: 'at.asc' }, accessToken));
    return Array.isArray(rows) ? rows : [];
  }

  /**
   * POST /v1/actions. With the assignee/reviewer pair this is the journey's create (api.hse_action_create, which raises
   * assignee_equals_reviewer and due_date_in_past itself); without it the legacy owner shape is used unchanged.
   */
  async create(accessToken: string, d: CreateActionDto): Promise<{ id: string; code?: string }> {
    if (d.assigneeId || d.reviewerId) {
      if (!d.assigneeId || !d.reviewerId || !d.dueDate || !d.scopeDescriptionEn || !d.priority) {
        throw new BadRequestException({ code: 'validation_failed' });
      }
      if (d.assigneeId === d.reviewerId) throw new BadRequestException({ code: 'assignee_equals_reviewer' });
      const created = await this.run(
        this.pg.rpcSingle<Record<string, unknown> | string>('hse_action_create', {
          p_finding: d.findingId,
          p_title_en: d.titleEn?.trim() || d.scopeDescriptionEn.trim().slice(0, 200),
          p_title_ar: d.titleAr?.trim() || d.titleEn?.trim() || d.scopeDescriptionEn.trim().slice(0, 200),
          p_scope_en: d.scopeDescriptionEn.trim(),
          p_priority: d.priority,
          p_assignee: d.assigneeId,
          p_reviewer: d.reviewerId,
          p_due_date: d.dueDate,
        }, accessToken),
      );
      const row = (Array.isArray(created) ? created[0] : created) as Record<string, unknown> | string | null;
      if (typeof row === 'string') return { id: row };
      const id = row && typeof row === 'object' ? (row.id as string | undefined) : undefined;
      const code = row && typeof row === 'object' ? (row.code as string | undefined) : undefined;
      if (!id) throw new BadGatewayException('database_error');
      return { id, code };
    }
    if (!d.ownerMembershipId || !d.tenantId) throw new BadRequestException({ code: 'validation_failed' });
    const id = await this.run(this.pg.rpcSingle<string>('action_create', {
      p_tenant_id: d.tenantId,
      p_finding_id: d.findingId,
      p_owner_membership_id: d.ownerMembershipId,
      p_title: d.title ?? null,
      p_description: d.description ?? null,
      p_priority: d.priority ?? null,
      p_response_due_at: d.responseDueAt ?? null,
      p_plan_due_at: d.planDueAt ?? null,
      p_closure_due_at: d.closureDueAt ?? null,
    }, accessToken));
    if (typeof id !== 'string') throw new BadGatewayException('database_error');
    return { id };
  }

  async update(accessToken: string, id: string, d: UpdateActionDto): Promise<{ revision: number }> {
    const revision = await this.run(this.pg.rpcSingle<number>('action_update', {
      p_tenant_id: d.tenantId,
      p_action_id: id,
      p_expected_revision: d.expectedRevision,
      p_status: d.status ?? null,
      p_owner_membership_id: d.ownerMembershipId ?? null,
      p_response_due_at: d.responseDueAt ?? null,
      p_plan_due_at: d.planDueAt ?? null,
      p_closure_due_at: d.closureDueAt ?? null,
    }, accessToken));
    if (typeof revision !== 'number') throw new BadGatewayException('database_error');
    return { revision };
  }

  /** POST /v1/actions/:id/transitions - the only writer of the lifecycle (api.hse_action_transition, SCHEMA §3.2). */
  async transition(accessToken: string, id: string, d: ActionTransitionDto): Promise<ActionRow> {
    if (d.to === 'in_progress' && d.reason !== undefined && d.reason.trim().length > 0 && d.reason.trim().length < 5) {
      throw new BadRequestException({ code: 'reason_required' });
    }
    await this.run(
      this.pg.rpcSingle<null>('hse_action_transition', {
        p_action: id,
        p_to: d.to,
        p_note: d.note?.trim() || null,
        p_reason: d.reason?.trim() || null,
        p_attach_evidence: d.attachEvidence === true,
        p_revision: d.revision,
      }, accessToken),
    );
    const rows = await this.run(
      this.pg.select<ActionRow[]>('v_actions', { id: `eq.${id}`, select: '*', limit: '1' }, accessToken),
    );
    const row = rows[0];
    if (!row) throw new NotFoundException({ code: 'action_not_found' });
    return row;
  }

  async comment(accessToken: string, id: string, d: ActionCommentDto): Promise<{ id: string }> {
    const commentId = await this.run(this.pg.rpcSingle<string>('action_comment', { p_tenant_id: d.tenantId, p_action_id: id, p_comment: d.comment }, accessToken));
    if (typeof commentId !== 'string') throw new BadGatewayException('database_error');
    return { id: commentId };
  }

  /** The caller's own active membership in this tenant, scoped strictly to userId so multi-member views never resolve another member. */
  /**
   * api.v_actions carries assignee_name and reviewer_name as stored columns, and an action created before the journey
   * left both null while the ids are set: the register printed an em dash for an action that has an owner. The names
   * are resolved from the memberships the action already points at, in one read for the whole page.
   *
   * A read the caller may not make is not an error here: the name stays null, exactly as it was before, rather than
   * turning a page of actions into a failed request.
   */
  private async resolvePeopleNames(
    accessToken: string,
    tenantId: string,
    actions: Array<ActionSummaryDto & Record<string, unknown>>,
  ): Promise<void> {
    const missing = new Set<string>();
    for (const action of actions) {
      if (action.assigneeId && !action.assigneeName) missing.add(action.assigneeId);
      if (action.reviewerId && !action.reviewerName) missing.add(action.reviewerId);
    }
    if (missing.size === 0) return;
    // api.member_display_names answers one question - the names of the memberships the caller already holds ids for,
    // in the caller's own company. api.v_memberships cannot: a company_admin reads only a slice of the roster through
    // it, so an action pointing at a membership outside that slice printed an em dash where a person's name goes.
    let members: Array<{ membership_id?: string; display_name?: string | null }> = [];
    try {
      members = await this.run(
        this.pg.rpc<Array<{ membership_id?: string; display_name?: string | null }>>(
          'member_display_names',
          { p_tenant: tenantId, p_memberships: [...missing] },
          accessToken,
        ),
      );
    } catch {
      return;
    }
    const nameOf = new Map(
      (Array.isArray(members) ? members : [])
        .filter((member) => typeof member.membership_id === 'string' && !!member.display_name)
        .map((member) => [member.membership_id as string, member.display_name as string]),
    );
    for (const action of actions) {
      if (action.assigneeId && !action.assigneeName) action.assigneeName = nameOf.get(action.assigneeId) ?? null;
      if (action.reviewerId && !action.reviewerName) action.reviewerName = nameOf.get(action.reviewerId) ?? null;
    }
  }

  private async myMembershipId(accessToken: string, tenantId: string, userId?: string): Promise<string | null> {
    if (!userId) return null;
    const me = await this.run(
      this.pg.select<{ membershipId?: string }[]>(
        'v_memberships',
        { id: `eq.${userId}`, workspaceId: `eq.${tenantId}`, status: 'eq.active', select: 'membershipId', limit: '1' },
        accessToken,
      ),
    );
    return Array.isArray(me) && me[0]?.membershipId ? me[0].membershipId : null;
  }

  private fail(rawError: unknown): Error {
    const e = normalizePostgrestError(rawError);
    if (e instanceof HttpException) return e;
    if (!(e instanceof PostgrestError)) return e instanceof Error ? e : new Error('unknown_error');
    if (isLockTimeout(e)) return new BusyException();
    const m = e.message;
    // The names below are the database's own; the HTTP status for each is the Backend's choice.
    if (['action_not_found', 'finding_not_found'].includes(m)) return new NotFoundException({ code: m });
    if (m === 'action_revision_conflict') return new ConflictException({ code: m });
    if (['action_owner_invalid', 'action_status_invalid', 'action_comment_invalid'].includes(m)) return new UnprocessableEntityException({ code: m });
    if (m === 'action_manage_not_permitted' || m === 'action_read_not_permitted') return new ForbiddenException({ code: m });
    // private.guard_action_update refuses with plain sentences; one code covers all three refusals.
    if (['insufficient_privilege', 'assigned action fields or transition are restricted', 'closure reviewers can only approve or return closure'].includes(m)) {
      return new ForbiddenException({ code: 'action_transition_not_permitted' });
    }
    // A name the contract knows answers with its contract code before the generic SQLSTATE branches can flatten it
    // (self_closure_forbidden arrives with 42501, and the UI needs that code, not a plain forbidden).
    if (DB_ERROR_CODES[e.message]) return mapDbError(e, this.logger);
    if (e.code === '42501' || e.status === 401 || e.status === 403) return new ForbiddenException({ code: 'forbidden' });
    if (e.code === '23503') return new BadRequestException({ code: 'action_reference_invalid' });
    if (isDbTimeout(e)) return new DatabaseTimeoutException(false);
    this.logger.warn(`database_error code=${e.code ?? e.status}`);
    return new BadGatewayException('database_error');
  }

  private async run<T>(p: Promise<T>): Promise<T> {
    try {
      return await p;
    } catch (e) {
      throw this.fail(e);
    }
  }
}
