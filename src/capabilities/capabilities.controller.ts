import { BadRequestException, Body, Controller, Get, HttpCode, ParseUUIDPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AuthenticatedRequest, SupabaseAuthGuard } from '../identity/supabase-auth.guard';
import { AuthUser } from '../identity/identity.service';
import { CapabilitiesService } from './capabilities.service';
import { AuthorizeDto } from './dto';

@Controller('v1')
@UseGuards(SupabaseAuthGuard)
export class CapabilitiesController {
  constructor(private readonly capabilities: CapabilitiesService) {}

  /**
   * `tenantId` is the contract's name for the company; `companyId` is what the journey client sends. Both are accepted
   * and mean the same thing, and a missing or malformed one is the same clean 400 either way.
   */
  @Get('me/capabilities')
  getCapabilities(
    @Req() req: AuthenticatedRequest,
    @Query('tenantId', new ParseUUIDPipe({ optional: true, exceptionFactory: () => new BadRequestException({ code: 'invalid_tenant_id' }) })) tenantId?: string,
    @Query('companyId', new ParseUUIDPipe({ optional: true, exceptionFactory: () => new BadRequestException({ code: 'invalid_tenant_id' }) })) companyId?: string,
    // Optional: the tenant-wide answer is the default, and a screen that needs site-scoped decisions passes its site.
    @Query('siteId', new ParseUUIDPipe({ optional: true, exceptionFactory: () => new BadRequestException({ code: 'invalid_site_id' }) })) siteId?: string,
  ) {
    const id = tenantId ?? companyId;
    if (!id) throw new BadRequestException({ code: 'invalid_tenant_id' });
    return this.capabilities.getCapabilities(
      req.authUser as AuthUser,
      req.accessToken as string,
      id,
      { siteId: siteId ?? null },
    );
  }

  @Post('authorize')
  @HttpCode(200)
  authorize(@Req() req: AuthenticatedRequest, @Body() dto: AuthorizeDto) {
    return this.capabilities.authorize(req.accessToken as string, dto);
  }
}
