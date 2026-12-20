import { Controller, Get, Query, Req, UseFilters, UseGuards } from '@nestjs/common';
import { ApiErrorFilter } from '../common/api-error';
import { CapabilityGuard, RequirePlatformOperator } from '../common/capability.guard';
import { AuthenticatedRequest, SupabaseAuthGuard } from '../identity/supabase-auth.guard';
import { PlatformAuditService } from './audit.service';
import { ListAuditQuery } from './dto';

const tok = (r: AuthenticatedRequest) => r.accessToken as string;

/**
 * The read-only audit trail for the console. There is deliberately no POST, PATCH or DELETE here: the platform operator
 * reads what the backend recorded, and nothing in this controller can change it.
 */
@Controller('v1/platform/audit')
@UseGuards(SupabaseAuthGuard, CapabilityGuard)
@UseFilters(ApiErrorFilter)
export class PlatformAuditController {
  constructor(private readonly s: PlatformAuditService) {}

  @Get()
  @RequirePlatformOperator('read')
  list(@Req() r: AuthenticatedRequest, @Query() q: ListAuditQuery) {
    return this.s.page(tok(r), q).then((items) => ({ items }));
  }
}
