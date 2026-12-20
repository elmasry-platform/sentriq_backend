import { Injectable, Logger } from '@nestjs/common';
import { apiError } from '../common/api-error';
import { mapDbError } from '../common/db-errors';
import { pick } from '../common/row';
import { PostgrestService } from '../supabase/postgrest.service';
import { CsvColumn, toCsv } from './csv';
import { companyHomeView, hseOverviewView } from './display';
import { REPORT_DATASETS } from './journey.dto';

/** One row of api.report_rows, shaped for CONTRACT §6 and SPEC S22. */
export interface ReportRow {
  tenantCode: string | null;
  inspectionCode: string | null;
  inspectionTitle: string | null;
  formCode: string | null;
  formRevision: number | null;
  inDueStartedCohort: boolean;
  date: string | null;
  inspector: string | null;
  findingCode: string | null;
  title: string | null;
  severity: string | null;
  status: string | null;
  site: string | null;
  owner: string | null;
  sourceInspection: string | null;
  sourceQuestion: string | null;
  raisedDate: string | null;
  dueDate: string | null;
  actionCode: string | null;
  priority: string | null;
  assignee: string | null;
  independentReviewer: string | null;
  sourceFinding: string | null;
}

/**
 * SPEC S22 fixes the column order of the three exports and it must not drift, so the columns live here once and the
 * database's api.report_rows supplies the values.
 */
export const REPORT_COLUMNS: Record<(typeof REPORT_DATASETS)[number], readonly CsvColumn<ReportRow>[]> = {
  inspections: [
    { key: 'tenantCode', header: 'TenantCode', value: (r) => r.tenantCode },
    { key: 'inspectionCode', header: 'InspectionCode', value: (r) => r.inspectionCode },
    { key: 'inspectionTitle', header: 'Title', value: (r) => r.inspectionTitle },
    { key: 'formCode', header: 'FormCode', value: (r) => r.formCode },
    { key: 'formRevision', header: 'FormRevision', value: (r) => r.formRevision },
    { key: 'site', header: 'Site', value: (r) => r.site },
    { key: 'inspector', header: 'Inspector', value: (r) => r.inspector },
    { key: 'status', header: 'Status', value: (r) => r.status },
    { key: 'inDueStartedCohort', header: 'InDueStartedCohort', value: (r) => r.inDueStartedCohort },
    { key: 'date', header: 'Date', value: (r) => r.date },
  ],
  findings: [
    { key: 'tenantCode', header: 'TenantCode', value: (r) => r.tenantCode },
    { key: 'findingCode', header: 'FindingCode', value: (r) => r.findingCode },
    { key: 'title', header: 'Title', value: (r) => r.title },
    { key: 'severity', header: 'Severity', value: (r) => r.severity },
    { key: 'status', header: 'Status', value: (r) => r.status },
    { key: 'site', header: 'Site', value: (r) => r.site },
    { key: 'owner', header: 'Owner', value: (r) => r.owner },
    { key: 'sourceInspection', header: 'SourceInspection', value: (r) => r.sourceInspection },
    { key: 'sourceQuestion', header: 'SourceQuestion', value: (r) => r.sourceQuestion },
    { key: 'raisedDate', header: 'RaisedDate', value: (r) => r.raisedDate },
    { key: 'dueDate', header: 'DueDate', value: (r) => r.dueDate },
  ],
  actions: [
    { key: 'tenantCode', header: 'TenantCode', value: (r) => r.tenantCode },
    { key: 'actionCode', header: 'ActionCode', value: (r) => r.actionCode },
    { key: 'title', header: 'Title', value: (r) => r.title },
    { key: 'priority', header: 'Priority', value: (r) => r.priority },
    { key: 'status', header: 'Status', value: (r) => r.status },
    { key: 'site', header: 'Site', value: (r) => r.site },
    { key: 'assignee', header: 'Assignee', value: (r) => r.assignee },
    { key: 'independentReviewer', header: 'IndependentReviewer', value: (r) => r.independentReviewer },
    { key: 'sourceFinding', header: 'SourceFinding', value: (r) => r.sourceFinding },
    { key: 'sourceInspection', header: 'SourceInspection', value: (r) => r.sourceInspection },
    { key: 'dueDate', header: 'DueDate', value: (r) => r.dueDate },
  ],
};

/**
 * SPEC S22's denominator block: the UI prints these next to the numbers, so they are product text, not data, and every
 * phrase a person reads carries both languages. `source` stays a table name because it is an identifier, not copy.
 */
export const METRIC_DEFINITIONS = [
  { metricKey: 'cohortCompletionPct', labelEn: 'Inspection completion (cohort)', labelAr: 'نسبة إتمام التفتيش (الدفعة)', numeratorEn: 'inspections completed in the current cohort', numeratorAr: 'التفتيشات المكتملة في الدفعة الحالية', denominatorEn: 'inspections scheduled in the current cohort', denominatorAr: 'التفتيشات المجدولة في الدفعة الحالية', roundingEn: 'nearest whole percent', roundingAr: 'أقرب نسبة صحيحة', source: 'hse.inspections' },
  { metricKey: 'overallCompletionPct', labelEn: 'Inspection completion (all records)', labelAr: 'نسبة إتمام التفتيش (كل السجلات)', numeratorEn: 'inspections completed', numeratorAr: 'التفتيشات المكتملة', denominatorEn: 'all inspections', denominatorAr: 'جميع التفتيشات', roundingEn: 'nearest whole percent', roundingAr: 'أقرب نسبة صحيحة', source: 'hse.inspections' },
  { metricKey: 'openFindingsCount', labelEn: 'Open findings', labelAr: 'الملاحظات المفتوحة', numeratorEn: 'findings with status open', numeratorAr: 'الملاحظات المفتوحة', denominatorEn: 'not a ratio', denominatorAr: 'ليست نسبة', roundingEn: 'count', roundingAr: 'عدد', source: 'hse.findings' },
  { metricKey: 'overdueActions', labelEn: 'Overdue corrective actions', labelAr: 'الإجراءات التصحيحية المتأخرة', numeratorEn: 'actions past their closure due date and not closed', numeratorAr: 'الإجراءات التي تجاوزت تاريخ استحقاق الإغلاق ولم تُغلق', denominatorEn: 'active actions', denominatorAr: 'الإجراءات النشطة', roundingEn: 'count', roundingAr: 'عدد', source: 'hse.corrective_actions' },
  { metricKey: 'closedPct', labelEn: 'Corrective actions closed', labelAr: 'نسبة الإجراءات المغلقة', numeratorEn: 'actions with status closed', numeratorAr: 'الإجراءات المغلقة', denominatorEn: 'all corrective actions', denominatorAr: 'جميع الإجراءات التصحيحية', roundingEn: 'nearest whole percent', roundingAr: 'أقرب نسبة صحيحة', source: 'hse.corrective_actions' },
  { metricKey: 'supervisorCoveragePct', labelEn: 'Supervisor coverage', labelAr: 'تغطية المشرفين', numeratorEn: 'active engagements with an internal supervisor', numeratorAr: 'الارتباطات النشطة التي لها مشرف داخلي', denominatorEn: 'active engagements', denominatorAr: 'الارتباطات النشطة', roundingEn: 'nearest whole percent, 100 when there are none', roundingAr: 'أقرب نسبة صحيحة، و100 عند عدم وجود ارتباطات', source: 'hse.person_engagements' },
] as const;

/**
 * The order of an export row set: the record's own date, ascending, with the code only as a tiebreak. `api.report_rows`
 * orders by code, which breaks as soon as a code reaches four digits (INS-2026-1000 sorts before INS-2026-999) and puts
 * a code's lexical order ahead of the dates the report is about.
 */
const REPORT_ORDER: Record<(typeof REPORT_DATASETS)[number], (row: ReportRow) => string | null> = {
  inspections: (r) => r.date,
  findings: (r) => r.raisedDate,
  actions: (r) => r.dueDate,
};

const REPORT_CODE: Record<(typeof REPORT_DATASETS)[number], (row: ReportRow) => string | null> = {
  inspections: (r) => r.inspectionCode,
  findings: (r) => r.findingCode,
  actions: (r) => r.actionCode,
};

/** Nulls last, then by date, then by code: a row with no date never jumps ahead of dated rows. */
export function inReportOrder<T extends ReportRow>(dataset: (typeof REPORT_DATASETS)[number], rows: T[]): T[] {
  const dateOf = REPORT_ORDER[dataset];
  const codeOf = REPORT_CODE[dataset];
  return [...rows].sort((a, b) => {
    const da = dateOf(a);
    const db = dateOf(b);
    if (da !== db) {
      if (da === null || da === undefined) return 1;
      if (db === null || db === undefined) return -1;
      return da < db ? -1 : 1;
    }
    const ca = codeOf(a) ?? '';
    const cb = codeOf(b) ?? '';
    return ca < cb ? -1 : ca > cb ? 1 : 0;
  });
}

/**
 * api.report_rows answers with SPEC S22's own column names, which are PascalCase (FindingCode, TenantCode, Site), while
 * every mapper in this file reads camelCase. The first letter is lowered once here, so a row from the database and a row
 * from a test fixture with camelCase keys are read the same way; without it every cell in every export came out blank
 * and the download was a header row and nothing else.
 */
function exportRow(row: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(row).map(([k, v]) => [k.charAt(0).toLowerCase() + k.slice(1), v]),
  );
}

function reportRow(input: Record<string, unknown>): ReportRow {
  const row = exportRow(input);
  const revision = pick<number>(row, 'form_revision', 'formRevision');
  return {
    tenantCode: pick(row, 'tenant_code', 'tenantCode') ?? null,
    inspectionCode: pick(row, 'inspection_code', 'inspectionCode') ?? null,
    inspectionTitle: pick(row, 'inspection_title', 'inspectionTitle', 'title') ?? null,
    formCode: pick(row, 'form_code', 'formCode') ?? null,
    formRevision: revision === undefined ? null : Number(revision),
    inDueStartedCohort: pick<boolean>(row, 'in_due_started_cohort', 'inDueStartedCohort') === true,
    date: pick(row, 'date', 'completed_date') ?? null,
    inspector: pick(row, 'inspector', 'inspector_name') ?? null,
    findingCode: pick(row, 'finding_code', 'findingCode') ?? null,
    title: pick(row, 'title') ?? null,
    severity: pick(row, 'severity') ?? null,
    status: pick(row, 'status') ?? null,
    site: pick(row, 'site', 'site_name') ?? null,
    owner: pick(row, 'owner', 'owner_name') ?? null,
    sourceInspection: pick(row, 'source_inspection', 'source_inspection_code', 'sourceInspection') ?? null,
    sourceQuestion: pick(row, 'source_question', 'source_question_code', 'sourceQuestion') ?? null,
    raisedDate: pick(row, 'raised_date', 'raisedDate') ?? null,
    dueDate: pick(row, 'due_date', 'dueDate') ?? null,
    actionCode: pick(row, 'action_code', 'actionCode') ?? null,
    priority: pick(row, 'priority') ?? null,
    assignee: pick(row, 'assignee', 'assignee_name') ?? null,
    independentReviewer: pick(row, 'independent_reviewer', 'reviewer_name', 'independentReviewer') ?? null,
    sourceFinding: pick(row, 'source_finding', 'source_finding_code', 'sourceFinding') ?? null,
  };
}

/**
 * CONTRACT.md §6: the two anchor dashboards, the metric definitions and the three CSV exports. The numbers are computed
 * in SQL (`api.hse_dashboard_company_home`, `api.hse_dashboard_overview`, `api.report_rows`); this service forwards the
 * caller's token and shapes the answer, so the client never recomputes a KPI from a page of rows.
 */
@Injectable()
export class JourneyReportsService {
  private readonly logger = new Logger(JourneyReportsService.name);
  constructor(private readonly pg: PostgrestService) {}

  /** GET /v1/dashboard/company-home (SPEC S02): readiness, site rollups, entitlements and the activity feed. */
  async companyHome(accessToken: string, tenantId: string) {
    const result = await this.run(this.pg.rpcSingle<Record<string, unknown> | null>('hse_dashboard_company_home', { p_tenant: tenantId }, accessToken));
    if (!result || typeof result !== 'object') throw apiError('database_error');
    return companyHomeView(result);
  }

  /** GET /v1/dashboard/hse-overview (SPEC S09): metrics, pipeline, intervention queue and the two charts. */
  async hseOverview(accessToken: string, tenantId: string, siteId?: string) {
    const result = await this.run(
      this.pg.rpcSingle<Record<string, unknown> | null>('hse_dashboard_overview', { p_tenant: tenantId, p_site: siteId ?? null }, accessToken),
    );
    if (!result || typeof result !== 'object') throw apiError('database_error');
    return hseOverviewView(result);
  }

  /** GET /v1/reports/definitions: the denominators the UI must print. */
  definitions() {
    return { items: METRIC_DEFINITIONS.map((d) => ({ ...d })) };
  }

  /** GET /v1/reports/{dataset}.csv: tenant-scoped by construction, the tenant is the X-Tenant-Id of the call. */
  async csv(accessToken: string, tenantId: string, dataset: (typeof REPORT_DATASETS)[number], siteId?: string): Promise<string> {
    const rows = await this.run(
      this.pg.rpcSingle<Record<string, unknown>[] | null>('report_rows', { p_tenant: tenantId, p_dataset: dataset, p_site: siteId ?? null }, accessToken),
    );
    const mapped = inReportOrder(dataset, (Array.isArray(rows) ? rows : []).map(reportRow));
    return toCsv(REPORT_COLUMNS[dataset], mapped);
  }

  private async run<T>(p: Promise<T>): Promise<T> {
    try {
      return await p;
    } catch (e) {
      throw mapDbError(e, this.logger);
    }
  }
}
