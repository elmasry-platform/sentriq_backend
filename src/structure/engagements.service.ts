import { Injectable, Logger } from '@nestjs/common';
import { apiError } from '../common/api-error';
import { mapDbError } from '../common/db-errors';
import { keysetFilter, listBody, nextCursor, pageRequest } from '../common/keyset';
import { field, pick } from '../common/row';
import { PostgrestService } from '../supabase/postgrest.service';
import { rpcId } from '../common/rpc-result';
import { CreateEngagementDto, ListEngagementsQuery, SupervisorNoteDto, UpdateEngagementDto } from './dto';

export interface EngagementDto {
  id: string | null;
  companyId: string | null;
  personId: string | null;
  personName: string | null;
  personNameAr: string | null;
  type: string | null;
  isPrimary: boolean;
  siteId: string | null;
  siteName: string | null;
  orgUnitId: string | null;
  orgUnitName: string | null;
  contractorCompany: string | null;
  requiresInternalSupervisor: boolean;
  internalSupervisorId: string | null;
  supervisorName: string | null;
  startDate: string | null;
  endDate: string | null;
  status: string | null;
  needsContractorRemediation: boolean;
  revision: number;
}


export function engagementDto(row: Record<string, unknown>): EngagementDto {
  return {
    id: field(row, 'id'),
    companyId: field(row, 'workspaceId', 'workspace_id', 'tenant_id', 'companyId'),
    personId: field(row, 'person_id', 'personId'),
    personName: field(row, 'person_name', 'personName'),
    personNameAr: field(row, 'person_name_ar', 'personNameAr'),
    type: field(row, 'engagement_type', 'type'),
    isPrimary: pick<boolean>(row, 'is_primary', 'isPrimary') === true,
    siteId: field(row, 'site_id', 'siteId'),
    siteName: field(row, 'site_name', 'siteName'),
    orgUnitId: field(row, 'org_unit_id', 'orgUnitId'),
    orgUnitName: field(row, 'org_unit_name', 'orgUnitName'),
    contractorCompany: field(row, 'contractor_company', 'contractorCompany'),
    requiresInternalSupervisor: pick<boolean>(row, 'requires_internal_supervisor', 'requiresInternalSupervisor') === true,
    internalSupervisorId: field(row, 'internal_supervisor_id', 'internalSupervisorId'),
    supervisorName: field(row, 'supervisor_name', 'supervisorName'),
    startDate: field(row, 'start_date', 'startDate'),
    endDate: field(row, 'end_date', 'endDate', 'ends_at'),
    status: field(row, 'status'),
    needsContractorRemediation: pick<boolean>(row, 'needs_contractor_remediation', 'needsContractorRemediation') === true,
    revision: Number(pick<number>(row, 'revision') ?? 1),
  };
}

/**
 * CONTRACT.md §4.2. The engagement rules are the database's triggers (SCHEMA §3.3): contractor company required for a
 * contractor worker and null for every other type, one primary engagement per person, and the org unit must belong to
 * the site. This service never re-implements them; it sends the request and translates the refusal.
 */
@Injectable()
export class EngagementsService {
  private readonly logger = new Logger(EngagementsService.name);
  constructor(private readonly pg: PostgrestService) {}

  async list(accessToken: string, tenantId: string, q: ListEngagementsQuery) {
    const page = pageRequest(q.limit, q.cursor);
    const query: Record<string, string> = {
      workspaceId: `eq.${tenantId}`,
      select: '*',
      order: 'start_date.desc,id.desc',
      limit: String(page.limit),
      ...keysetFilter('start_date', page.cursor, 'desc'),
    };
    if (q.personId) query.person_id = `eq.${q.personId}`;
    if (q.siteId) query.site_id = `eq.${q.siteId}`;
    if (q.orgUnitId) query.org_unit_id = `eq.${q.orgUnitId}`;
    if (q.type) query.engagement_type = `eq.${q.type}`;
    if (q.status) query.status = `eq.${q.status}`;
    // SPEC S06's two remediation quick-filters, exactly as the screen names them.
    if (q.remediation === 'missing_contractor') query.needs_contractor_remediation = 'eq.true';
    if (q.remediation === 'missing_supervisor') {
      query.requires_internal_supervisor = 'eq.true';
      query.internal_supervisor_id = 'is.null';
    }
    const rows = await this.run(this.pg.select<Record<string, unknown>[]>('v_engagements', query, accessToken));
    return listBody(rows.map(engagementDto), nextCursor(rows, page, 'start_date'));
  }

  async get(accessToken: string, tenantId: string, id: string): Promise<EngagementDto> {
    const rows = await this.run(
      this.pg.select<Record<string, unknown>[]>('v_engagements', { workspaceId: `eq.${tenantId}`, id: `eq.${id}`, select: '*', limit: '1' }, accessToken),
    );
    const row = rows[0];
    if (!row) throw apiError('not_found');
    return engagementDto(row);
  }

  async create(accessToken: string, tenantId: string, d: CreateEngagementDto): Promise<EngagementDto> {
    const created = await this.run(
      this.pg.rpcSingle<unknown>('engagement_create', {
        p_tenant_id: tenantId,
        p_person_id: d.personId,
        p_engagement_type: d.type,
        p_is_primary: d.isPrimary ?? false,
        p_site_id: d.siteId,
        p_org_unit_id: d.orgUnitId,
        p_contractor_company: d.type === 'contractor_worker' ? d.contractorCompany?.trim() ?? null : null,
        p_requires_internal_supervisor: d.requiresInternalSupervisor ?? false,
        p_internal_supervisor_id: d.internalSupervisorId ?? null,
        p_start_date: d.startDate,
        p_end_date: d.endDate ?? null,
      }, accessToken),
    );
    const id = rpcId(created);
    if (!id) throw apiError('database_error');
    return this.get(accessToken, tenantId, id);
  }

  async update(accessToken: string, tenantId: string, id: string, d: UpdateEngagementDto): Promise<EngagementDto> {
    await this.run(
      this.pg.rpcSingle<null>('engagement_update', {
        p_tenant_id: tenantId,
        p_engagement_id: id,
        p_expected_revision: d.revision ?? null,
        p_engagement_type: d.type ?? null,
        p_is_primary: d.isPrimary ?? null,
        p_site_id: d.siteId ?? null,
        p_org_unit_id: d.orgUnitId ?? null,
        p_contractor_company: d.type === 'contractor_worker' ? d.contractorCompany?.trim() ?? null : d.type ? null : d.contractorCompany?.trim() ?? null,
        p_requires_internal_supervisor: d.requiresInternalSupervisor ?? null,
        p_internal_supervisor_id: d.internalSupervisorId ?? null,
        p_start_date: d.startDate ?? null,
        p_end_date: d.endDate ?? null,
        p_status: d.status ?? null,
      }, accessToken),
    );
    return this.get(accessToken, tenantId, id);
  }

  /** POST /v1/engagements/{id}/notes: the supervisor's notes_only write (SPEC S06). */
  async addNote(accessToken: string, tenantId: string, id: string, d: SupervisorNoteDto): Promise<{ id: string }> {
    const text = d.text.trim();
    if (!text) throw apiError('empty_note');
    const created = await this.run(
      this.pg.rpcSingle<unknown>('engagement_note_add', { p_tenant_id: tenantId, p_engagement_id: id, p_text: text }, accessToken),
    );
    const noteId = rpcId(created);
    if (!noteId) throw apiError('database_error');
    return { id: noteId };
  }

  async notes(accessToken: string, tenantId: string, id: string): Promise<{ items: Array<{ id: string | null; authorName: string | null; createdAt: string | null; text: string | null }> }> {
    const rows = await this.run(
      this.pg.select<Record<string, unknown>[]>('v_engagement_notes', { workspaceId: `eq.${tenantId}`, engagement_id: `eq.${id}`, select: '*', order: 'created_at.asc' }, accessToken),
    );
    return {
      items: rows.map((row) => ({
        id: field(row, 'id'),
        authorName: field(row, 'author_name', 'authorName'),
        createdAt: field(row, 'created_at', 'createdAt'),
        text: field(row, 'text'),
      })),
    };
  }

  private async run<T>(p: Promise<T>): Promise<T> {
    try {
      return await p;
    } catch (e) {
      throw mapDbError(e, this.logger);
    }
  }
}
