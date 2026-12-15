import { AsciiInt } from '../common/ascii-digits';
import { IsIn, IsInt, IsISO8601, IsOptional, IsString, IsUUID, Matches, MaxLength, Min, MinLength } from 'class-validator';

/** The four priorities hse.findings and hse.corrective_actions allow (DB check constraints). */
export const ACTION_PRIORITIES = ['low', 'medium', 'high', 'critical'] as const;
/** The four action states the DB allows. Who may make which move is private.guard_action_update's decision, not this file's. */
export const ACTION_STATUSES = ['open', 'in_progress', 'closure_requested', 'closed'] as const;

/**
 * POST /v1/actions - creates one corrective action on a finding.
 * Two shapes are accepted, because the journey (CONTRACT §5.4) and the pre-journey portal disagree:
 *  - journey: `{ findingId, titleEn, titleAr?, scopeDescriptionEn, priority, assigneeId, reviewerId, dueDate }`, which is
 *    the assignee/reviewer pair the database now requires (`api.hse_action_create`, separation of duties enforced there);
 *  - legacy: `{ tenantId, findingId, ownerMembershipId, ... }` for the portal that predates the journey (`api.action_create`).
 * The route picks the journey path whenever `assigneeId` and `reviewerId` are both present.
 */
export class CreateActionDto {
  @IsOptional() @IsUUID() tenantId?: string;
  /** The finding's id. An action cannot be created without one: site and inspection are read from it. */
  @IsUUID() findingId!: string;
  /** A MEMBERSHIP id (not a user id): the person the action is assigned to, an active member of this company. */
  @IsOptional() @IsUUID() ownerMembershipId?: string;
  /** Journey: the assignee who executes the work. */
  @IsOptional() @IsUUID() assigneeId?: string;
  /** Journey: the independent closure reviewer. Must differ from the assignee (400 assignee_equals_reviewer). */
  @IsOptional() @IsUUID() reviewerId?: string;
  /** Journey: the corrective work scope and verification criteria (SPEC S19). */
  @IsOptional() @IsString() @MinLength(1) @MaxLength(4000) scopeDescriptionEn?: string;
  @IsOptional() @IsString() @MaxLength(4000) scopeDescriptionAr?: string;
  @IsOptional() @IsString() @MinLength(1) @MaxLength(200) titleEn?: string;
  @IsOptional() @IsString() @MaxLength(200) titleAr?: string;
  /** Journey: the target closure date, `YYYY-MM-DD`, not before today (400 due_date_in_past). */
  @IsOptional() @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) dueDate?: string;
  @IsOptional() @IsString() @MinLength(1) @MaxLength(200) title?: string;
  @IsOptional() @IsString() @MaxLength(4000) description?: string;
  @IsOptional() @IsIn([...ACTION_PRIORITIES]) priority?: (typeof ACTION_PRIORITIES)[number];
  @IsOptional() @IsISO8601() responseDueAt?: string;
  @IsOptional() @IsISO8601() planDueAt?: string;
  @IsOptional() @IsISO8601() closureDueAt?: string;
}

/** PATCH /v1/actions/:id - moves the action. An omitted field is left alone; the revision must be the one the caller read. */
export class UpdateActionDto {
  @IsUUID() tenantId!: string;
  @AsciiInt() @IsInt() @Min(1) expectedRevision!: number;
  @IsOptional() @IsIn([...ACTION_STATUSES]) status?: (typeof ACTION_STATUSES)[number];
  @IsOptional() @IsUUID() ownerMembershipId?: string;
  @IsOptional() @IsISO8601() responseDueAt?: string;
  @IsOptional() @IsISO8601() planDueAt?: string;
  @IsOptional() @IsISO8601() closureDueAt?: string;
}

/** POST /v1/actions/:id/comments - a note in the action's history at its current status. */
export class ActionCommentDto {
  @IsUUID() tenantId!: string;
  @IsString() @MinLength(1) @MaxLength(2000) comment!: string;
}

/**
 * Query for the two list routes. tenantId is required: every read is tenant-scoped before RLS narrows it further.
 * CONTRACT §5.3 widens the filters to the journey's own vocabulary (severity, site, text) while the pre-journey status
 * values stay accepted, so the old portal keeps working during the change.
 */
export class ListFindingsQuery {
  @IsUUID() tenantId!: string;
  @IsOptional() @IsUUID() inspectionId?: string;
  @IsOptional() @IsIn(['open', 'under_review', 'closed', 'action_created', 'resolved']) status?: string;
  @IsOptional() @IsIn(['critical', 'high', 'medium', 'low']) severity?: 'critical' | 'high' | 'medium' | 'low';
  @IsOptional() @IsUUID() siteId?: string;
  @IsOptional() @IsString() @MaxLength(200) q?: string;
  @IsOptional() @AsciiInt() @IsInt() @Min(1) limit?: number;
  @IsOptional() @AsciiInt() @IsInt() @Min(0) offset?: number;
  @IsOptional() @IsString() @MaxLength(400) cursor?: string;
}

/** PATCH /v1/findings/:id - the explicit review step (DECISION-5: nothing auto-closes a finding). */
export class FindingStatusDto {
  @IsIn(['under_review', 'closed']) status!: 'under_review' | 'closed';
  @IsString() @MinLength(3) @MaxLength(2000) note!: string;
  /** Every lifecycle function in the database takes the revision the caller read and raises stale_revision on a mismatch. */
  @AsciiInt() @IsInt() @Min(1) revision!: number;
}

/** POST /v1/actions/:id/transitions - one lifecycle move, guarded by the action's revision. */
export class ActionTransitionDto {
  @IsIn(['in_progress', 'closure_requested', 'closed']) to!: 'in_progress' | 'closure_requested' | 'closed';
  @IsOptional() @IsString() @MaxLength(2000) note?: string;
  /** Required for a return to the assignee (CONTRACT DECISION-3: at least 5 characters). */
  @IsOptional() @IsString() @MaxLength(2000) reason?: string;
  @IsOptional() attachEvidence?: boolean;
  @AsciiInt() @IsInt() @Min(1) revision!: number;
}

export class ListActionsQuery {
  @IsUUID() tenantId!: string;
  @IsOptional() @IsUUID() inspectionId?: string;
  @IsOptional() @IsUUID() findingId?: string;
  @IsOptional() @IsIn([...ACTION_STATUSES]) status?: (typeof ACTION_STATUSES)[number];
  @IsOptional() @IsIn([...ACTION_PRIORITIES]) priority?: (typeof ACTION_PRIORITIES)[number];
  @IsOptional() @IsUUID() siteId?: string;
  @IsOptional() @IsIn(['true', 'false']) overdue?: 'true' | 'false';
  @IsOptional() @IsString() @MaxLength(200) q?: string;
  @IsOptional() @IsIn(['true', 'false']) mine?: 'true' | 'false';
  @IsOptional() @AsciiInt() @IsInt() @Min(1) limit?: number;
  @IsOptional() @AsciiInt() @IsInt() @Min(0) offset?: number;
}
