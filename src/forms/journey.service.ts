import { Injectable, Logger } from '@nestjs/common';
import { apiError } from '../common/api-error';
import { mapDbError } from '../common/db-errors';
import { field, pick } from '../common/row';
import { PostgrestService } from '../supabase/postgrest.service';
import { FromTemplateDto } from '../library/dto';

/**
 * CONTRACT.md §5.1: the two form actions the new journey adds on top of the existing form routes.
 *  - copy a library template into the company forms as a fresh draft (revision 1, remapped ids, source untouched);
 *  - publish one revision in a single call. DECISION-7 keeps the database's draft → submit → approve → publish chain
 *    intact: `hse_form_publish` runs it atomically, so the stored version history is still the truth.
 */
@Injectable()
export class FormJourneyService {
  private readonly logger = new Logger(FormJourneyService.name);
  constructor(private readonly pg: PostgrestService) {}

  async fromTemplate(accessToken: string, tenantId: string, d: FromTemplateDto) {
    const id = await this.run(
      this.pg.rpcSingle<string>('hse_form_from_template', {
        p_tenant: tenantId,
        p_template: d.templateId,
        p_title_en: d.titleEn?.trim() || null,
        p_title_ar: d.titleAr?.trim() || null,
      }, accessToken),
    );
    if (typeof id !== 'string') throw apiError('database_error');
    return this.one(accessToken, id);
  }

  async publish(accessToken: string, id: string, revision: number) {
    const result = await this.run(
      this.pg.rpcSingle<Record<string, unknown> | number>('hse_form_publish', { p_form: id, p_revision: revision }, accessToken),
    );
    const version = typeof result === 'number' ? result : Number(pick<number>(result, 'version') ?? 0);
    const publishedAt = typeof result === 'number' ? null : field(result, 'published_at', 'publishedAt');
    return { version, publishedAt };
  }

  private async one(accessToken: string, id: string) {
    const rows = await this.run(this.pg.select<Record<string, unknown>[]>('v_forms', { select: '*', id: `eq.${id}`, limit: '1' }, accessToken));
    const row = rows[0];
    if (!row) throw apiError('not_found');
    return row;
  }

  private async run<T>(p: Promise<T>): Promise<T> {
    try {
      return await p;
    } catch (e) {
      throw mapDbError(e, this.logger);
    }
  }
}
