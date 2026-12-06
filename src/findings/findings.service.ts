import { BadGatewayException, ForbiddenException, HttpException, Injectable, Logger } from '@nestjs/common';
import { DatabaseTimeoutException, isDbTimeout, normalizePostgrestError, PostgrestError, PostgrestService } from '../supabase/postgrest.service';
import { ListFindingsQuery } from '../actions/dto';

/** One row of api.v_findings, named exactly as the view names it. */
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
}

export const FINDINGS_PROFILE = 'api';
export const FINDINGS_VIEW = 'v_findings';
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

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

  async list(accessToken: string, q: ListFindingsQuery): Promise<FindingRow[]> {
    const query: Record<string, string> = {
      workspaceId: `eq.${q.tenantId}`,
      select: '*',
      order: 'createdAt.desc',
      limit: String(Math.min(q.limit ?? DEFAULT_LIMIT, MAX_LIMIT)),
      offset: String(q.offset ?? 0),
    };
    if (q.inspectionId) query.inspectionId = `eq.${q.inspectionId}`;
    if (q.status) query.status = `eq.${q.status}`;
    const rows = await this.run(this.pg.select<FindingRow[]>(FINDINGS_VIEW, query, accessToken, FINDINGS_PROFILE));
    return Array.isArray(rows) ? rows : [];
  }

  private fail(rawError: unknown): Error {
    const e = normalizePostgrestError(rawError);
    if (e instanceof HttpException) return e;
    if (!(e instanceof PostgrestError)) return e instanceof Error ? e : new Error('unknown_error');
    if (e.code === '42501' || e.status === 401 || e.status === 403) return new ForbiddenException({ code: 'forbidden' });
    if (isDbTimeout(e)) return new DatabaseTimeoutException(false);
    this.logger.warn(`database_error code=${e.code ?? e.status}`);
    return new BadGatewayException('database_error');
  }

  private async run<T>(p: Promise<T>): Promise<T> {
    try {
      return await p;
    } catch (e) {
      throw this.fail(e);
    }
  }
}
