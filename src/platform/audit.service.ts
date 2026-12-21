import { Injectable } from '@nestjs/common';
import { field } from '../common/row';
import { PostgrestService } from '../supabase/postgrest.service';

export interface AuditActorDto {
  id: string | null;
  name: string | null;
  email: string | null;
  /** The actor's platform role when the actor is an operator, null otherwise. */
  platformRole: string | null;
  /** platform_operator when the actor is on the operator roster, unverified when the id resolves to nobody. */
  kind: 'platform_operator' | 'unverified';
}

export interface AuditEventDto {
  id: string | null;
  at: string | null;
  action: string | null;
  outcome: string | null;
  company: { id: string | null; name: string | null; code: string | null } | null;
  actor: AuditActorDto;
  recordType: string | null;
  recordId: string | null;
  summary: Record<string, unknown>;
  /**
   * The correlation handle for this row: the audit event's own identity. It is assigned by the database identity
   * column and never reused, which is what makes a row referable after the fact. audit.events.request_id exists but
   * nothing writes it on the company-entry path yet, so the screen does not pretend to show one.
   */
  correlationId: string | null;
  /**
   * The operator's own words for the change, when the database recorded one. `api.platform_company_status` writes a
   * note with the status change, so a suspension reads as the operator described it rather than only as its action key.
   */
  note: string | null;
}

@Injectable()
export class PlatformAuditService {
  constructor(private readonly pg: PostgrestService) {}

  /**
   * Read-only. `v_platform_audit_events` carries platform events; `platform_operator_roster` provides the actor identity
   * and role through the same audited definer RPC used by the operator register; `v_platform_company_names` resolves the company.
   * instead of a bare uuid, and nothing is written to the database to make the screen work.
   *
   * There is no mutation path: this service only ever calls `select`, and the table behind the view has no write
   * policy for `authenticated`.
   */
  async page(accessToken: string, q: { action?: string; limit?: number }): Promise<AuditEventDto[]> {
    const limit = q.limit ?? 50;
    const query: Record<string, string> = { select: '*', order: 'at.desc', limit: String(limit) };
    if (q.action) query.action = `eq.${q.action}`;

    const rows = await this.pg.select<Record<string, unknown>[]>('v_platform_audit_events', query, accessToken);
    if (rows.length === 0) return [];

    const [roster, companies] = await Promise.all([
      this.pg.rpc<{ rows?: Record<string, unknown>[] } | null>(
        'platform_operator_roster',
        { p_limit: 100, p_offset: 0 },
        accessToken,
      ),
      this.pg.select<Record<string, unknown>[]>('v_platform_company_names', { select: 'id,code,name', limit: '200' }, accessToken),
    ]);
    // The invoker-side operator view is not readable under iam.platform_operators RLS. Use the audited definer roster
    // RPC, and index its user_id column (the roster's identity key) against audit.actor_user_id.
    const operators = Array.isArray(roster?.rows) ? roster.rows : [];
    const operatorById = new Map<string, Record<string, unknown>>();
    for (const row of operators) {
      const id = field(row, 'id', 'user_id');
      if (id) operatorById.set(id, row);
    }
    const companyById = new Map<string, Record<string, unknown>>();
    for (const row of companies) {
      const id = field(row, 'id');
      if (id) companyById.set(id, row);
    }

    return rows.map((row) => {
      const actorId = field(row, 'actorId', 'actor_id');
      const operator = actorId ? operatorById.get(actorId) : undefined;
      const companyId = field(row, 'workspaceId', 'workspace_id');
      const company = companyId ? companyById.get(companyId) : undefined;
      const summary = row.summary;
      return {
        id: field(row, 'id'),
        at: field(row, 'at', 'created_at'),
        action: field(row, 'action', 'action_key'),
        outcome: outcomeOf(summary),
        company: companyId
          ? { id: companyId, name: company ? field(company, 'name') : null, code: company ? field(company, 'code') : null }
          : null,
        actor: {
          id: actorId,
          name: operator ? field(operator, 'name') : null,
          email: operator ? field(operator, 'email') : null,
          platformRole: operator ? field(operator, 'role', 'operator_role') : null,
          kind: operator ? 'platform_operator' : 'unverified',
        },
        recordType: field(row, 'recordType', 'record_type'),
        recordId: field(row, 'recordId', 'record_id'),
        summary: summary && typeof summary === 'object' && !Array.isArray(summary) ? (summary as Record<string, unknown>) : {},
        correlationId: field(row, 'id'),
        note: field(row, 'note'),
      };
    });
  }
}

/**
 * A persisted row means the write passed every guard: the entry function raises before it inserts. So the outcome is
 * what the writer stored, or `succeeded` - never a state invented here.
 */
function outcomeOf(summary: unknown): string {
  if (summary && typeof summary === 'object' && !Array.isArray(summary)) {
    const stored = (summary as Record<string, unknown>).outcome;
    if (typeof stored === 'string' && stored.trim()) return stored;
  }
  return 'succeeded';
}
