import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Query, Req, UseFilters, UseGuards } from '@nestjs/common';
import { ApiErrorFilter } from '../common/api-error';
import { CapabilityGuard, RequireCapability } from '../common/capability.guard';
import { tenantIdOf } from '../common/tenant';
import { AuthenticatedRequest, SupabaseAuthGuard } from '../identity/supabase-auth.guard';
import { FindingStatusDto, ListFindingsQuery } from '../actions/dto';
import { FindingsService } from './findings.service';

/**
 * GET /v1/findings?tenantId=&inspectionId=&status=&severity=&siteId=&q= - the findings of one company, newest first;
 * GET /v1/findings/:id is the case file; PATCH /v1/findings/:id is the explicit review step (CONTRACT §5.3).
 */
@Controller('v1/findings')
@UseGuards(SupabaseAuthGuard, CapabilityGuard)
@UseFilters(ApiErrorFilter)
export class FindingsController {
  constructor(private readonly s: FindingsService) {}

  @Get()
  list(@Req() r: AuthenticatedRequest, @Query() q: ListFindingsQuery) {
    return this.s.list(r.accessToken as string, q);
  }

  @Get(':id')
  get(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.s.get(r.accessToken as string, tenantIdOf(r), id);
  }

  @Patch(':id')
  @RequireCapability('manage_inspections', 'write')
  setStatus(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() d: FindingStatusDto) {
    return this.s.setStatus(r.accessToken as string, tenantIdOf(r), id, d);
  }
}
