import { Body, Controller, HttpCode, Param, ParseUUIDPipe, Post, Put, Req, UseFilters, UseGuards } from '@nestjs/common';
import { ApiErrorFilter } from '../common/api-error';
import { CapabilityGuard, RequireCapability } from '../common/capability.guard';
import { tenantIdOf } from '../common/tenant';
import { AuthenticatedRequest, SupabaseAuthGuard } from '../identity/supabase-auth.guard';
import { SaveResponsesDto, StartInspectionDto, SubmitInspectionDto } from './journey.dto';
import { InspectionJourneyService } from './journey.service';

/**
 * CONTRACT.md §5.2: start, draft and submit for the field runner. All three declare manage_inspections; the database
 * still decides site scope (403 site_outside_delegation) and record state (409 inspection_not_in_progress).
 */
@Controller('v1/inspections')
@UseGuards(SupabaseAuthGuard, CapabilityGuard)
@UseFilters(ApiErrorFilter)
export class InspectionJourneyController {
  constructor(private readonly s: InspectionJourneyService) {}

  @Post()
  @HttpCode(201)
  @RequireCapability('manage_inspections', 'write')
  start(@Req() r: AuthenticatedRequest, @Body() d: StartInspectionDto) {
    return this.s.start(r.accessToken as string, tenantIdOf(r), r.membershipId ?? null, d);
  }

  @Put(':id/responses')
  @RequireCapability('manage_inspections', 'write')
  save(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() d: SaveResponsesDto) {
    return this.s.saveResponses(r.accessToken as string, id, d);
  }

  @Post(':id/submit')
  @HttpCode(200)
  @RequireCapability('manage_inspections', 'write')
  submit(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() d: SubmitInspectionDto) {
    return this.s.submit(r.accessToken as string, id, d);
  }
}
