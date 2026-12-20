import { Injectable, Logger } from '@nestjs/common';
import { apiError } from '../common/api-error';
import { mapDbError } from '../common/db-errors';
import { field } from '../common/row';
import { PostgrestService } from '../supabase/postgrest.service';
import { entitlementDto, exceptionDto, EntitlementDto, ExceptionDtoOut } from '../platform/companies.service';
import { CreateAccessRuleDto, CreateInvitationDto, ListAccessRulesQuery, ListInvitationsQuery, UpdateAccessRuleDto } from './dto';

export interface AccessRuleDto {
  id: string | null;
  personId: string | null;
  capabilityKey: string | null;
  capabilityLabel: string | null;
  capabilityLabelAr: string | null;
  scopeType: string | null;
  scopeDetail: string | null;
  scopeDetailAr: string | null;
  rule: string | null;
  explicitDenyReason: string | null;
  explicitDenyReasonAr: string | null;
}

/** One row of api.list_permission_catalog: the key that identifies a capability, its module, its feature and both names. */
export interface CatalogueEntryDto {
  permissionKey: string | null;
  moduleKey: string | null;
  featureKey: string | null;
  labelEn: string | null;
  labelAr: string | null;
  moduleLabelEn: string | null;
  moduleLabelAr: string | null;
}

export function catalogueEntryDto(row: Record<string, unknown>): CatalogueEntryDto {
  return {
    permissionKey: field(row, 'permission_key', 'permissionKey'),
    moduleKey: field(row, 'module_key', 'moduleKey'),
    featureKey: field(row, 'feature_key', 'featureKey'),
    // The catalogue's own labels, untouched: the Arabic name is the label and the key is the identifier.
    labelEn: field(row, 'label', 'labelEn'),
    labelAr: field(row, 'label_ar', 'labelAr'),
    // The module's own name comes from the same row, so the client needs no module map of its own.
    moduleLabelEn: field(row, 'module_label', 'moduleLabelEn'),
    moduleLabelAr: field(row, 'module_label_ar', 'moduleLabelAr'),
  };
}

export interface CompanyInvitationDto {
  id: string | null;
  recipientName: string | null;
  email: string | null;
  roleLabel: string | null;
  siteScope: string | null;
  issuedDate: string | null;
  expiresDate: string | null;
  status: string | null;
}


export function accessRuleDto(row: Record<string, unknown>): AccessRuleDto {
  return {
    id: field(row, 'id'),
    personId: field(row, 'person_id', 'personId'),
    capabilityKey: field(row, 'capability_key', 'capabilityKey'),
    capabilityLabel: field(row, 'capability_label', 'capabilityLabel'),
    // The catalogue's Arabic name for the key, shown as the primary label with capabilityKey beside it as the identifier.
    capabilityLabelAr: field(row, 'capability_label_ar', 'capabilityLabelAr'),
    scopeType: field(row, 'scope_type', 'scopeType'),
    scopeDetail: field(row, 'scope_detail', 'scopeDetail'),
    scopeDetailAr: field(row, 'scope_detail_ar', 'scopeDetailAr'),
    rule: field(row, 'rule', 'rule_state'),
    explicitDenyReason: field(row, 'explicit_deny_reason', 'explicitDenyReason'),
    explicitDenyReasonAr: field(row, 'explicit_deny_reason_ar', 'explicitDenyReasonAr'),
  };
}

export function companyInvitationDto(row: Record<string, unknown>): CompanyInvitationDto {
  return {
    id: field(row, 'id'),
    recipientName: field(row, 'recipient_name', 'recipientName'),
    email: field(row, 'email'),
    roleLabel: field(row, 'role_label', 'roleLabel'),
    siteScope: field(row, 'site_scope', 'siteScope'),
    issuedDate: field(row, 'issued_date', 'issuedDate'),
    expiresDate: field(row, 'expires_date', 'expiresDate'),
    status: field(row, 'status'),
  };
}

/**
 * CONTRACT.md §4.3: the Company Access screen's rules and invitations, and the read-only module view. Every write is a
 * database function: `company_access_rule_set` (202612180112) refuses a deny without a reason, a key the catalogue does
 * not carry and a scope it cannot grant, and the invitation functions keep the 14-day expiry (SPEC §7.6) in one place.
 */
@Injectable()
export class AccessService {
  private readonly logger = new Logger(AccessService.name);
  constructor(private readonly pg: PostgrestService) {}

  async accessRules(accessToken: string, tenantId: string, q: ListAccessRulesQuery): Promise<AccessRuleDto[]> {
    const query: Record<string, string> = { workspaceId: `eq.${tenantId}`, select: '*', order: 'capability_key.asc' };
    if (q.personId) {
      // The screen holds a person id; the rules are keyed on the membership. A person with no membership carries no
      // rules, so the answer is an empty list rather than a refusal: reading is not the place to argue about that.
      const membership = await this.membershipOf(accessToken, tenantId, q.personId);
      if (!membership) return [];
      query.person_id = `eq.${membership}`;
    }
    const rows = await this.run(this.pg.select<Record<string, unknown>[]>('v_company_access_rules', query, accessToken));
    return rows.map(accessRuleDto);
  }

  /**
   * The journey is people-centric: GET /v1/people hands out person ids, and every other screen names a person. The
   * access-rule functions key their subject on the membership, which the rest of the API never exposes. Resolve one to
   * the other here, once, so no caller has to know the difference. Null means the person exists but carries no
   * membership in this company - the honest state for a directory entry that has not been given access yet.
   */
  private async membershipOf(accessToken: string, tenantId: string, personId: string): Promise<string | null> {
    const rows = await this.run(
      this.pg.select<Record<string, unknown>[]>('v_people', { workspaceId: `eq.${tenantId}`, id: `eq.${personId}`, select: 'id,membership_id', limit: '1' }, accessToken),
    );
    const row = rows[0];
    if (!row) throw apiError('not_found');
    return field(row, 'membership_id', 'membershipId');
  }

  /**
   * PATCH /v1/access-rules/:id: the same writer the create uses. api.company_access_rule_set (202612180112) owns
   * iam.company_access_rules, so `inherited` means one thing on both routes - the row is deleted and the person drops
   * off the list - instead of the third stored state api.set_company_access_rule leaves behind. That older function is
   * left in place for whatever else calls it; this route no longer does.
   */
  async updateRule(accessToken: string, tenantId: string, id: string, d: UpdateAccessRuleDto): Promise<AccessRuleDto> {
    const reason = d.explicitDenyReason?.trim() || null;
    if (d.rule === 'denied' && !reason) throw apiError('deny_reason_required');
    const current = await this.run(
      this.pg.select<Record<string, unknown>[]>('v_company_access_rules', { workspaceId: `eq.${tenantId}`, id: `eq.${id}`, select: '*', limit: '1' }, accessToken),
    );
    const existing = current[0];
    if (!existing) throw apiError('not_found');
    const rule = accessRuleDto(existing);
    await this.run(
      this.pg.rpcSingle<Record<string, unknown>>('company_access_rule_set', {
        p_tenant_id: tenantId,
        p_person_id: rule.personId,
        p_capability_key: rule.capabilityKey,
        p_scope_type: rule.scopeType ?? 'company',
        p_scope_id: field(existing, 'scope_id', 'scopeId'),
        p_rule: d.rule,
        p_reason: reason,
        // The rule keeps its own expiry across a state change: the function rewrites expires_at from this argument.
        p_expires_at: field(existing, 'expires_at', 'expiresAt'),
      }, accessToken),
    );
    // The row is gone once inherited is written, so the answer is the rule the screen asked for rather than a re-read.
    if (d.rule === 'inherited') {
      return { ...rule, rule: 'inherited', explicitDenyReason: null, explicitDenyReasonAr: null };
    }
    const rows = await this.run(
      this.pg.select<Record<string, unknown>[]>('v_company_access_rules', { workspaceId: `eq.${tenantId}`, id: `eq.${id}`, select: '*', limit: '1' }, accessToken),
    );
    const row = rows[0];
    if (!row) throw apiError('not_found');
    return accessRuleDto(row);
  }

  /**
   * POST /v1/access-rules: create the rule the screen shows. api.company_access_rule_set (202612180112) is the only
   * writer. It checks iam.access_rules.manage through private.journey_can, refuses a deny without a reason, a key the
   * catalogue does not carry, and a person who is not a membership of this company, and stores the expiry as given.
   * The write answers the new row's id, and the row itself is read back through the same view the list uses so the
   * response carries the catalogue's names rather than a second spelling of them.
   */
  async createRule(accessToken: string, tenantId: string, d: CreateAccessRuleDto): Promise<AccessRuleDto> {
    const reason = d.explicitDenyReason?.trim() || null;
    if (d.rule === 'denied' && !reason) throw apiError('deny_reason_required');
    const membership = await this.membershipOf(accessToken, tenantId, d.personId);
    // The person exists in the directory but has no access to the company, so there is no membership to carry a rule.
    // Refused with its own code, because "not found" would be a lie about a person the caller can see.
    if (!membership) throw apiError('person_without_membership');
    const created = await this.run(
      this.pg.rpcSingle<Record<string, unknown>>('company_access_rule_set', {
        p_tenant_id: tenantId,
        p_person_id: membership,
        p_capability_key: d.capabilityKey,
        p_scope_type: d.scopeType ?? 'company',
        p_scope_id: d.scopeId ?? null,
        p_rule: d.rule,
        p_reason: reason,
        p_expires_at: d.expiresAt ?? null,
      }, accessToken),
    );
    const id = field(created, 'id');
    if (!id) throw apiError('not_found');
    const rows = await this.run(
      this.pg.select<Record<string, unknown>[]>('v_company_access_rules', { workspaceId: `eq.${tenantId}`, id: `eq.${id}`, select: '*', limit: '1' }, accessToken),
    );
    const row = rows[0];
    if (!row) throw apiError('not_found');
    return accessRuleDto(row);
  }

  async invitations(accessToken: string, tenantId: string, q: ListInvitationsQuery): Promise<CompanyInvitationDto[]> {
    const query: Record<string, string> = { workspaceId: `eq.${tenantId}`, select: '*', order: 'issued_date.desc' };
    if (q.status) query.status = `eq.${q.status}`;
    const rows = await this.run(this.pg.select<Record<string, unknown>[]>('v_company_invitations', query, accessToken));
    return rows.map(companyInvitationDto);
  }

  async createInvitation(accessToken: string, tenantId: string, d: CreateInvitationDto): Promise<CompanyInvitationDto> {
    const id = await this.run(
      this.pg.rpcSingle<string>('company_invitation_create', {
        p_tenant_id: tenantId,
        p_recipient_name: d.recipientName.trim(),
        p_email: d.email.trim().toLowerCase(),
        p_role_label: d.roleLabel.trim(),
        p_site_scope: d.siteScope?.trim() || null,
      }, accessToken),
    );
    return this.oneInvitation(accessToken, tenantId, typeof id === 'string' ? id : field(id, 'id'));
  }

  async resendInvitation(accessToken: string, tenantId: string, id: string): Promise<CompanyInvitationDto> {
    const refreshed = await this.run(
      this.pg.rpcSingle<string | Record<string, unknown>>('company_invitation_resend', { p_tenant_id: tenantId, p_invitation: id }, accessToken),
    );
    const newId = typeof refreshed === 'string' ? refreshed : field(refreshed, 'id') ?? id;
    return this.oneInvitation(accessToken, tenantId, newId);
  }

  /**
   * GET /v1/access-rules/catalogue: the capability catalogue the access screen offers, so it can name each capability
   * instead of showing a raw key. The RPC decides who may read it (platform operators and company superadmins) and
   * raises `permission_catalog_not_allowed` for anyone else, which answers 403 capability_denied like every other
   * capability refusal.
   */
  async catalogue(accessToken: string): Promise<CatalogueEntryDto[]> {
    const rows = await this.run(
      this.pg.rpc<Record<string, unknown>[]>('list_permission_catalog', {}, accessToken),
    );
    return (Array.isArray(rows) ? rows : []).map(catalogueEntryDto);
  }

  async entitlements(accessToken: string, tenantId: string): Promise<EntitlementDto[]> {
    const rows = await this.run(
      this.pg.select<Record<string, unknown>[]>('v_company_entitlements', { tenant_id: `eq.${tenantId}`, select: '*', order: 'module_key.asc' }, accessToken),
    );
    return rows.map(entitlementDto);
  }

  async exceptions(accessToken: string, tenantId: string): Promise<ExceptionDtoOut[]> {
    const rows = await this.run(
      this.pg.select<Record<string, unknown>[]>('v_superadmin_exceptions', { tenant_id: `eq.${tenantId}`, select: '*', order: 'expires_date.asc' }, accessToken),
    );
    return rows.map(exceptionDto);
  }

  private async oneInvitation(accessToken: string, tenantId: string, id: string | null | undefined): Promise<CompanyInvitationDto> {
    const rows = await this.run(
      this.pg.select<Record<string, unknown>[]>('v_company_invitations', { workspaceId: `eq.${tenantId}`, id: `eq.${id}`, select: '*', limit: '1' }, accessToken),
    );
    const row = rows[0];
    if (!row) throw apiError('not_found');
    return companyInvitationDto(row);
  }

  private async run<T>(p: Promise<T>): Promise<T> {
    try {
      return await p;
    } catch (e) {
      throw mapDbError(e, this.logger);
    }
  }
}
