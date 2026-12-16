import { Injectable, Logger } from '@nestjs/common';
import { apiError } from '../common/api-error';
import { mapDbError } from '../common/db-errors';
import { keysetFilter, listBody, nextCursor, PageRequest, pageRequest } from '../common/keyset';
import { field, pick } from '../common/row';
import { PostgrestService } from '../supabase/postgrest.service';
import { rpcId } from '../common/rpc-result';
import { CreateSiteDto, ListSitesQuery, UpdateSiteDto } from '../structure/dto';

/** CONTRACT.md §4.1 site shape. */
export interface SiteDto {
  id: string | null;
  companyId: string | null;
  code: string | null;
  name: string | null;
  nameAr: string | null;
  location: string | null;
  locationAr: string | null;
  siteLeadName: string | null;
  status: string | null;
  orgUnitIds: string[];
}

export const SITES_PROFILE = 'api';

export function siteDto(row: Record<string, unknown>): SiteDto {
  const ids = pick<string[]>(row, 'org_unit_ids', 'orgUnitIds');
  return {
    id: field(row, 'id'),
    companyId: field(row, 'workspaceId', 'workspace_id', 'tenant_id', 'companyId'),
    code: field(row, 'code'),
    name: field(row, 'name'),
    nameAr: field(row, 'name_ar', 'nameAr'),
    location: field(row, 'location'),
    locationAr: field(row, 'location_ar', 'locationAr'),
    siteLeadName: field(row, 'site_lead_name', 'siteLeadName'),
    status: field(row, 'status'),
    orgUnitIds: Array.isArray(ids) ? ids : [],
  };
}

/**
 * The site register of one company. Reads go through api.v_sites with the caller's own token, so the row-level policy
 * decides what comes back; writes are the api.* functions of SCHEMA.md §3, the only path into core from a client token.
 */
@Injectable()
export class SitesService {
  private readonly logger = new Logger(SitesService.name);
  constructor(private readonly postgrest: PostgrestService) {}

  async list(accessToken: string, tenantId: string, q: ListSitesQuery = {}): Promise<{ items: SiteDto[]; nextCursor: string | null }> {
    const page: PageRequest = pageRequest(q.limit, q.cursor);
    const query: Record<string, string> = {
      workspaceId: `eq.${tenantId}`,
      select: '*',
      order: 'name.asc,id.asc',
      limit: String(page.limit),
      ...keysetFilter('name', page.cursor, 'asc'),
    };
    if (q.status) query.status = `eq.${q.status}`;
    const text = q.q?.trim();
    if (text) {
      const like = `*${text.replace(/[*,()"]/g, '')}*`;
      query.or = `(name.ilike.${like},code.ilike.${like},location.ilike.${like})`;
    }
    const rows = await this.run(this.postgrest.select<Record<string, unknown>[]>('v_sites', query, accessToken, SITES_PROFILE));
    const items = (Array.isArray(rows) ? rows : []).map(siteDto);
    return listBody(items, nextCursor(Array.isArray(rows) ? rows : [], page, 'name'));
  }

  async get(accessToken: string, tenantId: string, id: string): Promise<SiteDto> {
    const rows = await this.run(
      this.postgrest.select<Record<string, unknown>[]>('v_sites', { workspaceId: `eq.${tenantId}`, id: `eq.${id}`, select: '*', limit: '1' }, accessToken, SITES_PROFILE),
    );
    const row = rows[0];
    if (!row) throw apiError('not_found');
    return siteDto(row);
  }

  async create(accessToken: string, tenantId: string, d: CreateSiteDto): Promise<SiteDto> {
    const created = await this.run(
      this.postgrest.rpcSingle<unknown>('site_create', {
        p_tenant_id: tenantId,
        p_name: d.name.trim(),
        p_name_ar: d.nameAr?.trim() || d.name.trim(),
        p_code: d.code.trim().toUpperCase(),
        p_location: d.location?.trim() || null,
        p_location_ar: d.locationAr?.trim() || d.location?.trim() || null,
        p_site_lead_name: d.siteLeadName?.trim() || null,
        p_status: d.status ?? 'active',
      }, accessToken),
    );
    const id = rpcId(created);
    if (!id) throw apiError('database_error');
    return this.get(accessToken, tenantId, id);
  }

  async update(accessToken: string, tenantId: string, id: string, d: UpdateSiteDto): Promise<SiteDto> {
    await this.run(
      this.postgrest.rpcSingle<null>('site_update', {
        p_tenant_id: tenantId,
        p_site_id: id,
        p_name: d.name?.trim() ?? null,
        p_name_ar: d.nameAr?.trim() ?? null,
        p_code: d.code?.trim().toUpperCase() ?? null,
        p_location: d.location?.trim() ?? null,
        p_location_ar: d.locationAr?.trim() ?? null,
        p_site_lead_name: d.siteLeadName?.trim() ?? null,
        p_status: d.status ?? null,
      }, accessToken),
    );
    return this.get(accessToken, tenantId, id);
  }

  private async run<T>(p: Promise<T>): Promise<T> {
    try {
      return await p;
    } catch (e) {
      throw mapDbError(e, this.logger);
    }
  }
}
