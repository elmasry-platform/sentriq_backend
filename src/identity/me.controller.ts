import { Controller, Get, Headers, Query, Req, UseFilters, UseGuards } from '@nestjs/common';
import { ApiErrorFilter } from '../common/api-error';
import { AuthenticatedRequest, SupabaseAuthGuard } from './supabase-auth.guard';
import { AuthUser } from './identity.service';
import { assertCompanyId, MeService } from './me.service';

/** CONTRACT.md §2: the caller's own identity and the companies it may enter. No impersonation endpoint exists. */
@Controller('v1/me')
@UseGuards(SupabaseAuthGuard)
@UseFilters(ApiErrorFilter)
export class MeController {
  constructor(private readonly me: MeService) {}

  @Get()
  identity(@Req() req: AuthenticatedRequest, @Query('companyId') companyId: string | undefined, @Headers('accept-language') acceptLanguage?: string) {
    return this.me.me(req.authUser as AuthUser, req.accessToken as string, assertCompanyId(companyId), acceptLanguage);
  }

  @Get('tenants')
  tenants(@Req() req: AuthenticatedRequest) {
    return this.me.tenants(req.accessToken as string).then((items) => ({ items }));
  }
}
