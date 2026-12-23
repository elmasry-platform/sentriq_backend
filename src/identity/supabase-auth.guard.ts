import { CanActivate, ExecutionContext, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { AuthUser, IdentityService } from './identity.service';
import { PostgrestService } from '../supabase/postgrest.service';
import { apiError } from '../common/api-error';
import { companyIsClosed, companyStatusOf } from '../common/company-status';

export interface AuthenticatedRequest {
  headers: Record<string, string | string[] | undefined>;
  authUser?: AuthUser;
  accessToken?: string;
  /** The caller's active membership in the request's company, resolved once by CapabilityGuard and reused by handlers. */
  membershipId?: string | null;
  /** The company's status for this request, read once here and reused by anything else that needs it. */
  companyStatus?: string | null;
}

@Injectable()
export class SupabaseAuthGuard implements CanActivate {
  private readonly logger = new Logger(SupabaseAuthGuard.name);

  constructor(
    private readonly identity: IdentityService,
    private readonly postgrest: PostgrestService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const header = req.headers['authorization'];
    const value = Array.isArray(header) ? header[0] : header;
    const [scheme, token] = (value ?? '').split(' ');
    if (!scheme || scheme.toLowerCase() !== 'bearer' || !token) {
      throw new UnauthorizedException('bearer_token_required');
    }
    const user = await this.identity.verifyAccessToken(token);
    req.authUser = user;
    req.accessToken = token;

    // A suspended company is refused here, before any route decides anything else, so a member never receives a page
    // of plausible empty data from a company that is closed. The status is read once and cached on the request
    // (`req.companyStatus`); anything else that needs it takes it from there rather than asking again. A read that
    // fails does not refuse: see the failure policy in common/company-status.ts.
    const status = await companyStatusOf(this.postgrest, req, token, this.logger);
    if (companyIsClosed(status)) throw apiError('company_suspended');
    return true;
  }
}
