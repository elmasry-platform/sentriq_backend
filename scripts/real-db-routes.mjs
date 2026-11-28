#!/usr/bin/env node
// Real-DB route runner (PLAN ONLY, not approved to run). Default and only safe mode: --dry (lists cases, no network).
// Live mode needs BASE_URL (a LOCAL Backend pointed at TEST), JWT_FILE_<ROLE> files (0600, handed over by the account owner, never printed),
// and RUN_APPROVED=<text naming the approval>. It sends exactly the listed cases of ONE step, compares exact status AND code, writes results.json.
// It has no database access, never writes auth tables, never deletes, and refuses any case outside the chosen --step.
import fs from 'node:fs';
import { execSync } from 'node:child_process';

const CASES = [
  // step '058' (forms; already on TEST). role names map to JWT files. expect = [status, code|null]
  { step: '058', id: 'forms-list-own', role: 'owner', method: 'GET', path: '/v1/forms?tenantId={CO1}', expect: [200, null] },
  { step: '058', id: 'forms-list-outsider', role: 'outsider', method: 'GET', path: '/v1/forms?tenantId={CO1}', expect: [403, 'forbidden'] },
  { step: '058', id: 'forms-get-other-company', role: 'co2user', method: 'GET', path: '/v1/forms/{FORM_CO1}', expect: [404, null] },
  { step: '058', id: 'forms-create-no-token', role: null, method: 'POST', path: '/v1/forms', body: {}, expect: [401, 'unauthorized'] },
  { step: '058', id: 'forms-status-archived-api-refusal', role: 'owner', method: 'POST', path: '/v1/forms/{FORM_CO1}/status', body: { expectedRevision: 1, status: 'archived', reason: 'rt test' }, expect: [400, null] },
  // later steps are listed in docs/real-db-route-test-plan.md and added here only after review.
];
const arg = (n) => { const i = process.argv.indexOf(n); return i > -1 ? process.argv[i + 1] : undefined; };
const step = arg('--step');
const dry = process.argv.includes('--dry') || !process.env.RUN_APPROVED;
if (!step) { console.error('need --step <migration step>'); process.exit(2); }
const chosen = CASES.filter((c) => c.step === step);
console.log(`step ${step}: ${chosen.length} cases; mode ${dry ? 'DRY (no network)' : 'LIVE'}`);
if (dry) { for (const c of chosen) console.log(`  ${c.id}: ${c.role ?? 'no token'} ${c.method} ${c.path} expect ${c.expect.join(' ')}`); process.exit(0); }
const head = execSync('git rev-parse HEAD').toString().trim(); const tree = execSync('git rev-parse HEAD^{tree}').toString().trim();
const sub = (s) => s.replace('{CO1}', process.env.CO1 ?? '').replace('{FORM_CO1}', process.env.FORM_CO1 ?? '');
const results = [];
for (const c of chosen) {
  const headers = { 'content-type': 'application/json' };
  if (c.role) headers.authorization = 'Bearer ' + fs.readFileSync(process.env['JWT_FILE_' + c.role.toUpperCase()], 'utf8').trim();
  let status = 0, code = null;
  try {
    const r = await fetch(process.env.BASE_URL + sub(c.path), { method: c.method, headers, body: c.body ? JSON.stringify(c.body) : undefined });
    status = r.status; const j = await r.json().catch(() => ({})); code = j?.code ?? j?.message?.code ?? null;
  } catch (e) { status = -1; }
  const pass = status === c.expect[0] && (c.expect[1] === null || code === c.expect[1]);
  results.push({ id: c.id, status, code, expected: c.expect, pass });
  console.log(`${pass ? 'PASS' : 'FAIL'} ${c.id}: ${status} ${code ?? ''}`);
  if (status >= 500 || status === -1) { console.log('stop: unexpected 5xx or network error'); break; }   // no retries
}
fs.writeFileSync('results.json', JSON.stringify({ head, tree, step, results }, null, 1));
console.log(`${results.filter((r) => !r.pass).length} of ${results.length} failed`);
