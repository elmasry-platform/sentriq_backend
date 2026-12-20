import { Transform } from 'class-transformer';
import { AsciiDate, AsciiInt } from '../common/ascii-digits';
import { IsBoolean, IsEmail, IsIn, IsInt, IsISO8601, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';

/**
 * SPEC.md §4.4's five module keys, the three entitlement states, and the tenant code shape (`NSM-01`). `hse` is the key
 * the HSE entitlement actually carries in `core.tenant_entitlements` (a row keyed `hse_core` does not open HSE access),
 * and `core`/`operations` are what the oldest live rows carry; the database accepts all eight, so this list does too.
 */
export const MODULE_KEYS = ['hse', 'hse_core', 'contractor_readiness', 'analytics_export', 'hazards_risk', 'incident_mgmt', 'core', 'operations'] as const;
export const ENTITLEMENT_STATES = ['enabled', 'disabled', 'planned'] as const;
export const COMPANY_STATUSES = ['active', 'suspended'] as const;
export const OPERATOR_STATUSES = ['active', 'deactivated'] as const;
export const PLATFORM_INVITATION_STATUSES = ['pending', 'revoked'] as const;
export const PLATFORM_ROLE_SCOPES = ['company_superadmin', 'company_admin'] as const;
export const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
export const TENANT_CODE = /^[A-Z0-9]{2,10}-[A-Z0-9]{1,6}$/;

/** GET /v1/platform/audit: the read-only audit trail. action narrows to one event key; nothing else is filterable. */
export class ListAuditQuery {
  @IsOptional() @IsString() @MaxLength(120) action?: string;
  @IsOptional() @AsciiInt() @IsInt() @Min(1) @Max(200) limit?: number;
}

export class ListCompaniesQuery {
  @IsOptional() @IsIn([...COMPANY_STATUSES]) status?: (typeof COMPANY_STATUSES)[number];
  @IsOptional() @IsString() @MaxLength(200) q?: string;
  @IsOptional() @AsciiInt() @IsInt() @Min(1) @Max(100) limit?: number;
  @IsOptional() @IsString() @MaxLength(400) cursor?: string;
}

/** POST /v1/platform/companies (SPEC S26): the tenant, its hse_core entitlement and the superadmin invitation in one call. */
export class ProvisionCompanyDto {
  @IsString() @MinLength(1) @MaxLength(200) name!: string;
  @IsOptional() @IsString() @MaxLength(200) nameAr?: string;
  /** SPEC S26: the code is upper-cased and trimmed before it is checked, so `nsm-01` is the same code as `NSM-01`. */
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toUpperCase() : value))
  @IsString() @Matches(TENANT_CODE, { message: 'code must look like NSM-01' })
  code!: string;
  @IsOptional() @IsString() @MaxLength(120) industry?: string;
  @IsOptional() @IsString() @MaxLength(120) region?: string;
  @IsString() @MinLength(1) @MaxLength(200) superadminName!: string;
  @IsEmail() superadminEmail!: string;
}

export class UpdateCompanyDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(200) name?: string;
  @IsOptional() @IsString() @MaxLength(200) nameAr?: string;
  @IsOptional() @IsString() @MaxLength(120) industry?: string;
  @IsOptional() @IsString() @MaxLength(120) region?: string;
  @IsOptional() @IsBoolean() profileComplete?: boolean;
}

export class CompanyStatusDto {
  @IsIn([...COMPANY_STATUSES]) status!: (typeof COMPANY_STATUSES)[number];
  /** CONTRACT §3.1: a status change without a reason is 400 reason_required. */
  @IsString() @MinLength(3) @MaxLength(1000) reason!: string;
}

export class EntitlementPatchDto {
  @IsOptional() @IsIn([...ENTITLEMENT_STATES]) state?: (typeof ENTITLEMENT_STATES)[number];
  @IsOptional() @AsciiInt() @IsInt() @Min(1) @Max(3650) durationDays?: number;
  @IsOptional() @AsciiDate() @Matches(DATE_ONLY, { message: 'expiresDate must be YYYY-MM-DD' }) expiresDate?: string;
}

export class ExceptionDto {
  /** Either the membership id or the person's email; exactly one, checked in the service before the database. */
  @IsOptional() @IsUUID() targetPersonId?: string;
  @IsOptional() @IsEmail() @MaxLength(320) targetEmail?: string;
  @IsString() @MinLength(1) @MaxLength(200) capabilityName!: string;
  @IsString() @MinLength(10) @MaxLength(2000) rationale!: string;
  @AsciiDate() @Matches(DATE_ONLY, { message: 'expiresDate must be YYYY-MM-DD' }) expiresDate!: string;
}

export class AddOperatorDto {
  @IsString() @MinLength(1) @MaxLength(200) name!: string;
  @IsEmail() email!: string;
}

export class OperatorStatusDto {
  @IsIn([...OPERATOR_STATUSES]) status!: (typeof OPERATOR_STATUSES)[number];
}

export class ListInvitationsQuery {
  @IsOptional() @IsIn([...PLATFORM_INVITATION_STATUSES, 'accepted', 'expired']) status?: string;
}

export class IssueInvitationDto {
  @IsString() @MinLength(1) @MaxLength(200) recipientName!: string;
  @IsEmail() email!: string;
  @IsUUID() companyId!: string;
  @IsIn([...PLATFORM_ROLE_SCOPES]) roleScope!: (typeof PLATFORM_ROLE_SCOPES)[number];
}

export class PlatformInvitationStatusDto {
  @IsIn([...PLATFORM_INVITATION_STATUSES]) status!: (typeof PLATFORM_INVITATION_STATUSES)[number];
  /** Required with the email form of the route: an address is only unique inside one company. */
  @IsOptional() @IsUUID() companyId?: string;
}

/** The optional ISO date the contract uses where a timestamp is allowed. */
export class DateRangeQuery {
  @IsOptional() @IsISO8601() from?: string;
  @IsOptional() @IsISO8601() to?: string;
}
