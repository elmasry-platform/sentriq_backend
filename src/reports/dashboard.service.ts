import { BadGatewayException, ForbiddenException, HttpException, Injectable, Logger } from '@nestjs/common';
import { DatabaseTimeoutException, isDbTimeout, normalizePostgrestError, PostgrestError, PostgrestService } from '../supabase/postgrest.service';

/** The jsonb api.dashboard_summary returns, key for key. */
export interface DashboardSummary {
  inspectionsTotal: number;
  inspectionsByStatus: Record<string, number>;
  findingsTotal: number;
  findingsBySite: { siteId: string | null; site: string; count: number }[];
  findingsByPriority: Record<string, number>;
  actionsTotal: number;
  actionsByStatus: Record<string, number>;
  actionsOverdue: number;
  recentInspections: {
    id: string;
    title: string;
    status: string;
    site: string;
    submittedAt: string | null;
    inspectorName: string;
  }[];
}

/**
 * The HSE dashboard counts. Every number is computed by api.dashboard_summary in the database, under the
 * caller's own row-level policies, so the page never counts a page of rows and never counts a row the caller
 * could not list. Nothing is cached or shared between callers: two people looking at the same company can see
 * different totals, and that difference is the draft-confidentiality policy doing its job.
 */
@Injectable()
export class DashboardService {
  private readonly logger = new Logger(DashboardService.name);
  constructor(private readonly pg: PostgrestService) {}

  async summary(accessToken: string, tenantId: string): Promise<DashboardSummary> {
    const raw = await this.run(this.pg.rpcSingle<Partial<DashboardSummary>>('dashboard_summary', { p_tenant_id: tenantId }, accessToken));
    if (!raw || typeof raw !== 'object') throw new BadGatewayException('database_error');
    return {
      inspectionsTotal: Number(raw.inspectionsTotal ?? 0),
      inspectionsByStatus: raw.inspectionsByStatus ?? {},
      findingsTotal: Number(raw.findingsTotal ?? 0),
      findingsBySite: Array.isArray(raw.findingsBySite) ? raw.findingsBySite : [],
      findingsByPriority: raw.findingsByPriority ?? {},
      actionsTotal: Number(raw.actionsTotal ?? 0),
      actionsByStatus: raw.actionsByStatus ?? {},
      actionsOverdue: Number(raw.actionsOverdue ?? 0),
      recentInspections: Array.isArray(raw.recentInspections) ? raw.recentInspections : [],
    };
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
