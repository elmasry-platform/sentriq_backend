import { Injectable, Logger } from '@nestjs/common';
import { apiError } from '../common/api-error';
import { mapDbError } from '../common/db-errors';
import { field, pick } from '../common/row';
import { LIST_READ_TIMEOUT_MS, PostgrestService } from '../supabase/postgrest.service';
import { ListTemplatesQuery } from './dto';

export interface TemplateSummaryDto {
  id: string | null;
  code: string | null;
  category: string | null;
  titleEn: string | null;
  titleAr: string | null;
  summaryEn: string | null;
  summaryAr: string | null;
  typicalUsersEn: string | null;
  typicalUsersAr: string | null;
  version: string | null;
  updatedAt: string | null;
  sectionCount: number;
  questionCount: number;
}


export function templateSummary(row: Record<string, unknown>): TemplateSummaryDto {
  return {
    id: field(row, 'id'),
    code: field(row, 'code'),
    category: field(row, 'category'),
    titleEn: field(row, 'title_en', 'titleEn'),
    titleAr: field(row, 'title_ar', 'titleAr'),
    summaryEn: field(row, 'summary_en', 'summaryEn'),
    summaryAr: field(row, 'summary_ar', 'summaryAr'),
    typicalUsersEn: field(row, 'typical_users_en', 'typicalUsersEn'),
    typicalUsersAr: field(row, 'typical_users_ar', 'typicalUsersAr'),
    version: field(row, 'version'),
    updatedAt: field(row, 'updated_at', 'updatedAt'),
    sectionCount: Number(pick<number>(row, 'section_count', 'sectionCount') ?? 0),
    questionCount: Number(pick<number>(row, 'question_count', 'questionCount') ?? 0),
  };
}

/** CONTRACT.md §5.1: the global public library. Read by any member; nothing here is tenant-scoped, and nothing is writable. */
@Injectable()
export class LibraryService {
  private readonly logger = new Logger(LibraryService.name);
  constructor(private readonly pg: PostgrestService) {}

  /**
   * Recently updated first, with the code only as a tiebreak. Ordering by `code` put LIB-CHM-05 above LIB-EQP-01,
   * because the code carries a category prefix and its number is not its sort position; the same class of bug a
   * four-digit sequence code causes anywhere a code string is the primary sort key.
   */
  async list(accessToken: string, q: ListTemplatesQuery): Promise<TemplateSummaryDto[]> {
    const query: Record<string, string> = { select: '*', order: 'updated_at.desc,code.asc' };
    if (q.category) query.category = `eq.${q.category}`;
    const rows = await this.run(this.pg.select<Record<string, unknown>[]>('v_library_templates', query, accessToken, 'api', LIST_READ_TIMEOUT_MS));
    return rows.map(templateSummary);
  }

  async get(accessToken: string, id: string): Promise<TemplateSummaryDto & { sections: unknown[] }> {
    const rows = await this.run(this.pg.select<Record<string, unknown>[]>('v_library_templates', { id: `eq.${id}`, select: '*', limit: '1' }, accessToken));
    const row = rows[0];
    if (!row) throw apiError('template_not_found');
    const sections = pick<unknown[]>(row, 'sections');
    return { ...templateSummary(row), sections: Array.isArray(sections) ? sections : [] };
  }

  private async run<T>(p: Promise<T>): Promise<T> {
    try {
      return await p;
    } catch (e) {
      throw mapDbError(e, this.logger);
    }
  }
}
