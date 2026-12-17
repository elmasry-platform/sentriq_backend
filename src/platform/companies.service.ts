import { Injectable, Logger } from '@nestjs/common';
import { apiError } from '../common/api-error';
import { mapDbError } from '../common/db-errors';
import { field, pick } from '../common/row';
import { PostgrestService } from '../supabase/postgrest.service';
import { CompanyStatusDto, EntitlementPatchDto, ExceptionDto, ListCompaniesQuery, ProvisionCompanyDto, UpdateCompanyDto } from './dto';
import { idOrModuleKey } from './identifier';

export interface CompanyDto {
  id: string | null;
  code: string | null;
  name: string | null;
  nameAr: string | null;
  legalName: string | null;
  registrationNumber: string | null;
  industry: string | null;
  industryAr: string | null;
  region: string | null;
  regionAr: string | null;
  timezone: string | null;
  activeSince: string | null;
  status: string | null;
  primarySuperadminEmail: string | null;
  profileComplete: boolean;
  activeModuleCount: number;
}

export interface EntitlementDto {
  id: string | null;
  moduleKey: string | null;
  name: string | null;
  nameAr: string | null;
  state: string | null;
  durationDays: number | null;
  grantedDate: string | null;
  expiresDate: string | null;
}

export interface ExceptionDtoOut {
  id: string | null;
  targetPersonId: string | null;
  targetPersonName: string | null;
  capabilityName: string | null;
  capabilityNameAr: string | null;
  rationale: string | null;
  expiresDate: string | null;
  configuredBy: string | null;
  active: boolean;
}

/** The views and functions this module reads and calls; the database PR must create them with these names (see the report). */

export function companyDto(row: Record<string, unknown>): CompanyDto {
  return {
    id: field(row, 'id'),
    code: field(row, 'code'),
    name: field(row, 'name'),
    nameAr: field(row, 'name_ar', 'nameAr'),
    legalName: field(row, 'legal_name', 'legalName'),
    registrationNumber: field(row, 'registration_number', 'registrationNumber'),
    industry: field(row, 'industry', 'industry_label'),
    industryAr: field(row, 'industry_ar', 'industryAr'),
    region: field(row, 'region'),
    regionAr: field(row, 'region_ar', 'regionAr'),
    timezone: field(row, 'timezone'),
    activeSince: field(row, 'active_since', 'activeSince'),
    status: field(row, 'status'),
    primarySuperadminEmail: field(row, 'primary_superadmin_email', 'primarySuperadminEmail'),
    profileComplete: pick<boolean>(row, 'profile_complete', 'profileComplete') === true,
    activeModuleCount: Number(pick<number>(row, 'active_module_count', 'activeModuleCount') ?? 0),
  };
}

export function entitlementDto(row: Record<string, unknown>): EntitlementDto {
  const duration = pick<number>(row, 'duration_days', 'durationDays');
  return {
    id: field(row, 'id'),
    moduleKey: field(row, 'module_key', 'moduleKey'),
    name: field(row, 'name'),
    // The module's Arabic name from core.modules.label_ar; moduleKey stays the identifier.
    nameAr: field(row, 'name_ar', 'nameAr'),
    state: field(row, 'state'),
    durationDays: duration === undefined ? null : Number(duration),
    grantedDate: field(row, 'granted_date', 'grantedDate'),
    expiresDate: field(row, 'expires_date', 'expiresDate'),
  };
}

export function exceptionDto(row: Record<string, unknown>): ExceptionDtoOut {
  return {
    id: field(row, 'id'),
    targetPersonId: field(row, 'target_person_id', 'targetPersonId'),
    targetPersonName: field(row, 'target_person_name', 'targetPersonName'),
    capabilityName: field(row, 'capability_name', 'capabilityName'),
    // The catalogue's Arabic name; capabilityName stays the key, which is the identifier the exception names.
    capabilityNameAr: field(row, 'capability_name_ar', 'capabilityNameAr'),
    rationale: field(row, 'rationale'),
    expiresDate: field(row, 'expires_date', 'expiresDate'),
    configuredBy: field(row, 'configured_by', 'configuredBy'),
    active: pick<boolean>(row, 'active') === true,
  };
}

/** Every creating platform call needs the caller's Idempotency-Key (CONTRACT §0); it travels as p_client_request_id. */
export function requireIdempotencyKey(raw: string | undefined): string {
  const value = (raw ?? '').trim();
  if (!/^[A-Za-z0-9._-]{8,128}$/.test(value)) {
    throw apiError('validation_failed', { fields: [{ field: 'Idempotency-Key', constraints: ['required, 8 to 128 characters of A-Z a-z 0-9 . _ -'] }] });
  }
  return value;
}

@Injectable()
export class PlatformCompaniesService {
  private readonly logger = new Logger(PlatformCompaniesService.name);
  constructor(private readonly pg: PostgrestService) {}

  /**
   * The tenant table is closed to platform operators on purpose: core.tenants carries the audit-boundary policy
   * USING (NOT private.is_platform_operator()), so the invoker-side view answers nothing for the operator it is meant
   * for. The portfolio is therefore read through api.platform_list_companies, which is the platform path for it, runs
   * as definer and writes its own audit row for the read.
   *
   * The page size is the RPC's own bound (1 to 100) and the status and search filters are applied to the returned
   * page, because the RPC pages by offset. nextCursor stays null until the RPC grows a keyset cursor.
   */
  async list(accessToken: string, q: ListCompaniesQuery): Promise<{ items: CompanyDto[]; nextCursor: string | null }> {
    const limit = Math.min(Math.max(q.limit ?? 100, 1), 100);
    const raw = await this.run(
      this.pg.rpc<{ rows?: Record<string, unknown>[] } | null>('platform_list_companies', { p_limit: limit, p_offset: 0 }, accessToken),
    );
    const rows = Array.isArray(raw?.rows) ? (raw as { rows: Record<string, unknown>[] }).rows : [];
    const status = q.status;
    const text = q.q?.trim().toLowerCase();
    const items = rows
      .filter((row) => {
        if (status && row.status !== status) return false;
        if (!text) return true;
        return String(row.name ?? '').toLowerCase().includes(text) || String(row.code ?? '').toLowerCase().includes(text);
      })
      .map(companyDto);
    return { items, nextCursor: null };
  }

  async get(accessToken: string, id: string): Promise<CompanyDto & { entitlements: EntitlementDto[]; exceptions: ExceptionDtoOut[] }> {
    const company = await this.one(accessToken, id);
    const [entitlements, exceptions] = await Promise.all([this.entitlements(accessToken, id), this.exceptions(accessToken, id)]);
    return { ...company, entitlements, exceptions };
  }

  async provision(accessToken: string, d: ProvisionCompanyDto, idempotencyKey: string): Promise<{ id: string; code: string; entitlementId: string; invitationId: string; grantId: string | null }> {
    const result = await this.run(
      this.pg.rpcSingle<Record<string, unknown> | Record<string, unknown>[]>('platform_company_provision', {
        p_name: d.name.trim(),
        p_name_ar: d.nameAr?.trim() || d.name.trim(),
        p_code: d.code.trim().toUpperCase(),
        p_industry: d.industry?.trim() || null,
        p_region: d.region?.trim() || null,
        p_superadmin_name: d.superadminName.trim(),
        p_superadmin_email: d.superadminEmail.trim().toLowerCase(),
        p_client_request_id: idempotencyKey,
      }, accessToken),
    );
    const row = (Array.isArray(result) ? result[0] : result) as Record<string, unknown> | null;
    return {
      id: field(row, 'id') as string,
      code: field(row, 'code') as string,
      entitlementId: field(row, 'entitlement_id', 'entitlementId') as string,
      invitationId: field(row, 'invitation_id', 'invitationId') as string,
      // The HSE grant the authorization model reads (core.entitlement_grants on 'hse'), written in the same transaction
      // as the plan row the screens show. Null only for a company provisioned before that fix.
      grantId: field(row, 'grant_id', 'grantId') as string | null,
    };
  }

  async update(accessToken: string, id: string, d: UpdateCompanyDto): Promise<CompanyDto> {
    await this.run(
      this.pg.rpcSingle<null>('platform_company_update', {
        p_tenant: id,
        p_name: d.name?.trim() ?? null,
        p_name_ar: d.nameAr?.trim() ?? null,
        p_industry: d.industry?.trim() ?? null,
        p_region: d.region?.trim() ?? null,
        p_profile_complete: d.profileComplete ?? null,
      }, accessToken),
    );
    return this.one(accessToken, id);
  }

  async setStatus(accessToken: string, id: string, d: CompanyStatusDto): Promise<CompanyDto> {
    await this.run(
      this.pg.rpcSingle<null>('platform_company_status', {
        p_tenant: id,
        p_status: d.status,
        p_reason: d.reason.trim(),
      }, accessToken),
    );
    return this.one(accessToken, id);
  }

  async entitlements(accessToken: string, companyId: string): Promise<EntitlementDto[]> {
    const rows = await this.run(
      this.pg.select<Record<string, unknown>[]>('v_company_entitlements', { tenant_id: `eq.${companyId}`, select: '*', order: 'module_key.asc' }, accessToken),
    );
    return rows.map(entitlementDto);
  }

  /**
   * SPEC S27. The path segment is the entitlement id OR the module key the module screen shows (`hse`, `hazards_risk`,
   * ...), never both: the database refuses a call that carries two forms or none. Turning a module on also writes the
   * access grant the authorization model reads, and turning it off suspends it; the plan row alone grants nothing.
   */
  async patchEntitlement(accessToken: string, companyId: string, entitlementRef: string, d: EntitlementPatchDto): Promise<EntitlementDto> {
    if (d.state === undefined && d.durationDays === undefined && d.expiresDate === undefined) throw apiError('validation_failed');
    const { id, moduleKey } = idOrModuleKey(entitlementRef, 'entitlementId');
    const patched = await this.run(
      this.pg.rpcSingle<Record<string, unknown> | null>('platform_entitlement_patch', {
        p_tenant: companyId,
        p_entitlement: id,
        p_state: d.state ?? null,
        p_duration_days: d.durationDays ?? null,
        p_expires_date: d.expiresDate ?? null,
        p_module_key: moduleKey,
      }, accessToken),
    );
    const entitlementId = field(patched, 'id') ?? id;
    if (!entitlementId) throw apiError('not_found');
    const rows = await this.run(
      this.pg.select<Record<string, unknown>[]>('v_company_entitlements', { id: `eq.${entitlementId}`, select: '*', limit: '1' }, accessToken),
    );
    const row = rows[0];
    if (!row) throw apiError('not_found');
    return entitlementDto(row);
  }

  async exceptions(accessToken: string, companyId: string): Promise<ExceptionDtoOut[]> {
    const rows = await this.run(
      this.pg.select<Record<string, unknown>[]>('v_superadmin_exceptions', { tenant_id: `eq.${companyId}`, select: '*', order: 'expires_date.asc' }, accessToken),
    );
    return rows.map(exceptionDto);
  }

  /**
   * SPEC S27. The person is named by membership id or by email, exactly one of the two. An email is resolved inside this
   * company only, so an address from another company is `person_not_found` rather than silently targeted, and an address
   * two active members share is `ambiguous_person` instead of a guess.
   */
  async createException(accessToken: string, companyId: string, d: ExceptionDto): Promise<ExceptionDtoOut> {
    const today = new Date().toISOString().slice(0, 10);
    if (d.expiresDate <= today) throw apiError('expiry_in_past');
    const byId = typeof d.targetPersonId === 'string' && d.targetPersonId.length > 0;
    const byEmail = typeof d.targetEmail === 'string' && d.targetEmail.trim().length > 0;
    if (byId === byEmail) {
      throw apiError('validation_failed', { fields: [{ field: 'targetPersonId', constraints: ['give exactly one of targetPersonId or targetEmail'] }] });
    }
    const created = await this.run(
      this.pg.rpcSingle<Record<string, unknown> | string>('platform_exception_create', {
        p_tenant: companyId,
        p_target_person: byId ? d.targetPersonId : null,
        p_capability_name: d.capabilityName.trim(),
        p_rationale: d.rationale.trim(),
        p_expires_date: d.expiresDate,
        p_target_email: byEmail ? d.targetEmail?.trim().toLowerCase() : null,
      }, accessToken),
    );
    const id = typeof created === 'string' ? created : field(created, 'id');
    const rows = await this.run(
      this.pg.select<Record<string, unknown>[]>('v_superadmin_exceptions', { id: `eq.${id}`, select: '*', limit: '1' }, accessToken),
    );
    const row = rows[0];
    if (!row) throw apiError('not_found');
    return exceptionDto(row);
  }

  private async one(accessToken: string, id: string): Promise<CompanyDto> {
    const rows = await this.run(
      this.pg.select<Record<string, unknown>[]>('v_platform_companies', { id: `eq.${id}`, select: '*', limit: '1' }, accessToken),
    );
    const row = rows[0];
    // A company that does not exist and one the caller may not see answer the same way, on purpose.
    if (!row) throw apiError('company_not_found');
    return companyDto(row);
  }

  private async run<T>(p: Promise<T>): Promise<T> {
    try {
      return await p;
    } catch (e) {
      throw mapDbError(e, this.logger);
    }
  }
}
