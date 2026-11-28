import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AuthenticatedRequest, SupabaseAuthGuard } from '../identity/supabase-auth.guard';
import { InspectionSyncService } from './sync.service';
import { InspectionReadService } from './read.service';
import { ListInspectionsQuery, ReviewQueueQuery } from './read.dto';
import { SyncBatchDto } from './dto';

const tok = (r: AuthenticatedRequest) => r.accessToken as string;
@Controller('v1/inspections')
@UseGuards(SupabaseAuthGuard)
export class InspectionsController {
  constructor(private readonly sync: InspectionSyncService, private readonly read: InspectionReadService) {}

  @Post('sync') @HttpCode(200)
  syncBatch(@Req() r: AuthenticatedRequest, @Body() d: SyncBatchDto) { return this.sync.sync(tok(r), d); }

  @Get() list(@Req() r: AuthenticatedRequest, @Query() q: ListInspectionsQuery) { return this.read.list(tok(r), q, r.authUser?.id); }
  /** Declared before ':id' so the path is not parsed as a uuid. */
  @Get('review-queue') reviewQueue(@Req() r: AuthenticatedRequest, @Query() q: ReviewQueueQuery) { return this.read.reviewQueue(tok(r), q); }
  @Get(':id') get(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.read.get(tok(r), id); }
  @Get(':id/reviews') reviews(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.read.reviews(tok(r), id); }
  @Get(':id/history') history(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.read.history(tok(r), id); }
  @Get(':id/findings') findings(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.read.findings(tok(r), id); }
}
