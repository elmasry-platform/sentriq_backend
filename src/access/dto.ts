import { IsIn, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';

/** SPEC §4.3: the three-state rule and the seven capability keys the Company Access screen edits. */
export const RULE_STATES = ['inherited', 'allowed', 'denied'] as const;
export const CAPABILITY_KEYS = [
  'view_hse_overview',
  'publish_forms',
  'manage_inspections',
  'verify_action_closure',
  'verify_critical_closure',
  'manage_user_lifecycle',
  'manage_structure',
] as const;
export const INVITATION_STATUSES = ['pending', 'accepted', 'expired', 'revoked'] as const;

export class ListAccessRulesQuery {
  /** The pre-journey spelling of the same tenant (CONTRACT §0 carries it in X-Tenant-Id; both are accepted, never two different ones). */
  @IsOptional() @IsString() @MaxLength(40) tenantId?: string;
  @IsOptional() @IsUUID() personId?: string;
}

export class UpdateAccessRuleDto {
  @IsIn([...RULE_STATES]) rule!: (typeof RULE_STATES)[number];
  /** Required when the rule becomes `denied` (SPEC S07: changing a rule to denied requires a reason). */
  @IsOptional() @IsString() @MinLength(3) @MaxLength(500) explicitDenyReason?: string;
}

export class ListInvitationsQuery {
  /** The pre-journey spelling of the same tenant (CONTRACT §0 carries it in X-Tenant-Id; both are accepted, never two different ones). */
  @IsOptional() @IsString() @MaxLength(40) tenantId?: string;
  @IsOptional() @IsIn([...INVITATION_STATUSES]) status?: (typeof INVITATION_STATUSES)[number];
}

export class CreateInvitationDto {
  @IsString() @MinLength(1) @MaxLength(200) recipientName!: string;
  @IsString() @MinLength(3) @MaxLength(320) email!: string;
  @IsString() @MinLength(1) @MaxLength(100) roleLabel!: string;
  @IsOptional() @IsString() @MaxLength(200) siteScope?: string;
}
