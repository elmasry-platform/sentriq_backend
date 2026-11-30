import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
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

  /** The body stays an array. With a full page the header X-Next-Cursor carries the keyset cursor for the next page (send it back as ?cursor=). */
  @Get() async list(@Req() r: AuthenticatedRequest, @Res({ passthrough: true }) res: Response, @Query() q: ListInspectionsQuery) {
    const p = await this.read.listPage(tok(r), q, r.authUser?.id);
    if (p.nextCursor) res.setHeader('X-Next-Cursor', p.nextCursor);
    return p.rows;
  }
  /** Declared before ':id' so the path is not parsed as a uuid. */
  @Get('review-queue') async reviewQueue(@Req() r: AuthenticatedRequest, @Res({ passthrough: true }) res: Response, @Query() q: ReviewQueueQuery) {
    const p = await this.read.queuePage(tok(r), q);
    if (p.nextCursor) res.setHeader('X-Next-Cursor', p.nextCursor);
    return p.rows;
  }
  @Get(':id') get(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.read.get(tok(r), id); }
  @Get(':id/reviews') reviews(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.read.reviews(tok(r), id); }
  @Get(':id/history') history(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.read.history(tok(r), id); }
  @Get(':id/findings') findings(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.read.findings(tok(r), id); }
}
