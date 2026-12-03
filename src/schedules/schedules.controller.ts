import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AuthenticatedRequest, SupabaseAuthGuard } from '../identity/supabase-auth.guard';
import { SchedulesService } from './schedules.service';
import { CancelDto, CreateScheduleDto, ListOccurrencesQuery, ListSchedulesQuery, ReassignDto, UpgradeDto } from './dto';

const tok = (r: AuthenticatedRequest) => r.accessToken as string;
/** DB 069 is a local draft, NOT on TEST: these routes answer 502 database_error there until it is applied. Tenant managers only (the DB decides). */
@Controller('v1')
@UseGuards(SupabaseAuthGuard)
export class SchedulesController {
  constructor(private readonly s: SchedulesService) {}
  @Get('schedules') list(@Req() r: AuthenticatedRequest, @Query() q: ListSchedulesQuery) { return this.s.list(tok(r), q); }
  @Post('schedules') create(@Req() r: AuthenticatedRequest, @Body() d: CreateScheduleDto) { return this.s.create(tok(r), d); }
  @Post('schedules/:id/cancel') @HttpCode(200) cancel(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() d: CancelDto) { return this.s.cancel(tok(r), id, d); }
  @Post('schedules/:id/reassign') @HttpCode(200) reassign(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() d: ReassignDto) { return this.s.reassign(tok(r), id, d); }
  @Post('schedules/:id/upgrade') @HttpCode(200) upgrade(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() d: UpgradeDto) { return this.s.upgrade(tok(r), id, d); }
  @Get('occurrences') occ(@Req() r: AuthenticatedRequest, @Query() q: ListOccurrencesQuery) { return this.s.occurrences(tok(r), q); }
}
