import { AsciiDate, AsciiInt } from '../common/ascii-digits';
import { IsArray, IsBoolean, IsEmail, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { DATE_ONLY } from '../platform/dto';

/** SPEC §4.4/§S03: two site states; SPEC §S06: six locked engagement types. */
export const SITE_STATUSES = ['active', 'commissioning'] as const;
export const PERSON_STATUSES = ['active', 'suspended'] as const;
export const ENGAGEMENT_TYPES = ['direct_employee', 'contractor_worker', 'temporary_worker', 'consultant', 'intern', 'seconded'] as const;
export const MEMBERSHIP_ROLES = ['company_superadmin', 'company_admin', 'hse_reviewer', 'supervisor', 'inspector', 'worker'] as const;
export const REMEDIATION_FILTERS = ['missing_contractor', 'missing_supervisor'] as const;
export const ENGAGEMENT_STATUSES = ['active', 'ended'] as const;

export class ListSitesQuery {
  /** The pre-journey spelling of the same tenant (CONTRACT §0 carries it in X-Tenant-Id; both are accepted, never two different ones). */
  @IsOptional() @IsString() @MaxLength(40) tenantId?: string;
  @IsOptional() @IsString() @MaxLength(200) q?: string;
  @IsOptional() @IsIn([...SITE_STATUSES]) status?: (typeof SITE_STATUSES)[number];
  @IsOptional() @AsciiInt() @IsInt() @Min(1) @Max(100) limit?: number;
  @IsOptional() @IsString() @MaxLength(400) cursor?: string;
}

export class CreateSiteDto {
  @IsString() @MinLength(1) @MaxLength(200) name!: string;
  @IsOptional() @IsString() @MaxLength(200) nameAr?: string;
  @IsString() @MinLength(1) @MaxLength(40) code!: string;
  @IsOptional() @IsString() @MaxLength(200) location?: string;
  @IsOptional() @IsString() @MaxLength(200) locationAr?: string;
  @IsOptional() @IsString() @MaxLength(200) siteLeadName?: string;
  @IsOptional() @IsIn([...SITE_STATUSES]) status?: (typeof SITE_STATUSES)[number];
}

export class UpdateSiteDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(200) name?: string;
  @IsOptional() @IsString() @MaxLength(200) nameAr?: string;
  @IsOptional() @IsString() @MinLength(1) @MaxLength(40) code?: string;
  @IsOptional() @IsString() @MaxLength(200) location?: string;
  @IsOptional() @IsString() @MaxLength(200) locationAr?: string;
  @IsOptional() @IsString() @MaxLength(200) siteLeadName?: string;
  @IsOptional() @IsIn([...SITE_STATUSES]) status?: (typeof SITE_STATUSES)[number];
}

export class ListOrgUnitsQuery {
  /** The pre-journey spelling of the same tenant (CONTRACT §0 carries it in X-Tenant-Id; both are accepted, never two different ones). */
  @IsOptional() @IsString() @MaxLength(40) tenantId?: string;
  @IsOptional() @IsString() @MaxLength(200) q?: string;
  @IsOptional() @AsciiInt() @IsInt() @Min(1) @Max(100) limit?: number;
  @IsOptional() @IsString() @MaxLength(400) cursor?: string;
}

export class CreateOrgUnitDto {
  @IsString() @MinLength(1) @MaxLength(40) code!: string;
  @IsString() @MinLength(1) @MaxLength(200) name!: string;
  @IsOptional() @IsString() @MaxLength(200) nameAr?: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsOptional() @IsString() @MaxLength(500) descriptionAr?: string;
  @IsOptional() @IsArray() @IsUUID('all', { each: true }) linkedSiteIds?: string[];
}

export class UpdateOrgUnitDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(40) code?: string;
  @IsOptional() @IsString() @MinLength(1) @MaxLength(200) name?: string;
  @IsOptional() @IsString() @MaxLength(200) nameAr?: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsOptional() @IsString() @MaxLength(500) descriptionAr?: string;
  @IsOptional() @IsArray() @IsUUID('all', { each: true }) linkedSiteIds?: string[];
}

export class OrgUnitSitesDto {
  @IsArray() @IsUUID('all', { each: true }) siteIds!: string[];
}

export class ListPeopleQuery {
  /** The pre-journey spelling of the same tenant (CONTRACT §0 carries it in X-Tenant-Id; both are accepted, never two different ones). */
  @IsOptional() @IsString() @MaxLength(40) tenantId?: string;
  @IsOptional() @IsString() @MaxLength(200) q?: string;
  @IsOptional() @IsIn([...PERSON_STATUSES]) status?: (typeof PERSON_STATUSES)[number];
  @IsOptional() @IsUUID() siteId?: string;
  @IsOptional() @IsIn([...MEMBERSHIP_ROLES]) role?: (typeof MEMBERSHIP_ROLES)[number];
  @IsOptional() @AsciiInt() @IsInt() @Min(1) @Max(100) limit?: number;
  @IsOptional() @IsString() @MaxLength(400) cursor?: string;
}

export class CreatePersonDto {
  @IsOptional() @IsString() @MaxLength(40) badgeCode?: string;
  @IsString() @MinLength(1) @MaxLength(200) name!: string;
  @IsOptional() @IsString() @MaxLength(200) nameAr?: string;
  @IsEmail() email!: string;
  @IsOptional() @IsString() @MaxLength(200) jobTitle?: string;
  @IsOptional() @IsString() @MaxLength(200) jobTitleAr?: string;
  @IsIn([...MEMBERSHIP_ROLES]) membershipRole!: (typeof MEMBERSHIP_ROLES)[number];
  @IsOptional() @IsUUID() primarySiteId?: string;
}

export class PersonStatusDto {
  @IsIn([...PERSON_STATUSES]) status!: (typeof PERSON_STATUSES)[number];
}

export class ListEngagementsQuery {
  /** The pre-journey spelling of the same tenant (CONTRACT §0 carries it in X-Tenant-Id; both are accepted, never two different ones). */
  @IsOptional() @IsString() @MaxLength(40) tenantId?: string;
  @IsOptional() @IsUUID() personId?: string;
  @IsOptional() @IsUUID() siteId?: string;
  @IsOptional() @IsUUID() orgUnitId?: string;
  @IsOptional() @IsIn([...ENGAGEMENT_TYPES]) type?: (typeof ENGAGEMENT_TYPES)[number];
  @IsOptional() @IsIn([...ENGAGEMENT_STATUSES]) status?: (typeof ENGAGEMENT_STATUSES)[number];
  @IsOptional() @IsIn([...REMEDIATION_FILTERS]) remediation?: (typeof REMEDIATION_FILTERS)[number];
  @IsOptional() @AsciiInt() @IsInt() @Min(1) @Max(100) limit?: number;
  @IsOptional() @IsString() @MaxLength(400) cursor?: string;
}

export class CreateEngagementDto {
  @IsUUID() personId!: string;
  @IsIn([...ENGAGEMENT_TYPES]) type!: (typeof ENGAGEMENT_TYPES)[number];
  @IsOptional() @IsBoolean() isPrimary?: boolean;
  @IsUUID() siteId!: string;
  @IsUUID() orgUnitId!: string;
  @IsOptional() @IsString() @MaxLength(200) contractorCompany?: string;
  @IsOptional() @IsBoolean() requiresInternalSupervisor?: boolean;
  @IsOptional() @IsUUID() internalSupervisorId?: string;
  @AsciiDate() @Matches(DATE_ONLY, { message: 'startDate must be YYYY-MM-DD' }) startDate!: string;
  @IsOptional() @AsciiDate() @Matches(DATE_ONLY, { message: 'endDate must be YYYY-MM-DD' }) endDate?: string;
}

export class UpdateEngagementDto {
  @IsOptional() @IsIn([...ENGAGEMENT_TYPES]) type?: (typeof ENGAGEMENT_TYPES)[number];
  @IsOptional() @IsBoolean() isPrimary?: boolean;
  @IsOptional() @IsUUID() siteId?: string;
  @IsOptional() @IsUUID() orgUnitId?: string;
  @IsOptional() @IsString() @MaxLength(200) contractorCompany?: string;
  @IsOptional() @IsBoolean() requiresInternalSupervisor?: boolean;
  @IsOptional() @IsUUID() internalSupervisorId?: string;
  @IsOptional() @AsciiDate() @Matches(DATE_ONLY, { message: 'startDate must be YYYY-MM-DD' }) startDate?: string;
  @IsOptional() @AsciiDate() @Matches(DATE_ONLY, { message: 'endDate must be YYYY-MM-DD' }) endDate?: string;
  @IsOptional() @IsIn([...ENGAGEMENT_STATUSES]) status?: (typeof ENGAGEMENT_STATUSES)[number];
  /** The revision the caller read (CONTRACT §0 concurrency). */
  @IsOptional() @AsciiInt() @IsInt() @Min(1) revision?: number;
}

export class SupervisorNoteDto {
  @IsString() @MinLength(1) @MaxLength(2000) text!: string;
}
