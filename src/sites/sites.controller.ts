import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Req, UseFilters, UseGuards } from '@nestjs/common';
import { ApiErrorFilter } from '../common/api-error';
import { CapabilityGuard, RequireCapability } from '../common/capability.guard';
import { tenantIdOf } from '../common/tenant';
import { AuthenticatedRequest, SupabaseAuthGuard } from '../identity/supabase-auth.guard';
import { CreateSiteDto, ListSitesQuery, UpdateSiteDto } from '../structure/dto';
import { SitesService } from './sites.service';

const tok = (r: AuthenticatedRequest) => r.accessToken as string;

/** CONTRACT.md §4.1: the site register. Reads need membership only (the database's row policy decides); writes need manage_structure. */
@Controller('v1/sites')
@UseGuards(SupabaseAuthGuard, CapabilityGuard)
@UseFilters(ApiErrorFilter)
export class SitesController {
  constructor(private readonly sites: SitesService) {}

  @Get()
  list(@Req() req: AuthenticatedRequest, @Query() q: ListSitesQuery) {
    return this.sites.list(tok(req), requireTenant(req), q);
  }

  @Get(':id')
  get(@Req() req: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.sites.get(tok(req), requireTenant(req), id);
  }

  @Post()
  @HttpCode(201)
  @RequireCapability('manage_structure', 'write')
  create(@Req() req: AuthenticatedRequest, @Body() d: CreateSiteDto) {
    return this.sites.create(tok(req), requireTenant(req), d);
  }

  @Patch(':id')
  @RequireCapability('manage_structure', 'write')
  update(@Req() req: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() d: UpdateSiteDto) {
    return this.sites.update(tok(req), requireTenant(req), id, d);
  }
}

/** Reads the active company once; the CapabilityGuard already resolved and cached it for the guarded routes. */
function requireTenant(req: AuthenticatedRequest): string {
  return tenantIdOf(req);
}
