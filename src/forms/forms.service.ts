import { BadGatewayException, Injectable } from '@nestjs/common';
import { pick, withoutKeys } from '../common/row';
import { PostgrestService } from '../supabase/postgrest.service';
import { mapFormError } from './form-errors';
import { ApproveFormDto, CloneFormDto, CreateFormDto, ReturnFormDto, SaveFormDto, StatusFormDto, SubmitFormDto, ValidateFormDto, ListFormsQuery } from './dto';

const DEFAULT_LANGS = ['en', 'ar'];

/**
 * CONTRACT §5.1's form summary and form. api.v_forms stores the title as a jsonb pair (title.en / title.ar) and the body
 * in `definition`, so the mapper lifts the two languages out and keeps `sections` exactly as the database holds it.
 */
/**
 * The response a form route answers: the view row as it was (title jsonb, category, definition, ownerMembershipId, ...)
 * with the contracted journey keys added beside it. Nothing is renamed or removed.
 */
const FORM_JOURNEY_COLUMNS = ['code', 'source_template_id', 'summary_en', 'summary_ar', 'owner_name',
  // the api views project these in camelCase
  'sourceTemplateId', 'summaryEn', 'summaryAr', 'ownerName'] as const;

export function formResponseDto(row: Record<string, unknown>): Record<string, unknown> {
  return { ...withoutKeys(row, FORM_JOURNEY_COLUMNS), ...formDto(row) };
}

export function formSummaryResponseDto(row: Record<string, unknown>): Record<string, unknown> {
  return { ...withoutKeys(row, FORM_JOURNEY_COLUMNS), ...formSummaryDto(row) };
}

export function formSummaryDto(row: Record<string, unknown>): Record<string, unknown> {
  const title = (row.title ?? {}) as { en?: string; ar?: string | null };
  return {
    id: pick(row, 'id') ?? null,
    code: pick(row, 'code') ?? null,
    titleEn: title.en ?? null,
    titleAr: title.ar ?? null,
    revision: pick(row, 'revision') ?? null,
    status: pick(row, 'status') ?? null,
    ownerName: pick(row, 'owner_name', 'ownerName') ?? null,
    updatedAt: pick(row, 'updatedAt') ?? null,
  };
}

export function formDto(row: Record<string, unknown>): Record<string, unknown> {
  const definition = (row.definition ?? {}) as { sections?: unknown[] };
  return {
    ...formSummaryDto(row),
    companyId: pick(row, 'workspaceId') ?? null,
    sourceTemplateId: pick(row, 'source_template_id', 'sourceTemplateId') ?? null,
    summaryEn: pick(row, 'summary_en', 'summaryEn') ?? null,
    summaryAr: pick(row, 'summary_ar', 'summaryAr') ?? null,
    sections: Array.isArray(definition.sections) ? definition.sections : [],
  };
}

/** Thin pass-through: user JWT forwarded, RLS and api.form_* guards decide. */
@Injectable()
export class FormsService {
  constructor(private readonly pg: PostgrestService) {}

  private async run<T>(p: Promise<T>): Promise<T> {
    try { return await p; } catch (e) { throw mapFormError(e); }
  }

  async list(token: string, q: ListFormsQuery) {
    const rows = await this.run(this.pg.select<Record<string, unknown>[]>('v_forms', { select: '*', workspaceId: `eq.${q.tenantId}`, order: 'updatedAt.desc,id.desc', limit: String(q.limit ?? 200), offset: String(q.offset ?? 0) }, token));
    return (Array.isArray(rows) ? rows : []).map(formSummaryResponseDto);
  }
  async get(token: string, id: string) {
    const rows = await this.run(this.pg.select<Record<string, unknown>[]>('v_forms', { select: '*', id: `eq.${id}`, limit: '1' }, token));
    if (!rows.length) throw mapFormError(new (await import('../supabase/postgrest.service')).PostgrestError(404, undefined, 'form_not_found'));
    return formResponseDto(rows[0]);
  }
  /** 200 { valid, errors }. errors is the DB list untouched; valid is true only when that list is empty (an empty form returns [{"code":"no_answerable_question"}], so valid:false). */
  async validate(token: string, d: ValidateFormDto): Promise<{ valid: boolean; errors: unknown[] }> {
    const r = await this.run(this.pg.rpc<unknown>('form_validate', { p_tenant_id: d.tenantId, p_title: d.title, p_languages: d.languages ?? DEFAULT_LANGS, p_definition: d.definition }, token));
    if (!Array.isArray(r)) throw new BadGatewayException('database_error'); // never answer valid:true on an unexpected shape
    const errors = r;
    return { valid: errors.length === 0, errors };
  }
  create(token: string, d: CreateFormDto) {
    return this.run(this.pg.rpc<string>('form_create_draft', { p_tenant_id: d.tenantId, p_title: d.title, p_category: d.category, p_definition: d.definition, p_languages: d.languages ?? DEFAULT_LANGS }, token));
  }
  save(token: string, id: string, d: SaveFormDto) {
    return this.run(this.pg.rpc('form_save_draft', { p_id: id, p_expected_revision: d.expectedRevision, p_title: d.title, p_category: d.category, p_definition: d.definition, p_languages: d.languages ?? DEFAULT_LANGS }, token));
  }
  submit(token: string, id: string, d: SubmitFormDto) {
    return this.run(this.pg.rpc('form_submit_for_approval', { p_id: id, p_expected_revision: d.expectedRevision, p_change_note: d.changeNote }, token));
  }
  returnToDraft(token: string, id: string, d: ReturnFormDto) {
    return this.run(this.pg.rpc('form_return_to_draft', { p_id: id, p_expected_revision: d.expectedRevision, p_reason: d.reason }, token));
  }
  approve(token: string, id: string, d: ApproveFormDto) {
    return this.run(this.pg.rpc<number>('form_approve_publish', { p_id: id, p_expected_revision: d.expectedRevision }, token));
  }
  setStatus(token: string, id: string, d: StatusFormDto) {
    return this.run(this.pg.rpc('form_set_status', { p_id: id, p_expected_revision: d.expectedRevision, p_status: d.status, p_reason: d.reason ?? null }, token));
  }
  clone(token: string, id: string, d: CloneFormDto) {
    return this.run(this.pg.rpc<string>('form_clone', { p_id: id, p_title: d.title ?? null }, token));
  }
  versions(token: string, id: string) {
    return this.run(this.pg.select('v_form_versions', { select: '*', templateId: `eq.${id}`, order: 'version.desc' }, token));
  }
  version(token: string, id: string, version: number) {
    return this.run(this.pg.rpc('form_version_get', { p_template_id: id, p_version: version }, token));
  }
  compare(token: string, id: string, from: number, to: number) {
    return this.run(this.pg.rpc('form_compare_versions', { p_id: id, p_from: from, p_to: to }, token));
  }
}
