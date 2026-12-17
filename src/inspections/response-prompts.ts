/**
 * A stored inspection response carries the question text it was seeded with. Inspections started before
 * 202612150064 was applied were seeded from a library-shaped definition that the seed could not read, so their
 * responses carry no prompt and no section: the record reads "yes" against a dash, which is not evidence.
 *
 * The stored value always wins. This fills only what is missing, from the form version the inspection was started
 * from, and leaves everything else exactly as it was stored. Nothing is written back: a submitted inspection's
 * evidence is never rewritten for a display fix.
 */

export interface DefinitionQuestion {
  promptEn: string;
  promptAr: string;
  sectionEn: string;
  sectionAr: string;
  code: string;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** A bilingual title, spelled either `{en, ar}` or flattened as `titleEn`/`titleAr`. */
function title(node: Record<string, unknown> | null, flatPrefix: 'title' | 'prompt'): { en: string; ar: string } {
  if (!node) return { en: '', ar: '' };
  const nested = record(node.title) ?? record(node.prompt);
  return {
    en: text(nested?.en) || text(node[`${flatPrefix}En`]),
    ar: text(nested?.ar) || text(node[`${flatPrefix}Ar`]),
  };
}

/**
 * The questions of a form definition in either shape the product stores: the journey shape nests questions inside
 * sections and spells the prompt `promptEn`, the library shape (what the builder saves) keeps a top-level questions
 * array whose text is `title.en` and whose section is a separate array joined by `sectionId` or `questionIds`.
 */
export function definitionQuestions(definition: unknown): Map<string, DefinitionQuestion> {
  const out = new Map<string, DefinitionQuestion>();
  // A published form version wraps the definition: { title, category, languages, definition: { sections, questions } }.
  // The inspection pins the version, so both the wrapper and the bare definition arrive here.
  const outer = record(definition);
  const root = record(outer?.definition) ?? outer;
  if (!root) return out;
  const sections = list(root.sections).map(record).filter((s): s is Record<string, unknown> => s !== null);

  const put = (question: Record<string, unknown>, section: Record<string, unknown> | null) => {
    const id = text(question.id);
    if (!id) return;
    const prompt = title(question, 'prompt');
    const sectionTitle = title(section, 'title');
    out.set(id, {
      promptEn: prompt.en,
      promptAr: prompt.ar,
      sectionEn: sectionTitle.en,
      sectionAr: sectionTitle.ar,
      code: text(question.code),
    });
  };

  const nested = sections.flatMap((section) => list(section.questions).map((q) => ({ q: record(q), section })));
  if (nested.length > 0) {
    for (const item of nested) if (item.q) put(item.q, item.section);
    return out;
  }

  for (const question of list(root.questions).map(record)) {
    if (!question) continue;
    const sectionId = text(question.sectionId);
    const section =
      sections.find((s) => text(s.id) === sectionId) ??
      sections.find((s) => list(s.questionIds).some((qid) => text(qid) === text(question.id))) ??
      null;
    put(question, section);
  }
  return out;
}

/** True when at least one response is missing the question it answers. */
export function needsQuestionText(responses: unknown): boolean {
  return list(responses).some((response) => {
    const row = record(response);
    return row !== null && (text(row.promptEn) === '' || text(row.promptAr) === '');
  });
}

/**
 * Fill the question and section of every response that lacks them, from the definition. A stored value is never
 * replaced, and a response whose question is not in the definition is returned untouched.
 */
export function fillResponsePrompts(responses: unknown, definition: unknown): unknown {
  if (!Array.isArray(responses)) return responses;
  const questions = definitionQuestions(definition);
  if (questions.size === 0) return responses;
  const byCode = new Map<string, DefinitionQuestion>();
  for (const question of questions.values()) if (question.code) byCode.set(question.code, question);

  return responses.map((response) => {
    const row = record(response);
    if (!row) return response;
    const found = questions.get(text(row.questionId)) ?? byCode.get(text(row.questionCode));
    if (!found) return response;
    const promptEn = text(row.promptEn) || found.promptEn;
    const promptAr = text(row.promptAr) || found.promptAr;
    const sectionTitleEn = text(row.sectionTitleEn) || found.sectionEn;
    const sectionTitleAr = text(row.sectionTitleAr) || found.sectionAr;
    if (
      promptEn === text(row.promptEn) &&
      promptAr === text(row.promptAr) &&
      sectionTitleEn === text(row.sectionTitleEn) &&
      sectionTitleAr === text(row.sectionTitleAr)
    ) {
      return response;
    }
    return {
      ...row,
      promptEn: promptEn || null,
      promptAr: promptAr || null,
      sectionTitleEn: sectionTitleEn || null,
      sectionTitleAr: sectionTitleAr || null,
    };
  });
}
