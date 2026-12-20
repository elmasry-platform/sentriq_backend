import { Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Req, UseFilters, UseGuards } from '@nestjs/common';
import { ApiErrorFilter } from '../common/api-error';
import { CapabilityGuard, RequirePlatformOperator } from '../common/capability.guard';
import { AuthenticatedRequest, SupabaseAuthGuard } from '../identity/supabase-auth.guard';
import { CompanyStatusDto, EntitlementPatchDto, ExceptionDto, ListCompaniesQuery, ProvisionCompanyDto, UpdateCompanyDto } from './dto';
import { PlatformCompaniesService, requireIdempotencyKey } from './companies.service';

const tok = (r: AuthenticatedRequest) => r.accessToken as string;

/** CONTRACT.md §3.1: the tenant control plane. Reads are open to any active operator; mutations need manage_platform_tenants. */
@Controller('v1/platform/companies')
@UseGuards(SupabaseAuthGuard, CapabilityGuard)
@UseFilters(ApiErrorFilter)
export class PlatformCompaniesController {
  constructor(private readonly s: PlatformCompaniesService) {}

  @Get()
  @RequirePlatformOperator('read')
  list(@Req() r: AuthenticatedRequest, @Query() q: ListCompaniesQuery) {
    return this.s.list(tok(r), q);
  }

  @Get(':id')
  @RequirePlatformOperator('read')
  get(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.s.get(tok(r), id);
  }

  @Post()
  @HttpCode(201)
  @RequirePlatformOperator('write')
  provision(@Req() r: AuthenticatedRequest, @Body() d: ProvisionCompanyDto, @Headers('idempotency-key') key?: string) {
    return this.s.provision(tok(r), d, requireIdempotencyKey(key));
  }

  @Patch(':id')
  @RequirePlatformOperator('write')
  update(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() d: UpdateCompanyDto) {
    return this.s.update(tok(r), id, d);
  }

  @Patch(':id/status')
  @RequirePlatformOperator('write')
  status(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() d: CompanyStatusDto) {
    return this.s.setStatus(tok(r), id, d);
  }

  /**
   * The platform owner enters a company it does not belong to, read-only. The database owns the rule: it refuses
   * anyone who is not the owner, refuses a company that is not active, writes the audit event that makes the entry
   * attributable, and answers the company it entered. The route carries nothing but the caller's token.
   */
  @Post(':id/enter')
  @HttpCode(200)
  @RequirePlatformOperator('read')
  enter(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.s.enterCompany(tok(r), id);
  }

  @Get(':id/entitlements')
  @RequirePlatformOperator('read')
  entitlements(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.s.entitlements(tok(r), id).then((items) => ({ items }));
  }

  /** `:entitlement` is the entitlement id or the module key the module screen shows (`hse`, `hazards_risk`, ...). */
  @Patch(':id/entitlements/:entitlement')
  @RequirePlatformOperator('write')
  patchEntitlement(
    @Req() r: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('entitlement') entitlement: string,
    @Body() d: EntitlementPatchDto,
  ) {
    return this.s.patchEntitlement(tok(r), id, entitlement, d);
  }

  @Get(':id/exceptions')
  @RequirePlatformOperator('read')
  exceptions(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.s.exceptions(tok(r), id).then((items) => ({ items }));
  }

  @Post(':id/exceptions')
  @HttpCode(201)
  @RequirePlatformOperator('write')
  createException(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() d: ExceptionDto) {
    return this.s.createException(tok(r), id, d);
  }
}
