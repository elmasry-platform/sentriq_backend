import { Injectable, Logger } from '@nestjs/common';
import { apiError } from '../common/api-error';
import { clientRequestId } from '../common/client-request-id';
import { mapDbError } from '../common/db-errors';
import { listBody, nextCursor, PageRequest, pageRequest } from '../common/keyset';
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
   * The register is read through api.platform_list_companies, not the `v_platform_companies` view. That view reads
   * core.tenants as the caller, and core.tenants carries `platform_company_read_audit_boundary USING (NOT
   * private.is_platform_operator())`, so a platform operator was answered zero companies: the platform register was
   * empty and the invite dialog had nothing to choose. The RPC is the definer path the same data was meant to reach.
   *
   * The filters and the keyset page are applied here, over the whole register, because the function pages by offset
   * only. A platform register is tens of rows, not thousands.
   */
  async list(accessToken: string, q: ListCompaniesQuery): Promise<{ items: CompanyDto[]; nextCursor: string | null }> {
    const page: PageRequest = pageRequest(q.limit, q.cursor);
    let rows = await this.companyRows(accessToken);
    if (q.status) rows = rows.filter((row) => field(row, 'status') === q.status);
    const text = q.q?.trim().toLowerCase();
    if (text) {
      rows = rows.filter(
        (row) =>
          String(field(row, 'name') ?? '').toLowerCase().includes(text) ||
          String(field(row, 'code') ?? '').toLowerCase().includes(text),
      );
    }
    if (page.cursor) {
      const { value, id } = page.cursor;
      rows = rows.filter((row) => {
        const name = String(field(row, 'name') ?? '');
        if (name !== value) return name > value;
        return String(field(row, 'id') ?? '') > id;
      });
    }
    const slice = rows.slice(0, page.limit);
    return listBody(slice.map(companyDto), nextCursor(slice, page, 'name'));
  }

  /** Every page of api.platform_list_companies, ordered by name then id as the register has always been. */
  private async companyRows(accessToken: string): Promise<Record<string, unknown>[]> {
    const out: Record<string, unknown>[] = [];
    for (let offset = 0; offset < 5000; offset += 100) {
      const result = await this.run(
        this.pg.rpcSingle<Record<string, unknown> | Record<string, unknown>[]>('platform_list_companies', { p_limit: 100, p_offset: offset }, accessToken),
      );
      const rows = Array.isArray(result) ? result : ((result?.rows as Record<string, unknown>[] | undefined) ?? []);
      out.push(...rows);
      if (rows.length < 100) break;
    }
    return out;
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
        p_client_request_id: clientRequestId(idempotencyKey),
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

  /**
   * SPEC S27: the owner's read-only entry into a company. api.platform_enter_company answers the company it entered
   * and records the entry in audit.events under action_key platform.company.enter; it raises capability_denied for
   * any caller who is not the platform owner, so there is no second rule to keep in step here.
   */
  async enterCompany(
    accessToken: string,
    companyId: string,
  ): Promise<{ tenantId: string; name: string; code: string; access: string; enteredAt: string }> {
    const row = await this.run(
      this.pg.rpcSingle<Record<string, unknown> | null>('platform_enter_company', { p_tenant: companyId }, accessToken),
    );
    if (!row) throw apiError('not_found');
    return {
      tenantId: field(row, 'tenantId', 'tenant_id') as string,
      name: field(row, 'name') as string,
      code: field(row, 'code') as string,
      access: field(row, 'access') as string,
      enteredAt: field(row, 'enteredAt', 'entered_at') as string,
    };
  }

  /** Platform operators read through the dedicated definer view; the tenant view intentionally hides these rows. */
  async entitlements(accessToken: string, companyId: string): Promise<EntitlementDto[]> {
    const rows = await this.run(
      this.pg.select<Record<string, unknown>[]>('v_platform_company_entitlements', { tenant_id: `eq.${companyId}`, select: '*', order: 'module_key.asc' }, accessToken),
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
      this.pg.select<Record<string, unknown>[]>('v_platform_company_entitlements', { id: `eq.${entitlementId}`, select: '*', limit: '1' }, accessToken),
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
    const rows = await this.companyRows(accessToken);
    const row = rows.find((candidate) => field(candidate, 'id') === id);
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
