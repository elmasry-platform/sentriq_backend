#!/usr/bin/env node
// Real-DB route runner (PLAN ONLY, not approved to run). Default and only safe mode: --dry (lists cases, no network).
// Live mode needs BASE_URL (a LOCAL Backend pointed at TEST), JWT_FILE_<ROLE> files (0600, handed over by the account owner, never printed),
// and RUN_APPROVED=rt-step-<step> (exact string), BASE_URL on 127.0.0.1/localhost only, and --migrations-before/--migrations-after files from the read-only wrapper. It sends exactly the listed cases of ONE step, compares exact status AND code, writes results.json.
// It has no database access, never writes auth tables, never deletes, and refuses any case outside the chosen --step.
import fs from 'node:fs';
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const CASES = [
  // step '058' (forms; already on TEST). expect = [status, code|null]. src = where the expectation comes from (Backend source or Jest case), so a FAIL is not just a wrong expectation.
  { step: '058', id: 'forms-list-own', role: 'owner', method: 'GET', path: '/v1/forms?tenantId={CO1}', expect: [200, null], src: 'forms.service.ts list: v_forms select, RLS decides rows' },
  { step: '058', id: 'forms-list-outsider-empty', role: 'outsider', method: 'GET', path: '/v1/forms?tenantId={CO1}', expect: [200, null], emptyArray: true, src: 'forms.service.ts list returns the v_forms rows array as is (no wrapper seen in src); no 403 path; RLS filters. CONFIRM on the real run, not a pass until the shape is seen' },
  { step: '058', id: 'forms-get-other-company', role: 'co2user', method: 'GET', path: '/v1/forms/{FORM_CO1}', expect: [404, 'form_not_found'], src: 'forms.service.ts get -> form-errors.ts:32 NotFoundException(form_not_found)' },
  { step: '058', id: 'forms-no-token', role: null, method: 'GET', path: '/v1/forms?tenantId={CO1}', expect: [401, null], message: 'bearer_token_required', src: 'full-pipeline.http.spec.ts:60 (401, message bearer_token_required, body.code undefined)' },
  { step: '058', id: 'forms-status-archived-api-refusal', role: 'owner', method: 'POST', path: '/v1/forms/{FORM_CO1}/status', body: { expectedRevision: 1, status: 'archived', reason: 'rt test' }, expect: [400, null], src: 'forms/dto.ts IsIn([retired, draft]); needs a real FORM_CO1 (a created row, needs approval)' },
  // later steps are listed in docs/real-db-route-test-plan.md and added here only after review.
];
const arg = (n) => { const i = process.argv.indexOf(n); return i > -1 ? process.argv[i + 1] : undefined; };
const step = arg('--step');
const dry = process.argv.includes('--dry') || process.env.RUN_APPROVED !== `rt-step-${step}`;   // exact string naming the step
if (!step) { console.error('need --step <migration step>'); process.exit(2); }
const chosen = CASES.filter((c) => c.step === step);
console.log(`step ${step}: ${chosen.length} cases; mode ${dry ? 'DRY (no network)' : 'LIVE'}`);
if (dry) { for (const c of chosen) console.log(`  ${c.id}: ${c.role ?? 'no token'} ${c.method} ${c.path} expect ${c.expect.join(' ')} | source: ${c.src}`); process.exit(0); }
const base = new URL(process.env.BASE_URL ?? 'http://invalid');
if (!['127.0.0.1', 'localhost'].includes(base.hostname) || base.protocol !== 'http:') { console.error('refused: BASE_URL must be http://127.0.0.1 or http://localhost (a local Backend)'); process.exit(2); }
const mb = arg('--migrations-before'), ma = arg('--migrations-after');   // outputs of the approved read-only SQL wrapper, taken by a separate step before and after
if (!mb || !ma || !fs.existsSync(mb) || !fs.existsSync(ma)) { console.error('refused: need --migrations-before FILE and --migrations-after FILE (read-only wrapper output)'); process.exit(2); }
const fileInfo = (f) => ({ file: f, sha256: createHash('sha256').update(fs.readFileSync(f)).digest('hex'), lines: fs.readFileSync(f, 'utf8').split('\n').length });
const head = execSync('git rev-parse HEAD').toString().trim(); const tree = execSync('git rev-parse HEAD^{tree}').toString().trim();
const sub = (s) => s.replace('{CO1}', process.env.CO1 ?? '').replace('{FORM_CO1}', process.env.FORM_CO1 ?? '');
const results = [];
const missing = [...new Set(chosen.filter((c) => c.role).map((c) => c.role))].filter((r) => !process.env['JWT_FILE_' + r.toUpperCase()] || !fs.existsSync(process.env['JWT_FILE_' + r.toUpperCase()]));
if (missing.length) {
  for (const r of missing) console.error(`refused: JWT file for role ${r} missing`);
  fs.writeFileSync('results.json', JSON.stringify({ head, tree, step, migrationsBefore: fileInfo(mb), migrationsAfter: fileInfo(ma), refused: `JWT file missing for: ${missing.join(', ')}`, results: [] }, null, 1));
  process.exit(2);
}
for (const c of chosen) {
  const headers = { 'content-type': 'application/json' };
  if (c.role) headers.authorization = 'Bearer ' + fs.readFileSync(process.env['JWT_FILE_' + c.role.toUpperCase()], 'utf8').trim();
  let status = 0, code = null, msg = null, emptyOk = false;
  try {
    const r = await fetch(process.env.BASE_URL + sub(c.path), { method: c.method, headers, body: c.body ? JSON.stringify(c.body) : undefined });
    status = r.status; const j = await r.json().catch(() => ({})); code = j?.code ?? j?.message?.code ?? null; msg = typeof j?.message === 'string' ? j.message : null; emptyOk = Array.isArray(j) && j.length === 0;
  } catch (e) { status = -1; }
  const pass = status === c.expect[0] && (c.expect[1] === null || code === c.expect[1]) && (!c.message || msg === c.message) && (!c.emptyArray || emptyOk);
  results.push({ id: c.id, status, code, expected: c.expect, pass });
  console.log(`${pass ? 'PASS' : 'FAIL'} ${c.id}: ${status} ${code ?? ''}`);
  if (status >= 500 || status === -1) { console.log('stop: unexpected 5xx or network error'); break; }   // no retries
}
fs.writeFileSync('results.json', JSON.stringify({ head, tree, step, migrationsBefore: fileInfo(mb), migrationsAfter: fileInfo(ma), results }, null, 1));
console.log(`${results.filter((r) => !r.pass).length} of ${results.length} failed`);
