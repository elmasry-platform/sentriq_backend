import { BadGatewayException, Injectable } from '@nestjs/common';
import { pick, withoutKeys } from '../common/row';
import { LIST_READ_TIMEOUT_MS, PostgrestService } from '../supabase/postgrest.service';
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

/** A bilingual pair as the definition stores it: {"en": "...", "ar": "..."} or nothing. */
function pair(value: unknown): { en: string | null; ar: string | null } {
  const raw = (value ?? {}) as Record<string, unknown>;
  return { en: typeof raw.en === 'string' ? raw.en : null, ar: typeof raw.ar === 'string' ? raw.ar : null };
}

function obj(value: unknown): Record<string, unknown> {
  return (value ?? {}) as Record<string, unknown>;
}

/** The definition stores `boolean`; the contracted journey field type for a yes/no question is `yes_no`. */
const FIELD_TYPE: Record<string, string> = { boolean: 'yes_no', bool: 'yes_no' };

function questionForJourney(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object') return null;
  const q = obj(raw);
  const title = pair(q.title);
  const help = pair(q.help);
  const config = obj(q.config);
  const scoring = obj(q.scoring);
  const type = typeof q.type === 'string' ? q.type : 'text';
  // The definition stores a select's answers as config.choices ({id, label:{en,ar}}); config.options is the
  // older flat form. Reading only config.options meant a select saved by the builder came back with no options
  // at all, and the next save replaced the author's answers with the defaults.
  const storedChoices = Array.isArray(config.choices) ? config.choices : null;
  const choiceLabels = (language: 'en' | 'ar') =>
    storedChoices ? storedChoices.map((choice) => pair(obj(choice).label)[language] ?? '') : null;
  const options = Array.isArray(config.options)
    ? config.options.map((option) => (typeof option === 'string' ? option : pair(option).en ?? ''))
    : choiceLabels('en');
  const optionsAr = Array.isArray(config.optionsAr)
    ? config.optionsAr.map((option) => (typeof option === 'string' ? option : pair(option).ar ?? ''))
    : choiceLabels('ar');
  return {
    id: q.id ?? null,
    code: typeof q.code === 'string' ? q.code : '',
    promptEn: title.en,
    promptAr: title.ar,
    helpEn: help.en,
    helpAr: help.ar,
    fieldType: FIELD_TYPE[type] ?? type,
    required: q.required === true,
    options,
    optionsAr,
    autoFlagOnUnsafe: config.findingOn === true,
    unsafeTriggerValue: typeof config.unsafeTriggerValue === 'string' ? config.unsafeTriggerValue : null,
    defaultFindingSeverity: typeof config.findingSeverity === 'string' ? config.findingSeverity : null,
    evidenceRequiredOnFlag: config.evidenceRequiredOnFlag === true,
    conditionalRule: null,
    scoringWeight: typeof scoring.weight === 'number' ? scoring.weight : null,
  };
}

/**
 * The builder and the runner read a section as {titleEn, titleAr, questions[]}; the definition stores a section as
 * {title: {en, ar}, questionIds[]} with the questions beside it in the same object. Lifting the questions into their
 * section here keeps every client from having to join the two by hand, and a section whose questions never resolved
 * still arrives as an empty list rather than as nothing at all.
 */
export function sectionsForJourney(definition: { sections?: unknown; questions?: unknown }): unknown[] {
  const rawSections = Array.isArray(definition.sections) ? definition.sections : [];
  const byId = new Map<string, unknown>();
  for (const raw of Array.isArray(definition.questions) ? definition.questions : []) {
    const id = obj(raw).id;
    if (typeof id === 'string') byId.set(id, raw);
  }
  return rawSections.map((raw) => {
    const s = obj(raw);
    const title = pair(s.title);
    const description = pair(s.description);
    const questionIds = Array.isArray(s.questionIds) ? s.questionIds.filter((v): v is string => typeof v === 'string') : [];
    return {
      id: s.id ?? null,
      code: typeof s.code === 'string' ? s.code : '',
      titleEn: title.en,
      titleAr: title.ar,
      descriptionEn: description.en,
      descriptionAr: description.ar,
      isRepeatingGroup: s.isRepeatingGroup === true,
      questionIds,
      questions: questionIds.map((id) => questionForJourney(byId.get(id))).filter((q): q is Record<string, unknown> => q !== null),
    };
  });
}

export function formDto(row: Record<string, unknown>): Record<string, unknown> {
  const definition = obj(row.definition) as { sections?: unknown; questions?: unknown };
  return {
    ...formSummaryDto(row),
    companyId: pick(row, 'workspaceId') ?? null,
    sourceTemplateId: pick(row, 'source_template_id', 'sourceTemplateId') ?? null,
    summaryEn: pick(row, 'summary_en', 'summaryEn') ?? null,
    summaryAr: pick(row, 'summary_ar', 'summaryAr') ?? null,
    sections: sectionsForJourney(definition),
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
    const rows = await this.run(this.pg.select<Record<string, unknown>[]>('v_forms', { select: '*', workspaceId: `eq.${q.tenantId}`, order: 'updatedAt.desc,id.desc', limit: String(q.limit ?? 200), offset: String(q.offset ?? 0) }, token, 'api', LIST_READ_TIMEOUT_MS));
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
