import { Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import { AuthenticatedRequest, SupabaseAuthGuard } from '../identity/supabase-auth.guard';
import { ListFindingsQuery } from '../actions/dto';
import { FindingsService } from './findings.service';

/** GET /v1/findings?tenantId=&inspectionId=&status=&limit=&offset= - the findings of one company, newest first. */
@Controller('v1/findings')
@UseGuards(SupabaseAuthGuard)
export class FindingsController {
  constructor(private readonly s: FindingsService) {}

  @Get()
  list(@Req() r: AuthenticatedRequest, @Query() q: ListFindingsQuery) {
    return this.s.list(r.accessToken as string, q);
  }
}
