import { Injectable, Logger } from '@nestjs/common';
import { apiError } from '../common/api-error';
import { mapDbError } from '../common/db-errors';
import { keysetFilter, listBody, nextCursor, pageRequest } from '../common/keyset';
import { field, pick } from '../common/row';
import { PostgrestService } from '../supabase/postgrest.service';
import { rpcId } from '../common/rpc-result';
import { CreatePersonDto, ListPeopleQuery, PersonStatusDto } from './dto';

export interface PersonDto {
  id: string | null;
  companyId: string | null;
  badgeCode: string | null;
  name: string | null;
  nameAr: string | null;
  email: string | null;
  jobTitle: string | null;
  jobTitleAr: string | null;
  membershipRole: string | null;
  primarySiteId: string | null;
  primarySiteName: string | null;
  status: string | null;
  engagementCount: number;
}


export function personDto(row: Record<string, unknown>): PersonDto {
  return {
    id: field(row, 'id'),
    companyId: field(row, 'workspaceId', 'workspace_id', 'tenant_id', 'companyId'),
    badgeCode: field(row, 'badge_code', 'badgeCode'),
    name: field(row, 'name', 'display_name'),
    nameAr: field(row, 'name_ar', 'nameAr'),
    email: field(row, 'email'),
    jobTitle: field(row, 'job_title', 'jobTitle'),
    jobTitleAr: field(row, 'job_title_ar', 'jobTitleAr'),
    membershipRole: field(row, 'membership_role', 'membershipRole'),
    primarySiteId: field(row, 'primary_site_id', 'primarySiteId'),
    primarySiteName: field(row, 'primary_site_name', 'primarySiteName'),
    status: field(row, 'status'),
    engagementCount: Number(pick<number>(row, 'engagement_count', 'engagementCount') ?? 0),
  };
}

/** CONTRACT.md §4.2. Activate/suspend needs manage_user_lifecycle, which is the company superadmin's alone (SPEC §2.1). */
@Injectable()
export class PeopleService {
  private readonly logger = new Logger(PeopleService.name);
  constructor(private readonly pg: PostgrestService) {}

  async list(accessToken: string, tenantId: string, q: ListPeopleQuery) {
    const page = pageRequest(q.limit, q.cursor);
    const query: Record<string, string> = {
      workspaceId: `eq.${tenantId}`,
      select: '*',
      order: 'name.asc,id.asc',
      limit: String(page.limit),
      ...keysetFilter('name', page.cursor, 'asc'),
    };
    if (q.status) query.status = `eq.${q.status}`;
    if (q.siteId) query.primary_site_id = `eq.${q.siteId}`;
    if (q.role) query.membership_role = `eq.${q.role}`;
    const text = q.q?.trim();
    if (text) {
      const like = `*${text.replace(/[*,()"]/g, '')}*`;
      query.or = `(name.ilike.${like},email.ilike.${like},badge_code.ilike.${like})`;
    }
    const rows = await this.run(this.pg.select<Record<string, unknown>[]>('v_people', query, accessToken));
    return listBody(rows.map(personDto), nextCursor(rows, page, 'name'));
  }

  async get(accessToken: string, tenantId: string, id: string): Promise<PersonDto & { engagements: Record<string, unknown>[] }> {
    const rows = await this.run(this.pg.select<Record<string, unknown>[]>('v_people', { workspaceId: `eq.${tenantId}`, id: `eq.${id}`, select: '*', limit: '1' }, accessToken));
    const row = rows[0];
    if (!row) throw apiError('not_found');
    const engagements = await this.run(
      this.pg.select<Record<string, unknown>[]>('v_engagements', { workspaceId: `eq.${tenantId}`, person_id: `eq.${id}`, select: '*', order: 'start_date.desc' }, accessToken),
    );
    return { ...personDto(row), engagements };
  }

  async create(accessToken: string, tenantId: string, d: CreatePersonDto): Promise<PersonDto> {
    const created = await this.run(
      this.pg.rpcSingle<unknown>('person_create', {
        p_tenant_id: tenantId,
        p_badge_code: d.badgeCode?.trim() || null,
        p_name: d.name.trim(),
        p_name_ar: d.nameAr?.trim() || d.name.trim(),
        p_email: d.email.trim().toLowerCase(),
        p_job_title: d.jobTitle?.trim() || null,
        p_job_title_ar: d.jobTitleAr?.trim() || d.jobTitle?.trim() || null,
        p_membership_role: d.membershipRole,
        p_primary_site_id: d.primarySiteId ?? null,
      }, accessToken),
    );
    const id = rpcId(created);
    if (!id) throw apiError('database_error');
    const rows = await this.run(this.pg.select<Record<string, unknown>[]>('v_people', { id: `eq.${id}`, select: '*', limit: '1' }, accessToken));
    const row = rows[0];
    if (!row) throw apiError('not_found');
    return personDto(row);
  }

  async setStatus(accessToken: string, tenantId: string, id: string, d: PersonStatusDto): Promise<PersonDto> {
    await this.run(
      this.pg.rpcSingle<null>('person_set_status', { p_tenant_id: tenantId, p_person_id: id, p_status: d.status }, accessToken),
    );
    const rows = await this.run(this.pg.select<Record<string, unknown>[]>('v_people', { workspaceId: `eq.${tenantId}`, id: `eq.${id}`, select: '*', limit: '1' }, accessToken));
    const row = rows[0];
    if (!row) throw apiError('not_found');
    return personDto(row);
  }

  private async run<T>(p: Promise<T>): Promise<T> {
    try {
      return await p;
    } catch (e) {
      throw mapDbError(e, this.logger);
    }
  }
}
