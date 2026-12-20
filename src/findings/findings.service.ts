import { Injectable, Logger } from '@nestjs/common';
import { apiError } from '../common/api-error';
import { mapDbError } from '../common/db-errors';
import { field, pick, withoutKeys } from '../common/row';
import { LIST_READ_TIMEOUT_MS, PostgrestService } from '../supabase/postgrest.service';
import { FindingStatusDto, ListFindingsQuery } from '../actions/dto';

/** One row of api.v_findings. The journey columns (code, severity, traceability) arrive with SCHEMA.md §2.3; the older
 *  columns (priority) stay readable so a row from before the migration still renders. */
export interface FindingRow {
  id: string;
  workspaceId: string;
  siteId: string;
  inspectionId: string;
  questionId: string | null;
  title: string;
  description: string | null;
  priority: string;
  status: string;
  createdAt: string;
  photoRefs: string[];
  // The journey columns, projected by api.v_findings from 202612150012.
  code?: string | null;
  title_ar?: string | null;
  severity?: string | null;
  owner_id?: string | null;
  owner_name?: string | null;
  raised_date?: string | null;
  due_date?: string | null;
  closed_date?: string | null;
  source_inspection_code?: string | null;
  source_form_revision?: number | null;
  source_section_en?: string | null;
  source_section_ar?: string | null;
  source_question_en?: string | null;
  source_question_ar?: string | null;
  source_answer?: string | null;
  linked_action_ids?: string[];
  facility_area?: string | null;
  facility_area_ar?: string | null;
  site_name?: string | null;
}

export interface FindingDto {
  id: string | null;
  companyId: string | null;
  code: string | null;
  siteId: string | null;
  siteName: string | null;
  severity: string | null;
  status: string | null;
  titleEn: string | null;
  titleAr: string | null;
  descriptionEn: string | null;
  descriptionAr: string | null;
  ownerId: string | null;
  ownerName: string | null;
  raisedDate: string | null;
  dueDate: string | null;
  closedDate: string | null;
  sourceInspectionId: string | null;
  sourceInspectionCode: string | null;
  sourceFormRevision: number | null;
  sourceSectionEn: string | null;
  sourceSectionAr: string | null;
  sourceQuestionCode: string | null;
  sourceQuestionEn: string | null;
  sourceQuestionAr: string | null;
  sourceAnswer: string | null;
  linkedActionIds: string[];
  evidence: unknown[];
}


/**
 * The response a finding route answers: the view row exactly as it was (title, description, priority, questionId,
 * workspaceId, ...) with the contracted journey keys added beside it. Nothing is renamed or removed, so a client still
 * reading the portal-era shape keeps working while the journey screens read the new keys.
 */
const FINDING_JOURNEY_COLUMNS = ['code', 'title_ar', 'description_ar', 'severity', 'owner_id', 'owner_name', 'raised_date', 'due_date',
  'closed_date', 'source_inspection_code', 'source_form_revision', 'source_section_en', 'source_section_ar', 'source_question_en',
  'source_question_ar', 'source_answer', 'linked_action_ids', 'facility_area', 'facility_area_ar', 'site_name',
  // the api views project these in camelCase, so the same names are dropped when the database spells them that way
  'titleAr', 'descriptionAr', 'ownerId', 'ownerName', 'raisedDate', 'dueDate', 'closedDate', 'sourceInspectionCode',
  'sourceFormRevision', 'sourceSectionEn', 'sourceSectionAr', 'sourceQuestionEn', 'sourceQuestionAr', 'sourceAnswer',
  'linkedActionIds', 'facilityArea', 'facilityAreaAr', 'siteName'] as const;

export function findingResponseDto(row: Record<string, unknown>): FindingDto & Record<string, unknown> {
  return { ...withoutKeys(row, FINDING_JOURNEY_COLUMNS), ...findingDto(row) };
}

export function findingDto(row: Record<string, unknown>): FindingDto {
  const linked = pick<string[]>(row, 'linked_action_ids', 'linkedActionIds');
  const evidence = pick<unknown[]>(row, 'evidence');
  const revision = pick<number>(row, 'source_form_revision', 'sourceFormRevision');
  return {
    id: field(row, 'id'),
    companyId: field(row, 'workspaceId', 'workspace_id', 'tenant_id', 'companyId'),
    code: field(row, 'code'),
    siteId: field(row, 'site_id', 'siteId'),
    siteName: field(row, 'site_name', 'siteName'),
    // No fallback to `priority`: a row without a severity has none, and the register must not invent one.
    severity: field(row, 'severity'),
    status: field(row, 'status'),
    titleEn: field(row, 'title_en', 'titleEn', 'title'),
    // The Arabic title is its own column; it never falls back to the English text, which would put English in an Arabic field.
    titleAr: field(row, 'title_ar', 'titleAr'),
    descriptionEn: field(row, 'description_en', 'descriptionEn', 'description'),
    descriptionAr: field(row, 'description_ar', 'descriptionAr'),
    ownerId: field(row, 'owner_id', 'ownerId'),
    ownerName: field(row, 'owner_name', 'ownerName'),
    raisedDate: field(row, 'raised_date', 'raisedDate'),
    dueDate: field(row, 'due_date', 'dueDate'),
    closedDate: field(row, 'closed_date', 'closedDate'),
    sourceInspectionId: field(row, 'source_inspection_id', 'sourceInspectionId'),
    sourceInspectionCode: field(row, 'source_inspection_code', 'sourceInspectionCode'),
    sourceFormRevision: revision === undefined ? null : Number(revision),
    sourceSectionEn: field(row, 'source_section_en', 'sourceSectionEn'),
    sourceSectionAr: field(row, 'source_section_ar', 'sourceSectionAr'),
    sourceQuestionCode: field(row, 'source_question_code', 'sourceQuestionCode'),
    sourceQuestionEn: field(row, 'source_question_en', 'sourceQuestionEn'),
    sourceQuestionAr: field(row, 'source_question_ar', 'sourceQuestionAr'),
    sourceAnswer: field(row, 'source_answer', 'sourceAnswer'),
    linkedActionIds: Array.isArray(linked) ? linked : [],
    evidence: Array.isArray(evidence) ? evidence : [],
  };
}

/**
 * Findings, read across a company or for one inspection. The rows come from the same api.v_findings view the
 * inspection detail already reads, so the scoping is the one the database already enforces: hse.findings RLS
 * needs hse.findings.read or .manage at the finding's site, or a review key for the inspection it belongs to,
 * and a Draft inspection's findings stay with its inspector. This route only adds the tenant filter the view
 * does not carry and a newest-first order.
 */
@Injectable()
export class FindingsService {
  private readonly logger = new Logger(FindingsService.name);
  constructor(private readonly pg: PostgrestService) {}

  async list(accessToken: string, q: ListFindingsQuery): Promise<Array<FindingDto & Record<string, unknown>>> {
    const query: Record<string, string> = {
      workspaceId: `eq.${q.tenantId}`,
      select: '*',
      order: 'createdAt.desc',
      limit: String(Math.min(q.limit ?? 50, 200)),
      offset: String(q.offset ?? 0),
    };
    if (q.inspectionId) query.inspectionId = `eq.${q.inspectionId}`;
    if (q.status) query.status = `eq.${q.status}`;
    // CONTRACT §5.3: the widened filters. severity is the journey column; priority keeps pre-migration rows visible.
    if (q.severity) query.severity = `eq.${q.severity}`;
    if (q.siteId) query.site_id = `eq.${q.siteId}`;
    const text = q.q?.trim();
    if (text) {
      const like = `*${text.replace(/[*,()"]/g, '')}*`;
      query.or = `(title.ilike.${like},description.ilike.${like},code.ilike.${like})`;
    }
    const rows = await this.run(this.pg.select<Record<string, unknown>[]>('v_findings', query, accessToken, 'api', LIST_READ_TIMEOUT_MS));
    // CONTRACT §5.3: every finding, on a list or on its own, answers the journey shape - the same mapper the detail and
    // the status change use, so a screen never gets two different shapes for the same record.
    return (Array.isArray(rows) ? rows : []).map(findingResponseDto);
  }

  /** GET /v1/findings/:id - the case file: the finding, its traceability and its audit timeline. */
  async get(accessToken: string, tenantId: string, id: string): Promise<FindingDto & { timeline: Record<string, unknown>[] }> {
    const rows = await this.run(
      this.pg.select<Record<string, unknown>[]>('v_findings', { workspaceId: `eq.${tenantId}`, id: `eq.${id}`, select: '*', limit: '1' }, accessToken),
    );
    const row = rows[0];
    if (!row) throw apiError('not_found');
    const timeline = await this.run(
      this.pg.select<Record<string, unknown>[]>('v_record_timeline', { record_type: 'eq.finding', record_id: `eq.${id}`, select: '*', order: 'created_at.asc' }, accessToken),
    );
    return { ...findingResponseDto(row), timeline };
  }

  /** PATCH /v1/findings/:id - open → under_review → closed only, and only through the database's own function. */
  async setStatus(accessToken: string, tenantId: string, id: string, d: FindingStatusDto): Promise<FindingDto> {
    await this.run(
      this.pg.rpcSingle<null>('hse_finding_set_status', { p_finding: id, p_status: d.status, p_note: d.note.trim(), p_revision: d.revision }, accessToken),
    );
    const rows = await this.run(
      this.pg.select<Record<string, unknown>[]>('v_findings', { workspaceId: `eq.${tenantId}`, id: `eq.${id}`, select: '*', limit: '1' }, accessToken),
    );
    const row = rows[0];
    if (!row) throw apiError('not_found');
    return findingResponseDto(row);
  }

  private async run<T>(p: Promise<T>): Promise<T> {
    try {
      return await p;
    } catch (e) {
      throw mapDbError(e, this.logger);
    }
  }
}
