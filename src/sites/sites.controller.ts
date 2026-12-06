import { BadRequestException, Controller, Get, ParseUUIDPipe, Query, Req, UseGuards } from '@nestjs/common';
import { AuthenticatedRequest, SupabaseAuthGuard } from '../identity/supabase-auth.guard';
import { SiteRow, SitesService } from './sites.service';

/** GET /v1/sites?tenantId= - the sites of one tenant that the caller can reach, with their names. */
@Controller('v1')
@UseGuards(SupabaseAuthGuard)
export class SitesController {
  constructor(private readonly sites: SitesService) {}

  @Get('sites')
  list(
    @Req() req: AuthenticatedRequest,
    @Query('tenantId', new ParseUUIDPipe({ exceptionFactory: () => new BadRequestException({ code: 'invalid_tenant_id' }) })) tenantId: string,
  ): Promise<SiteRow[]> {
    return this.sites.list(req.accessToken as string, tenantId);
  }
}
