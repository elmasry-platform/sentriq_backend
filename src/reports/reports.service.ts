import { BadGatewayException, ForbiddenException, HttpException, Injectable, Logger } from '@nestjs/common';
import { DatabaseTimeoutException, isDbTimeout, normalizePostgrestError, PostgrestError, PostgrestService } from '../supabase/postgrest.service';
import { ReportQuery } from './dto';
import { CsvColumn, toCsv } from './csv';

/** One row of api.report_findings, as the function names its columns. */
interface FindingReportDbRow {
  id: string;
  site: string;
  title: string;
  answer: string;
  priority: string;
  status: string;
  raised_at: string;
  inspection_title: string;
}

/** One row of api.report_actions, as the function names its columns. */
interface ActionReportDbRow {
  id: string;
  site: string;
  title: string;
  owner_name: string;
  priority: string;
  status: string;
  due_at: string | null;
  overdue: boolean;
  opened_at: string;
  last_moved_at: string;
}

export interface FindingReportRow {
  id: string;
  site: string;
  title: string;
  answer: string;
  priority: string;
  status: string;
  raisedAt: string;
  inspectionTitle: string;
}

export interface ActionReportRow {
  id: string;
  site: string;
  title: string;
  ownerName: string;
  priority: string;
  status: string;
  dueAt: string | null;
  overdue: boolean;
  openedAt: string;
  lastMovedAt: string;
}

export const FINDING_COLUMNS: readonly CsvColumn<FindingReportRow>[] = [
  { key: 'raisedAt', header: 'Raised', value: (r) => r.raisedAt },
  { key: 'site', header: 'Site', value: (r) => r.site },
  { key: 'inspectionTitle', header: 'Inspection', value: (r) => r.inspectionTitle },
  { key: 'title', header: 'Finding', value: (r) => r.title },
  { key: 'answer', header: 'Answer', value: (r) => r.answer },
  { key: 'priority', header: 'Priority', value: (r) => r.priority },
  { key: 'status', header: 'Status', value: (r) => r.status },
  { key: 'id', header: 'Finding ID', value: (r) => r.id },
];

export const ACTION_COLUMNS: readonly CsvColumn<ActionReportRow>[] = [
  { key: 'openedAt', header: 'Opened', value: (r) => r.openedAt },
  { key: 'site', header: 'Site', value: (r) => r.site },
  { key: 'title', header: 'Action', value: (r) => r.title },
  { key: 'ownerName', header: 'Owner', value: (r) => r.ownerName },
  { key: 'priority', header: 'Priority', value: (r) => r.priority },
  { key: 'status', header: 'Status', value: (r) => r.status },
  { key: 'dueAt', header: 'Due', value: (r) => r.dueAt },
  { key: 'overdue', header: 'Overdue', value: (r) => r.overdue },
  { key: 'lastMovedAt', header: 'Last moved', value: (r) => r.lastMovedAt },
  { key: 'id', header: 'Action ID', value: (r) => r.id },
];

/**
 * The two HSE reports. The rows come from api.report_findings and api.report_actions, which filter and order in
 * the database under the caller's own policies; the route adds no filter of its own and the CSV is built from
 * the same rows the JSON returns, so a download can never show more than the screen.
 */
@Injectable()
export class ReportsService {
  private readonly logger = new Logger(ReportsService.name);
  constructor(private readonly pg: PostgrestService) {}

  private args(q: ReportQuery) {
    return { p_tenant_id: q.tenantId, p_site_id: q.siteId ?? null, p_from: q.from ?? null, p_to: q.to ?? null };
  }

  async findings(accessToken: string, q: ReportQuery): Promise<FindingReportRow[]> {
    const rows = await this.run(this.pg.rpcSingle<FindingReportDbRow[]>('report_findings', this.args(q), accessToken));
    return (Array.isArray(rows) ? rows : []).map((r) => ({
      id: r.id,
      site: r.site ?? '',
      title: r.title ?? '',
      answer: r.answer ?? '',
      priority: r.priority ?? '',
      status: r.status ?? '',
      raisedAt: r.raised_at,
      inspectionTitle: r.inspection_title ?? '',
    }));
  }

  async actions(accessToken: string, q: ReportQuery): Promise<ActionReportRow[]> {
    const rows = await this.run(this.pg.rpcSingle<ActionReportDbRow[]>('report_actions', this.args(q), accessToken));
    return (Array.isArray(rows) ? rows : []).map((r) => ({
      id: r.id,
      site: r.site ?? '',
      title: r.title ?? '',
      ownerName: r.owner_name ?? '',
      priority: r.priority ?? '',
      status: r.status ?? '',
      dueAt: r.due_at ?? null,
      overdue: r.overdue === true,
      openedAt: r.opened_at,
      lastMovedAt: r.last_moved_at,
    }));
  }

  async findingsCsv(accessToken: string, q: ReportQuery): Promise<string> {
    return toCsv(FINDING_COLUMNS, await this.findings(accessToken, q));
  }

  async actionsCsv(accessToken: string, q: ReportQuery): Promise<string> {
    return toCsv(ACTION_COLUMNS, await this.actions(accessToken, q));
  }

  private async run<T>(p: Promise<T>): Promise<T> {
    try {
      return await p;
    } catch (e) {
      const n = normalizePostgrestError(e);
      if (n instanceof HttpException) throw n;
      if (!(n instanceof PostgrestError)) throw n instanceof Error ? n : new Error('unknown_error');
      if (isDbTimeout(n)) throw new DatabaseTimeoutException(false);
      if (n.code === '42501' || n.status === 401 || n.status === 403) throw new ForbiddenException({ code: 'forbidden' });
      this.logger.warn(`database_error code=${n.code ?? n.status}`);
      throw new BadGatewayException('database_error');
    }
  }
}
