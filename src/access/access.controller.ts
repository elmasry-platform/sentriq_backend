import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Req, UseFilters, UseGuards } from '@nestjs/common';
import { ApiErrorFilter } from '../common/api-error';
import { CapabilityGuard, RequireCapability } from '../common/capability.guard';
import { tenantIdOf } from '../common/tenant';
import { AuthenticatedRequest, SupabaseAuthGuard } from '../identity/supabase-auth.guard';
import { AccessService } from './access.service';
import { CreateAccessRuleDto, CreateInvitationDto, ListAccessRulesQuery, ListInvitationsQuery, UpdateAccessRuleDto } from './dto';

const tok = (r: AuthenticatedRequest) => r.accessToken as string;
const tenant = (r: AuthenticatedRequest) => tenantIdOf(r);

/** CONTRACT.md §4.3: the delegation envelope, the invitations and the company's module view. */
@Controller('v1')
@UseGuards(SupabaseAuthGuard, CapabilityGuard)
@UseFilters(ApiErrorFilter)
export class AccessController {
  constructor(private readonly s: AccessService) {}

  @Get('access-rules')
  rules(@Req() r: AuthenticatedRequest, @Query() q: ListAccessRulesQuery) {
    return this.s.accessRules(tok(r), tenant(r), q).then((items) => ({ items }));
  }

  /**
   * The capability catalogue the access screen offers, read-only. Guarded exactly like GET /v1/access-rules: a signed-in
   * member reaches the route and the database decides who may see the catalogue.
   */
  @Get('access-rules/catalogue')
  catalogue(@Req() r: AuthenticatedRequest) {
    return this.s.catalogue(tok(r)).then((items) => ({ items }));
  }

  @Patch('access-rules/:id')
  @RequireCapability('manage_company_access', 'write')
  updateRule(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() d: UpdateAccessRuleDto) {
    return this.s.updateRule(tok(r), tenant(r), id, d);
  }

  /**
   * Create the rule the Access screen shows. api.company_access_rule_set is the only writer, so authority
   * (iam.access_rules.manage), the deny reason, the catalogue key, the scope target and the expiry are all decided
   * there, and a refusal arrives as the same capability_denied or validation_failed every other route answers.
   */
  @Post('access-rules')
  @HttpCode(201)
  @RequireCapability('manage_company_access', 'write')
  createRule(@Req() r: AuthenticatedRequest, @Body() d: CreateAccessRuleDto) {
    return this.s.createRule(tok(r), tenant(r), d);
  }

  @Get('company-invitations')
  invitations(@Req() r: AuthenticatedRequest, @Query() q: ListInvitationsQuery) {
    return this.s.invitations(tok(r), tenant(r), q).then((items) => ({ items }));
  }

  @Post('company-invitations')
  @HttpCode(201)
  @RequireCapability('manage_company_access', 'write')
  invite(@Req() r: AuthenticatedRequest, @Body() d: CreateInvitationDto) {
    return this.s.createInvitation(tok(r), tenant(r), d);
  }

  @Post('company-invitations/:id/resend')
  @HttpCode(200)
  @RequireCapability('manage_company_access', 'write')
  resend(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.s.resendInvitation(tok(r), tenant(r), id);
  }

  @Get('company/entitlements')
  @RequireCapability('view_company_entitlements', 'read')
  entitlements(@Req() r: AuthenticatedRequest) {
    return this.s.entitlements(tok(r), tenant(r)).then((items) => ({ items }));
  }

  @Get('company/exceptions')
  @RequireCapability('view_company_entitlements', 'read')
  exceptions(@Req() r: AuthenticatedRequest) {
    return this.s.exceptions(tok(r), tenant(r)).then((items) => ({ items }));
  }
}
