import { existsSync, readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';

/** Every DB error name must be either mapped in the Backend or on an explicit list. See test/db-raised-names.json (the fixed list). */
const list = JSON.parse(readFileSync(join(__dirname, '..', 'test', 'db-raised-names.json'), 'utf8')) as Record<string, string[] | string>;
const groups = ['mapped_http', 'forbidden_by_sqlstate_42501', 'sync_op_reason_not_http', 'intentionally_502', 'mapped_by_sqlstate', 'not_error_names'];
const all = groups.flatMap((g) => list[g] as string[]);

const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
const source = walk(join(__dirname)).filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts')).map((f) => readFileSync(f, 'utf8')).join('\n');

describe('DB error name coverage (fixed list, no database)', () => {
  it('no name is in two groups', () => {
    expect(all.filter((n, i) => all.indexOf(n) !== i)).toEqual([]);
  });
  it('every name listed as mapped_http appears in the Backend source (so it is not a silent 502)', () => {
    const missing = (list.mapped_http as string[]).filter((n) => !new RegExp(`\\b${n}\\b`).test(source));
    expect(missing).toEqual([]);
  });
  it('every mapped_http name has a row in the UI error table of the contract doc (EN and AR text)', () => {
    const doc = readFileSync(join(__dirname, '..', 'docs', 'api-contract-forms.md'), 'utf8');
    const sec = doc.slice(doc.indexOf('## UI error table'), doc.indexOf('## UI must know'));
    expect((list.mapped_http as string[]).filter((n) => !sec.includes(n))).toEqual([]);
    const rows = sec.split('\n').filter((l) => l.startsWith('| ') && !l.startsWith('| DB name or Backend code'));
    for (const n of ['bearer_token_required', 'invalid_or_expired_token', 'invalid_token_payload', 'identity_provider_unreachable', 'identity_provider_error']) expect(sec).toContain(n);
    expect(rows.filter((l) => !/[\u0600-\u06FF]/.test(l))).toEqual([]); // every row carries Arabic text
  });
  it('names on the intentionally_502 list are NOT mapped in the Backend (so the list stays honest)', () => {
    const mapped = (list.intentionally_502 as string[]).filter((n) => new RegExp(`['"]${n}['"]`).test(source.replace(/\/\/.*$/gm, '')));
    expect(mapped).toEqual([]);
  });
  const dir = process.env.DE_FILES_DIR;
  (dir && existsSync(dir) ? it : it.skip)('DE_FILES_DIR: every name raised in the DE patches and sql is on the list', () => {
    const raised = new Set<string>();
    for (const f of walk(dir as string).filter((x) => /\.(patch|sql)$/.test(x))) {
      for (const line of readFileSync(f, 'utf8').split('\n')) {
        if (line.startsWith('-')) continue; // removed lines in a patch
        for (const m of line.matchAll(/raise exception '([a-z_0-9 ]+)'/g)) raised.add(m[1]);
        // computed names: raise exception '%', case ... then 'name' ...
        if (/raise exception '%'/.test(line)) for (const m of line.matchAll(/then '([a-z_][a-z_0-9]+)'|else '([a-z_][a-z_0-9]+)'/g)) raised.add(m[1] ?? m[2]);
      }
    }
    expect([...raised].filter((n) => !all.includes(n)).sort()).toEqual([]);
  });
  it('the 068 evidence names from the DE contract are all on the list', () => {
    const f = join('/downloads', 'evidence_rpc-fdd95e2e.md');
    if (!existsSync(f)) return; // only where the DE file is present
    const names = new Set(readFileSync(f, 'utf8').match(/evidence_[a-z_]+/g) ?? []);
    const notNames = ['evidence_id', 'evidence_rpc', 'evidence_create_intent', 'evidence_confirm', 'evidence_discard', 'evidence_get_download', 'evidence_report_scan', 'evidence_allow_unscanned', 'evidence_is_final', 'evidence_confirm_moved_to_evidence_confirm', 'evidence_report_fields_are_set_by_the_service'];
    expect([...names].filter((n) => !notNames.includes(n) && !all.includes(n)).sort()).toEqual([]);
  });
});
