import { Injectable, Logger } from '@nestjs/common';
import { apiError } from '../common/api-error';
import { mapDbError } from '../common/db-errors';
import { keysetFilter, listBody, nextCursor, pageRequest } from '../common/keyset';
import { field, pick } from '../common/row';
import { PostgrestService } from '../supabase/postgrest.service';
import { rpcId, rpcIdList } from '../common/rpc-result';
import { CreateOrgUnitDto, ListOrgUnitsQuery, OrgUnitSitesDto, UpdateOrgUnitDto } from './dto';

export interface OrgUnitDto {
  id: string | null;
  companyId: string | null;
  code: string | null;
  name: string | null;
  nameAr: string | null;
  description: string | null;
  descriptionAr: string | null;
  siteIds: string[];
}


export function orgUnitDto(row: Record<string, unknown>): OrgUnitDto {
  const ids = pick<string[]>(row, 'site_ids', 'siteIds');
  return {
    id: field(row, 'id'),
    companyId: field(row, 'workspaceId', 'workspace_id', 'tenant_id', 'companyId'),
    code: field(row, 'code'),
    name: field(row, 'name'),
    nameAr: field(row, 'name_ar', 'nameAr'),
    description: field(row, 'description'),
    descriptionAr: field(row, 'description_ar', 'descriptionAr'),
    siteIds: Array.isArray(ids) ? ids : [],
  };
}

/** CONTRACT.md §4.1: units and the explicit many-to-many Site ↔ Org Unit link (SPEC S04). Removing a link never deletes either side. */
@Injectable()
export class OrgUnitsService {
  private readonly logger = new Logger(OrgUnitsService.name);
  constructor(private readonly pg: PostgrestService) {}

  async list(accessToken: string, tenantId: string, q: ListOrgUnitsQuery) {
    const page = pageRequest(q.limit, q.cursor);
    const query: Record<string, string> = {
      workspaceId: `eq.${tenantId}`,
      select: '*',
      order: 'name.asc,id.asc',
      limit: String(page.limit),
      ...keysetFilter('name', page.cursor, 'asc'),
    };
    const text = q.q?.trim();
    if (text) {
      const like = `*${text.replace(/[*,()"]/g, '')}*`;
      query.or = `(name.ilike.${like},code.ilike.${like})`;
    }
    const rows = await this.run(this.pg.select<Record<string, unknown>[]>('v_org_units', query, accessToken));
    return listBody(rows.map(orgUnitDto), nextCursor(rows, page, 'name'));
  }

  async get(accessToken: string, tenantId: string, id: string): Promise<OrgUnitDto> {
    const rows = await this.run(this.pg.select<Record<string, unknown>[]>('v_org_units', { workspaceId: `eq.${tenantId}`, id: `eq.${id}`, select: '*', limit: '1' }, accessToken));
    const row = rows[0];
    if (!row) throw apiError('not_found');
    return orgUnitDto(row);
  }

  async create(accessToken: string, tenantId: string, d: CreateOrgUnitDto): Promise<OrgUnitDto> {
    const created = await this.run(
      this.pg.rpcSingle<unknown>('org_unit_create', {
        p_tenant_id: tenantId,
        p_code: d.code.trim().toUpperCase(),
        p_name: d.name.trim(),
        p_name_ar: d.nameAr?.trim() || d.name.trim(),
        p_description: d.description?.trim() || null,
        p_description_ar: d.descriptionAr?.trim() || d.description?.trim() || null,
        p_site_ids: d.linkedSiteIds ?? [],
      }, accessToken),
    );
    const id = rpcId(created);
    if (!id) throw apiError('database_error');
    return this.get(accessToken, tenantId, id);
  }

  async update(accessToken: string, tenantId: string, id: string, d: UpdateOrgUnitDto): Promise<OrgUnitDto> {
    await this.run(
      this.pg.rpcSingle<null>('org_unit_update', {
        p_tenant_id: tenantId,
        p_org_unit_id: id,
        p_code: d.code?.trim().toUpperCase() ?? null,
        p_name: d.name?.trim() ?? null,
        p_name_ar: d.nameAr?.trim() ?? null,
        p_description: d.description?.trim() ?? null,
        p_description_ar: d.descriptionAr?.trim() ?? null,
        p_site_ids: d.linkedSiteIds ?? null,
      }, accessToken),
    );
    return this.get(accessToken, tenantId, id);
  }

  /** PUT /v1/org-units/{id}/sites replaces the link set in one transaction (SPEC S04 setOrgUnitSites). */
  async setSites(accessToken: string, tenantId: string, id: string, d: OrgUnitSitesDto): Promise<{ siteIds: string[] }> {
    const result = await this.run(
      this.pg.rpcSingle<unknown>('org_unit_set_sites', { p_tenant_id: tenantId, p_org_unit_id: id, p_site_ids: d.siteIds }, accessToken),
    );
    const siteIds = rpcIdList(result, 'siteIds') ?? (await this.get(accessToken, tenantId, id)).siteIds;
    return { siteIds };
  }

  private async run<T>(p: Promise<T>): Promise<T> {
    try {
      return await p;
    } catch (e) {
      throw mapDbError(e, this.logger);
    }
  }
}
