import { BadGatewayException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PostgrestError, PostgrestService } from '../supabase/postgrest.service';
import { DEFAULT_LIST_LIMIT, ListInspectionsQuery } from './read.dto';

/**
 * Thin reads over the api views (security_invoker: the caller's own RLS decides every row; user token forwarded, no service key).
 * Column names are the views' real names (DB read contracts). Known gaps, not hidden:
 *  - no review queue view or function exists: use list with status=submitted,in_review;
 *  - v_inspection_reviews has no flagged_question_ids (they are in history for return events);
 *  - v_findings has no photo_refs, and needs findings.read: a reviewer with only the review key sees ZERO findings (DE decision pending);
 *  - v_inspection_history exists only after DB 062 and uses snake_case tenant_id; the view has no ORDER BY, so we sort by createdAt.
 */
const LIST_COLUMNS = ['id', 'workspaceId', 'siteId', 'templateId', 'templateVersion', 'title', 'inspectorId', 'inspectorMembershipId', 'status', 'currentStage', 'revision', 'createdAt', 'submittedAt', 'updatedAt'].join(',');

@Injectable()
export class InspectionReadService {
  constructor(private readonly pg: PostgrestService) {}

  private fail(e: unknown): Error {
    if (e instanceof PostgrestError && (e.code === '42501' || e.status === 401 || e.status === 403)) return new ForbiddenException({ code: 'forbidden' });
    return new BadGatewayException('database_error');
  }
  private async run<T>(p: Promise<T>): Promise<T> { try { return await p; } catch (e) { throw this.fail(e); } }

  /** List WITHOUT answers (they can be large); the detail route returns them. */
  list(token: string, q: ListInspectionsQuery) {
    const query: Record<string, string> = {
      select: LIST_COLUMNS, workspaceId: `eq.${q.tenantId}`, order: 'updatedAt.desc,id.desc', limit: String(q.limit ?? DEFAULT_LIST_LIMIT), offset: String(q.offset ?? 0),
    };
    if (q.siteId) query.siteId = `eq.${q.siteId}`;
    if (q.status?.length) query.status = `in.(${q.status.join(',')})`;
    return this.run(this.pg.select<unknown[]>('v_inspections', query, token));
  }
  /** Detail with the full answers. An invisible row and a missing row give the same 404. */
  async get(token: string, id: string) {
    const rows = await this.run(this.pg.select<unknown[]>('v_inspections', { select: '*', id: `eq.${id}`, limit: '1' }, token));
    if (!rows.length) throw new NotFoundException({ code: 'inspection_not_found' });
    return rows[0];
  }
  reviews(token: string, id: string) {
    return this.run(this.pg.select<unknown[]>('v_inspection_reviews', { select: '*', inspectionId: `eq.${id}`, order: 'at.asc,id.asc' }, token));
  }
  history(token: string, id: string) {
    return this.run(this.pg.select<unknown[]>('v_inspection_history', { select: '*', inspectionId: `eq.${id}`, order: 'createdAt.asc,id.asc' }, token));
  }
  findings(token: string, id: string) {
    return this.run(this.pg.select<unknown[]>('v_findings', { select: '*', inspectionId: `eq.${id}`, order: 'createdAt.asc,id.asc' }, token));
  }
}
