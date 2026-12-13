import { BadGatewayException, BadRequestException, ConflictException, ForbiddenException, HttpException, Injectable, Logger, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { BusyException, DatabaseTimeoutException, isDbTimeout, isLockTimeout, normalizePostgrestError, PostgrestError, PostgrestService } from '../supabase/postgrest.service';
import { ActionCommentDto, CreateActionDto, ListActionsQuery, UpdateActionDto } from './dto';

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

  async list(accessToken: string, q: ListActionsQuery, userId?: string): Promise<ActionRow[]> {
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
    // mine=true narrows to the caller's own assignments; the owner column is the membership id, so the
    // caller's membership is resolved first. RLS still decides whether the row is visible at all.
    if (q.mine === 'true') {
      const membershipId = await this.myMembershipId(accessToken, q.tenantId, userId);
      if (!membershipId) return [];
      query.ownerMembershipId = `eq.${membershipId}`;
    }
    const rows = await this.run(this.pg.select<ActionRow[]>('v_actions', query, accessToken));
    return Array.isArray(rows) ? rows : [];
  }

  async get(accessToken: string, tenantId: string, id: string): Promise<ActionRow> {
    const rows = await this.run(this.pg.select<ActionRow[]>('v_actions', { workspaceId: `eq.${tenantId}`, id: `eq.${id}`, select: '*', limit: '1' }, accessToken));
    const row = Array.isArray(rows) ? rows[0] : undefined;
    // An action the caller may not read and an action that does not exist give the same answer, on purpose.
    if (!row) throw new NotFoundException({ code: 'action_not_found' });
    return row;
  }

  async updates(accessToken: string, tenantId: string, id: string): Promise<ActionUpdateRow[]> {
    const rows = await this.run(this.pg.select<ActionUpdateRow[]>('v_action_updates', { workspaceId: `eq.${tenantId}`, actionId: `eq.${id}`, select: '*', order: 'at.asc' }, accessToken));
    return Array.isArray(rows) ? rows : [];
  }

  async create(accessToken: string, d: CreateActionDto): Promise<{ id: string }> {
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

  async comment(accessToken: string, id: string, d: ActionCommentDto): Promise<{ id: string }> {
    const commentId = await this.run(this.pg.rpcSingle<string>('action_comment', { p_tenant_id: d.tenantId, p_action_id: id, p_comment: d.comment }, accessToken));
    if (typeof commentId !== 'string') throw new BadGatewayException('database_error');
    return { id: commentId };
  }

  /** The caller's own active membership in this tenant, scoped strictly to userId so multi-member views never resolve another member. */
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
