import { BadGatewayException, Injectable, Logger } from '@nestjs/common';
import { DatabaseTimeoutException, isDbTimeout, normalizePostgrestError, PostgrestError, PostgrestService } from '../supabase/postgrest.service';

export interface SiteRow {
  id: string;
  name: string;
  code: string;
  status: string;
}

/**
 * The PostgREST schema and relation the sites are read from.
 * `api.v_sites` is the read view the portal already exposes (security_invoker, so the
 * row-level policy on core.sites still decides what comes back). The read carries the
 * caller's own token, so visibility stays with the database and this route needs no
 * schema exposure beyond the `api` one the app already uses.
 */
export const SITES_PROFILE = 'api';
export const SITES_RELATION = 'v_sites';
/** Only these four columns leave the database: the UI needs a name and a code, not the whole row. */
export const SITE_COLUMNS = 'id,name,code,status';

/**
 * Lists the sites of one tenant that the caller can reach. Every read goes through
 * PostgREST with the caller's own token: this service never decides visibility, the
 * database does, so a member without site access gets an empty list rather than a 403.
 */
@Injectable()
export class SitesService {
  private readonly logger = new Logger(SitesService.name);
  constructor(private readonly postgrest: PostgrestService) {}

  async list(accessToken: string, tenantId: string): Promise<SiteRow[]> {
    let rows: SiteRow[];
    try {
      rows = await this.postgrest.select<SiteRow[]>(
        SITES_RELATION,
        { workspaceId: `eq.${tenantId}`, select: SITE_COLUMNS, order: 'name.asc' },
        accessToken,
        SITES_PROFILE,
      );
    } catch (error) {
      throw this.rethrow(error);
    }
    if (!Array.isArray(rows)) return [];
    return rows.map((row) => ({ id: row.id, name: row.name, code: row.code, status: row.status }));
  }

  private rethrow(rawError: unknown): Error {
    const error = normalizePostgrestError(rawError);
    if (error instanceof PostgrestError) {
      this.logger.warn(`database_error code=${error.code ?? error.status}`);
      if (isDbTimeout(error)) return new DatabaseTimeoutException(false);
      return new BadGatewayException('database_error');
    }
    return error instanceof Error ? error : new Error('unknown_error');
  }
}
