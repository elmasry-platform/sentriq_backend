/** DB 076 (v3 migration text; v4 adds the evidence uuid, per DE): the DB raises the error with DETAIL = a JSON array text of objects with snake_case keys, nulls stripped:
 *   evidence_ref_invalid / evidence_ref_duplicate: [{"code":"...","question_id":"q1"}] (v3) or [{"code":"...","question_id":"q1","detail":"<evidence uuid>"}] (v4)
 *   resubmit_no_real_change with flagged questions: [{"code":"...","detail":"q1,q3"}] (unchanged flagged question ids, comma joined); without flags: [{"code":"..."}]
 * Only these keys are read, mapped to questionId / evidenceId / questionIds; anything else in the text is dropped. A text of another shape gives nothing. */
// eslint-disable-next-line no-control-regex -- the excluded range is the point of the validator
const QID = /^[^\u0000-\u001f\u007f]{1,100}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function entries(details: string | undefined, code: string): Array<Record<string, unknown>> {
  if (!details) return [];
  let arr: unknown;
  try { arr = JSON.parse(details); } catch { return []; }
  if (!Array.isArray(arr)) return [];
  return arr.slice(0, 20).filter((x): x is Record<string, unknown> => !!x && typeof x === 'object' && (x as Record<string, unknown>).code === code);
}

export function parseEvidenceRefs(details: string | undefined, code: string): Array<{ questionId: string; evidenceId?: string }> {
  const out: Array<{ questionId: string; evidenceId?: string }> = [];
  for (const o of entries(details, code)) {
    if (typeof o.question_id !== 'string' || !QID.test(o.question_id)) continue;
    const ref: { questionId: string; evidenceId?: string } = { questionId: o.question_id };
    if (typeof o.detail === 'string' && UUID.test(o.detail)) ref.evidenceId = o.detail.toLowerCase();
    out.push(ref);
  }
  return out.slice(0, 200);
}

export function parseUnchangedQuestionIds(details: string | undefined): string[] {
  const out: string[] = [];
  for (const o of entries(details, 'resubmit_no_real_change')) {
    if (typeof o.detail !== 'string') continue;
    for (const q of o.detail.split(',')) if (QID.test(q) && !out.includes(q)) out.push(q);
  }
  return out.slice(0, 200);
}
