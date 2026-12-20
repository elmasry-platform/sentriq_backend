import { Injectable, Logger } from '@nestjs/common';
import { apiError } from '../common/api-error';
import { mapDbError } from '../common/db-errors';
import { field, pick } from '../common/row';
import { PostgrestService } from '../supabase/postgrest.service';
import { withInspectionStatus } from '../common/inspection-status';
import { SaveResponsesDto, StartInspectionDto } from './journey.dto';

export interface StartedInspection {
  id: string;
  code: string;
  status: string;
  responses: unknown[];
  /** The row's revision after start moved draft to in_progress: the value the first save must send. */
  revision: number | null;
}

/**
 * CONTRACT.md §5.2: the journey's inspection routes, one database function each (SCHEMA §3.2).
 *  - api.hse_inspection_start snapshots the form, assigns INS-<year>-<seq> under a lock and pre-creates one response
 *    per question, so the code and the cohort flag are never the client's to choose;
 *  - api.hse_inspection_save_responses keeps a draft (status stays in_progress);
 *
 * Start and save both bump the row's revision and neither function returns the new value, so both routes read it back
 * from api.v_inspections and answer it. Without that a runner would have to reload the inspection between every save to
 * learn the revision the next save has to send.
 *  - api.hse_inspection_submit completes the record and derives the findings in the same transaction (§7.3).
 * The existing /v1/inspections/sync batch route stays as it is: it is a different, offline-tolerant writer.
 */
@Injectable()
export class InspectionJourneyService {
  private readonly logger = new Logger(InspectionJourneyService.name);
  constructor(private readonly pg: PostgrestService) {}

  /**
   * `p_inspector` is a MEMBERSHIP id, and the column behind it is NOT NULL. When the client names no inspector the
   * inspection belongs to the person starting it, which is what the sync path does too (private.current_membership_id);
   * sending null instead made the insert raise 23502 and the route answer 502 database_error.
   */
  async start(accessToken: string, tenantId: string, callerMembershipId: string | null, d: StartInspectionDto): Promise<StartedInspection> {
    const inspectorId = d.inspectorId ?? callerMembershipId;
    if (!inspectorId) throw apiError('validation_failed', { fields: [{ field: 'inspectorId', constraints: ['required'] }] });
    const result = await this.run(
      this.pg.rpcSingle<Record<string, unknown> | Record<string, unknown>[]>('hse_inspection_start', {
        p_tenant: tenantId,
        p_form: d.formId,
        p_site: d.siteId,
        p_facility_area: d.facilityArea?.trim() || null,
        p_inspector: inspectorId,
        // SCHEMA §3.2 names p_title_en only: the Arabic title is the database's to derive from the form snapshot.
        p_title_en: d.titleEn?.trim() || null,
      }, accessToken),
    );
    const row = (Array.isArray(result) ? result[0] : result) as Record<string, unknown> | null;
    const id = field(row, 'id');
    if (!id) throw apiError('database_error');
    const responses = pick<unknown[]>(row, 'responses');
    return {
      id,
      code: field(row, 'code') as string,
      status: withInspectionStatus(field(row, 'status') ?? 'in_progress') as string,
      responses: Array.isArray(responses) ? responses : [],
      revision: await this.revisionOf(accessToken, id),
    };
  }

  async saveResponses(accessToken: string, id: string, d: SaveResponsesDto) {
    const result = await this.run(
      this.pg.rpcSingle<Record<string, unknown> | null>('hse_inspection_save_responses', {
        p_inspection: id,
        p_responses: d.responses,
        p_revision: d.revision,
      }, accessToken),
    );
    const answered = d.responses.filter((r) => typeof r.value === 'string' && r.value.trim().length > 0).length;
    return {
      savedAt: field(result, 'saved_at', 'savedAt') ?? new Date().toISOString(),
      answeredCount: Number(pick<number>(result, 'answered_count', 'answeredCount') ?? answered),
      totalCount: Number(pick<number>(result, 'total_count', 'totalCount') ?? d.responses.length),
      revision: await this.revisionOf(accessToken, id),
    };
  }

  async submit(accessToken: string, id: string, d: SaveResponsesDto) {
    const result = await this.run(
      this.pg.rpcSingle<Record<string, unknown> | null>('hse_inspection_submit', {
        p_inspection: id,
        p_responses: d.responses,
        p_revision: d.revision,
      }, accessToken),
    );
    const ids = pick<string[]>(result, 'finding_ids', 'findingIds', 'derived_finding_ids');
    const codes = pick<string[]>(result, 'codes');
    return {
      status: 'completed' as const,
      derivedFindingIds: Array.isArray(ids) ? ids : [],
      codes: Array.isArray(codes) ? codes : [],
    };
  }

  /** The revision the row carries now, read from api.v_inspections (the view exposes it). */
  private async revisionOf(accessToken: string, id: string): Promise<number | null> {
    const rows = await this.run(
      this.pg.select<Array<{ revision?: unknown }>>('v_inspections', { id: `eq.${id}`, select: 'revision', limit: '1' }, accessToken),
    );
    const value = Array.isArray(rows) ? pick<number>(rows[0], 'revision') : undefined;
    return typeof value === 'number' ? value : null;
  }

  private async run<T>(p: Promise<T>): Promise<T> {
    try {
      return await p;
    } catch (e) {
      throw mapDbError(e, this.logger);
    }
  }
}
