import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AuthenticatedRequest, SupabaseAuthGuard } from '../identity/supabase-auth.guard';
import { EvidenceService } from './evidence.service';
import { EvidenceConfirmDto, EvidenceDiscardDto, EvidenceDownloadQuery, EvidenceIntentDto } from './dto';

@Controller('v1/evidence')
@UseGuards(SupabaseAuthGuard)
export class EvidenceController {
  constructor(private readonly ev: EvidenceService) {}
  @Post('intents') @HttpCode(200) intent(@Req() r: AuthenticatedRequest, @Body() d: EvidenceIntentDto) { return this.ev.createIntent(r.accessToken as string, d); }
  @Post(':id/confirm') @HttpCode(200) confirm(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() d: EvidenceConfirmDto) { return this.ev.confirm(r.accessToken as string, id, d); }
  @Post(':id/discard') @HttpCode(204) discard(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() d: EvidenceDiscardDto) { return this.ev.discard(r.accessToken as string, id, d); }
  @Get(':id') status(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string, @Query() q: EvidenceDownloadQuery) { return this.ev.getStatus(r.accessToken as string, id, q.tenantId); }
  @Get(':id/download') download(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string, @Query() q: EvidenceDownloadQuery) { return this.ev.download(r.accessToken as string, id, q.tenantId); }
}
