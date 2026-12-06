import { AsciiInt } from '../common/ascii-digits';
import { IsIn, IsInt, IsISO8601, IsOptional, IsString, IsUUID, MaxLength, Min, MinLength } from 'class-validator';

/** The four priorities hse.findings and hse.corrective_actions allow (DB check constraints). */
export const ACTION_PRIORITIES = ['low', 'medium', 'high', 'critical'] as const;
/** The four action states the DB allows. Who may make which move is private.guard_action_update's decision, not this file's. */
export const ACTION_STATUSES = ['open', 'in_progress', 'closure_requested', 'closed'] as const;

/** POST /v1/actions - creates one corrective action on a finding. Site, inspection and the default text come from the finding. */
export class CreateActionDto {
  @IsUUID() tenantId!: string;
  /** The finding's id. An action cannot be created without one: site and inspection are read from it. */
  @IsUUID() findingId!: string;
  /** A MEMBERSHIP id (not a user id): the person the action is assigned to, an active member of this company. */
  @IsUUID() ownerMembershipId!: string;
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

/** Query for the two list routes. tenantId is required: every read is tenant-scoped before RLS narrows it further. */
export class ListFindingsQuery {
  @IsUUID() tenantId!: string;
  @IsOptional() @IsUUID() inspectionId?: string;
  @IsOptional() @IsIn(['open', 'action_created', 'resolved']) status?: 'open' | 'action_created' | 'resolved';
  @IsOptional() @AsciiInt() @IsInt() @Min(1) limit?: number;
  @IsOptional() @AsciiInt() @IsInt() @Min(0) offset?: number;
}

export class ListActionsQuery {
  @IsUUID() tenantId!: string;
  @IsOptional() @IsUUID() inspectionId?: string;
  @IsOptional() @IsUUID() findingId?: string;
  @IsOptional() @IsIn([...ACTION_STATUSES]) status?: (typeof ACTION_STATUSES)[number];
  @IsOptional() @IsIn(['true', 'false']) mine?: 'true' | 'false';
  @IsOptional() @AsciiInt() @IsInt() @Min(1) limit?: number;
  @IsOptional() @AsciiInt() @IsInt() @Min(0) offset?: number;
}
