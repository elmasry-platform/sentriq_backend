import { Injectable, Logger } from '@nestjs/common';
import { apiError } from '../common/api-error';
import { clientRequestId } from '../common/client-request-id';
import { mapDbError } from '../common/db-errors';
import { field, pick } from '../common/row';
import { normalizePostgrestError, PostgrestError, PostgrestService } from '../supabase/postgrest.service';
import { AddOperatorDto, IssueInvitationDto, ListInvitationsQuery, OperatorStatusDto, PlatformInvitationStatusDto } from './dto';
import { idOrEmail } from './identifier';

export interface OperatorDto {
  id: string | null;
  name: string | null;
  nameAr: string | null;
  email: string | null;
  role: string | null;
  mfaStatus: string | null;
  status: string | null;
  addedAt: string | null;
  lastActionEn: string | null;
  lastActionAr: string | null;
}

export interface PlatformInvitationDto {
  id: string | null;
  recipientName: string | null;
  email: string | null;
  companyId: string | null;
  companyName: string | null;
  roleScope: string | null;
  issuedAt: string | null;
  expiresAt: string | null;
  status: string | null;
  /**
   * The acceptance token, returned once at issue time. The invitee's page needs it to preview and accept, and nothing
   * else can read it: the invitation row stores only its hash.
   */
  acceptanceToken?: string | null;
}


const activeStatus = (active: boolean | undefined | null): string | null =>
  active === true ? 'active' : active === false ? 'deactivated' : null;

export function operatorDto(row: Record<string, unknown>): OperatorDto {
  return {
    // The roster RPC names the operator's identity user_id; the view names it id.
    id: field(row, 'id', 'user_id'),
    name: field(row, 'name', 'display_name'),
    nameAr: field(row, 'name_ar', 'nameAr'),
    email: field(row, 'email'),
    role: field(row, 'role', 'operator_role'),
    mfaStatus: field(row, 'mfa_status', 'mfaStatus'),
    // The roster RPC carries the boolean the table holds; the view spells it active/deactivated. Neither present is null.
    status: field(row, 'status') ?? activeStatus(pick<boolean>(row, 'active')),
    addedAt: field(row, 'added_at', 'addedAt', 'created_at'),
    lastActionEn: field(row, 'last_action_en', 'lastActionEn'),
    lastActionAr: field(row, 'last_action_ar', 'lastActionAr'),
  };
}

export function invitationDto(row: Record<string, unknown>): PlatformInvitationDto {
  return {
    id: field(row, 'id'),
    recipientName: field(row, 'recipient_name', 'recipientName'),
    email: field(row, 'email'),
    companyId: field(row, 'tenant_id', 'tenantId', 'companyId'),
    companyName: field(row, 'company_name', 'companyName'),
    roleScope: field(row, 'role_scope', 'roleScope'),
    issuedAt: field(row, 'issued_at', 'issuedAt'),
    expiresAt: field(row, 'expires_at', 'expiresAt'),
    status: field(row, 'status'),
    acceptanceToken: field(row, 'acceptanceToken', 'token'),
  };
}

/** SPEC S28/S29: the operator register and the platform invitations. Only the Platform Owner may add or deactivate a
 *  subowner, and the database raises `owner_only` for anyone else (CONTRACT §3.2), so this service never decides it. */
@Injectable()
export class PlatformOperatorsService {
  private readonly logger = new Logger(PlatformOperatorsService.name);
  constructor(private readonly pg: PostgrestService) {}

  /**
   * The roster is read through api.platform_operator_roster: iam.platform_operators has row level security on with no
   * SELECT policy, so the invoker-side view answers nothing even for the operator it is meant for. The RPC runs as
   * definer, checks the operator itself and writes its own audit row.
   */
  async listOperators(accessToken: string): Promise<OperatorDto[]> {
    const raw = await this.run(
      this.pg.rpc<{ rows?: Record<string, unknown>[] } | null>('platform_operator_roster', { p_limit: 100, p_offset: 0 }, accessToken),
    );
    const rows = Array.isArray(raw?.rows) ? (raw as { rows: Record<string, unknown>[] }).rows : [];
    return rows.map(operatorDto);
  }

  /**
   * SPEC S29. `api.platform_operator_add` has three answers, not two: `owner_only` for a caller who is not the Platform
   * Owner, `email_exists` for an address already on the roster, and `validation_failed` for an address with no
   * `auth.users` row. The database does not create identities, so that third answer is not a field error: the operator
   * has to be invited first, and the route says so with its own code instead of a generic validation failure.
   */
  async addOperator(accessToken: string, d: AddOperatorDto): Promise<OperatorDto> {
    let created: Record<string, unknown> | string | null;
    try {
      created = await this.pg.rpcSingle<Record<string, unknown> | string>('platform_operator_add', {
        p_name: d.name.trim(),
        p_email: d.email.trim().toLowerCase(),
      }, accessToken);
    } catch (e) {
      // The DTO has already validated the body, so the only `validation_failed` this function raises is that address.
      const error = normalizePostgrestError(e);
      if (error instanceof PostgrestError && error.message === 'validation_failed') throw apiError('operator_invitation_required');
      throw mapDbError(error, this.logger);
    }
    const id = typeof created === 'string' ? created : field(created, 'id');
    return this.oneOperator(accessToken, id);
  }

  /** SPEC S29. The operator is named by id or by email, exactly one of the two; the database resolves the address. */
  async setOperatorStatus(accessToken: string, operatorRef: string, d: OperatorStatusDto): Promise<OperatorDto> {
    const { id, email } = idOrEmail(operatorRef, 'id');
    const changed = await this.run(
      this.pg.rpcSingle<Record<string, unknown> | null>('platform_operator_status', {
        p_operator: id,
        p_status: d.status,
        p_operator_email: email,
      }, accessToken),
    );
    const operatorId = field(changed, 'id') ?? id;
    if (!operatorId) throw apiError('not_found');
    return this.oneOperator(accessToken, operatorId);
  }

  /**
   * The platform invitation register is read through api.platform_list_invitations. It used to read the
   * `v_platform_invitations` view, which still points at iam.platform_invitations: the table nothing accepts from. So
   * every invitation issued since 202612150059 was invisible here, and the rows the view did carry had no token and
   * no company name.
   */
  async listInvitations(accessToken: string, q: ListInvitationsQuery): Promise<PlatformInvitationDto[]> {
    const rows = await this.invitationRows(accessToken);
    const filtered = q.status ? rows.filter((row) => field(row, 'status') === q.status) : rows;
    return filtered.map(invitationDto);
  }

  /**
   * A fresh acceptance token for one pending platform invitation. The database rotates the hash and returns the new
   * token; this service never mints or stores one. The database refuses an accepted, revoked or expired invitation
   * rather than reviving it.
   */
  async invitationLink(accessToken: string, id: string): Promise<{ id: string; token: string; email: string; companyId: string | null; companyName: string | null; expiresAt: string | null }> {
    const row = await this.run(
      this.pg.rpcSingle<Record<string, unknown> | null>('platform_invitation_link', { p_invitation: id }, accessToken),
    );
    if (!row) throw apiError('not_found');
    return {
      id: String(field(row, 'id') ?? id),
      token: String(field(row, 'token') ?? ''),
      email: String(field(row, 'email') ?? ''),
      companyId: (field(row, 'companyId') as string | null) ?? null,
      companyName: (field(row, 'companyName') as string | null) ?? null,
      expiresAt: (field(row, 'expiresAt') as string | null) ?? null,
    };
  }

  async issueInvitation(accessToken: string, d: IssueInvitationDto, idempotencyKey: string): Promise<PlatformInvitationDto> {
    const created = await this.run(
      this.pg.rpcSingle<Record<string, unknown> | string>('platform_invitation_issue', {
        p_recipient_name: d.recipientName.trim(),
        p_email: d.email.trim().toLowerCase(),
        p_tenant: d.companyId,
        p_role_scope: d.roleScope,
        p_client_request_id: clientRequestId(idempotencyKey),
      }, accessToken),
    );
    // The function answers the whole invitation, token included. Reading it back afterwards answered 404 for every
    // invitation this call had just created, because that read went to the old iam.platform_invitations table.
    const row = typeof created === 'string' ? null : created;
    if (!row) throw apiError('not_found');
    return invitationDto(row);
  }

  /**
   * SPEC S29. The invitation is named by id, or by the recipient's address together with the company: an address is only
   * unique inside one company, so the email form needs `companyId` in the body.
   */
  async setInvitationStatus(accessToken: string, invitationRef: string, d: PlatformInvitationStatusDto): Promise<PlatformInvitationDto> {
    const { id, email } = idOrEmail(invitationRef, 'id');
    if (!id && !d.companyId) {
      throw apiError('validation_failed', { fields: [{ field: 'companyId', constraints: ['companyId is required with an email address'] }] });
    }
    const changed = await this.run(
      this.pg.rpcSingle<Record<string, unknown> | null>('platform_invitation_set_status', {
        p_invitation: id,
        p_status: d.status,
        p_email: email,
        p_tenant: id ? null : d.companyId ?? null,
      }, accessToken),
    );
    const invitationId = field(changed, 'id') ?? id;
    if (!invitationId) throw apiError('not_found');
    const rows = await this.invitationRows(accessToken);
    const row = rows.find((candidate) => field(candidate, 'id') === invitationId);
    if (!row) throw apiError('not_found');
    return invitationDto(row);
  }

  /** Every page of api.platform_list_invitations, newest first, in the shape invitationDto reads. */
  private async invitationRows(accessToken: string): Promise<Record<string, unknown>[]> {
    const out: Record<string, unknown>[] = [];
    for (let offset = 0; offset < 5000; offset += 100) {
      const result = await this.run(
        this.pg.rpcSingle<Record<string, unknown> | Record<string, unknown>[]>('platform_list_invitations', { p_limit: 100, p_offset: offset }, accessToken),
      );
      const page = Array.isArray(result) ? result : ((result?.rows as Record<string, unknown>[] | undefined) ?? []);
      out.push(...page);
      if (page.length < 100) break;
    }
    return out;
  }

  private async oneOperator(accessToken: string, id: string | null | undefined): Promise<OperatorDto> {
    const rows = await this.run(
      this.pg.select<Record<string, unknown>[]>('v_platform_operators', { id: `eq.${id}`, select: '*', limit: '1' }, accessToken),
    );
    const row = rows[0];
    if (!row) throw apiError('not_found');
    return operatorDto(row);
  }

  /** True only for the Platform Owner, as the database answers it. Used by the route that must not even list for others. */
  async isOwner(accessToken: string): Promise<boolean> {
    const row = await this.run(
      this.pg.select<Record<string, unknown>[]>('v_platform_operators', { role: 'eq.platform_owner', status: 'eq.active', select: 'id', limit: '1' }, accessToken),
    );
    return Array.isArray(row) && row.length > 0 && pick<boolean>(row[0], 'self') !== false;
  }

  private async run<T>(p: Promise<T>): Promise<T> {
    try {
      return await p;
    } catch (e) {
      throw mapDbError(e, this.logger);
    }
  }
}
