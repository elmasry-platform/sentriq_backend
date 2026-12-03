// Post-apply live check for TEST, run AFTER DB 060..070 are applied and approved. Not run yet (nothing is applied).
// Refuses to run unless CONFIRM_TARGET equals the TEST project ref. Prints BASE_URL before the first call.
// Calls every Backend route with ONE user token and prints PASS/FAIL per route. Writes nothing:
//   GET routes read real data; every POST/PUT uses a random id that does not exist (or an invalid body), so the DB must refuse it.
//   Not called on purpose (they would create rows; api.inspection_sync even stores REJECTED ops in hse.sync_operations, so NO sync op is sent, not even a bad one): POST /v1/inspections/sync, POST /v1/forms, POST /v1/forms/:id/clone of a real form,
//   POST /v1/evidence/intents, POST /v1/schedules. Those are QA's smoke (2_qa_smoke_after_apply.mjs), with fixtures that QA owns.
// Env: CONFIRM_TARGET (must be ekwimtbmfouiobjwpuev), BASE_URL (Backend, e.g. a LOCAL `npm start` against TEST; no deploy is needed or implied), TOKEN (a user session), TENANT_ID,
//      optional SITE_ID, FORM_ID (a form the user can read), INSPECTION_ID (an inspection the user can read).
// Never prints the token or any response body: a FAIL prints only the HTTP status and the error code. Exit 1 on any FAIL. A route that answers 502 database_error is reported as "NOT APPLIED?" and counts as FAIL.
const e = process.env;
// DRY_RUN=1: list every check and what it expects, call nothing (no network, no token, no target needed). Use it to read the plan.
const DRY = e.DRY_RUN === '1';
// Schedules are written for DB 069 v7 (hash d5bb78fb3b, rollback 0f77a5f8e6, as named by DE). This script does not verify the applied file: compare the hash by hand (docs/first-test-run.md, section 0).
const EXPECTED_069 = 'v7 d5bb78fb3b (rollback 0f77a5f8e6)';
if (DRY) { e.CONFIRM_TARGET ??= 'ekwimtbmfouiobjwpuev'; e.BASE_URL ??= 'http://dry-run.invalid'; e.TOKEN ??= 'dry'; e.TENANT_ID ??= '00000000-0000-4000-8000-000000000000'; e.FORM_ID ??= e.TENANT_ID; e.INSPECTION_ID ??= e.TENANT_ID; e.SITE_ID ??= e.TENANT_ID; }
for (const n of ['CONFIRM_TARGET', 'BASE_URL', 'TOKEN', 'TENANT_ID']) if (!e[n]) { console.error(`missing ${n}`); process.exit(2); }
const TEST_REF = 'ekwimtbmfouiobjwpuev';
if (e.CONFIRM_TARGET !== TEST_REF) { console.error(`refusing: CONFIRM_TARGET must equal the TEST project ref (${TEST_REF})`); process.exit(2); }
const base = e.BASE_URL.replace(/\/+$/, '');
console.log(`TARGET ${TEST_REF} | BASE_URL ${base} | read-only checks, nothing is written | schedules expect 069 ${EXPECTED_069}`);
const U = () => crypto.randomUUID();
const call = async (method, path, body, token = e.TOKEN) => {
  const h = { 'content-type': 'application/json' }; if (token) h.authorization = `Bearer ${token}`;
  if (DRY) return { status: -1, body: null, headers: new Headers() };
  try { const r = await fetch(base + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch { /* a non-JSON body is a valid answer here */ } return { status: r.status, body: j, headers: r.headers }; }
  catch (err) { return { status: 0, body: { fetchError: String(err.message).slice(0, 80) } }; }
};
let fails = 0; const rows = [];
const check = (family, name, r, ok, expect) => {
  if (DRY) { const l = `DRY  [${family}] ${name} | want ${expect}`; rows.push(l); console.log(l); return; }
  const pass = ok(r); if (!pass) fails++;
  const note = !pass && r.status === 502 ? ' NOT APPLIED? (502 database_error)' : '';
  const line = `${pass ? 'PASS' : 'FAIL'} [${family}] ${name} | want ${expect} | got ${r.status}${note}${pass ? '' : ` code=${typeof r.body?.code === 'string' && /^[a-z0-9_]{1,60}$/i.test(r.body.code) ? r.body.code : 'none'}`}`;
  rows.push(line); console.log(line);
};
const is = (...codes) => (r) => codes.includes(r.status);
const T = e.TENANT_ID;

// health and auth
check('health', 'GET /health (no token)', await call('GET', '/health', undefined, null), is(200), '200');
check('auth', 'GET /v1/me/capabilities without token', await call('GET', `/v1/me/capabilities?tenantId=${T}`, undefined, null), is(401), '401');
check('auth', 'GET /v1/me/capabilities with a bad token', await call('GET', `/v1/me/capabilities?tenantId=${T}`, undefined, 'not-a-token'), is(401), '401');
const cap = await call('GET', `/v1/me/capabilities?tenantId=${T}`);
check('capabilities', 'GET /v1/me/capabilities', cap, is(200), '200');
check('capabilities', 'POST /v1/authorize (read-only decision)', await call('POST', '/v1/authorize', { tenantId: T, permissionKey: 'hse.inspections.read', action: 'read' }), is(200), '200');

// forms
check('forms', 'GET /v1/forms?tenantId', await call('GET', `/v1/forms?tenantId=${T}`), (r) => r.status === 200 && Array.isArray(r.body), '200 array');
check('forms', 'GET /v1/forms (no tenantId)', await call('GET', '/v1/forms'), is(400), '400');
check('forms', 'POST /v1/forms/validate (read-only)', await call('POST', '/v1/forms/validate', { tenantId: T, title: { en: 'x', ar: 'x' }, languages: ['en', 'ar'], definition: { sections: [], questions: [] } }), is(200, 422), '200 or 422');
check('forms', 'GET /v1/forms/:random (404, same as hidden)', await call('GET', `/v1/forms/${U()}`), is(404), '404');
check('forms', 'PUT /v1/forms/:random (refused)', await call('PUT', `/v1/forms/${U()}`, { expectedRevision: 1, title: { en: 'x', ar: 'x' }, category: 'c', definition: { sections: [], questions: [] } }), is(404, 403, 422), '404/403/422');
for (const [p, b] of [['submit', { expectedRevision: 1, changeNote: 'live check' }], ['return', { expectedRevision: 1, reason: 'live check' }], ['status', { expectedRevision: 1, status: 'archived', reason: 'live check' }]]) {
  check('forms', `POST /v1/forms/:random/${p} (refused)`, await call('POST', `/v1/forms/${U()}/${p}`, b), is(404, 403, 422), '404/403/422');
}
check('forms', 'POST /v1/forms/:random/approve (refused)', await call('POST', `/v1/forms/${U()}/approve`, { expectedRevision: 1 }), is(404, 403), '404/403');
check('forms', 'GET /v1/forms/:random/versions', await call('GET', `/v1/forms/${U()}/versions`), is(200, 404, 403), '200 empty/404/403');
check('forms', 'GET /v1/forms/:random/versions/1', await call('GET', `/v1/forms/${U()}/versions/1`), is(404, 403), '404/403');
check('forms', 'GET /v1/forms/:random/compare?from=1&to=2', await call('GET', `/v1/forms/${U()}/compare?from=1&to=2`), is(404, 403), '404/403');
if (e.FORM_ID) {
  check('forms', 'GET /v1/forms/:FORM_ID', await call('GET', `/v1/forms/${e.FORM_ID}`), is(200), '200');
  check('forms', 'GET /v1/forms/:FORM_ID/versions', await call('GET', `/v1/forms/${e.FORM_ID}/versions`), (r) => r.status === 200, '200');
}

// inspections read (+ DB 062 history, DB 070 queue)
const q = `tenantId=${T}${e.SITE_ID ? `&siteId=${e.SITE_ID}` : ''}`;
check('read', 'GET /v1/inspections', await call('GET', `/v1/inspections?${q}&limit=5`), (r) => r.status === 200 && Array.isArray(r.body) && r.body.length <= 5 && r.body.every((x) => !('answers' in x)), '200, <=5 rows, no answers');
check('read', 'GET /v1/inspections?mine=true (own rows only)', await call('GET', `/v1/inspections?${q}&mine=true`), (r) => r.status === 200 && Array.isArray(r.body), '200 array');
check('read', 'GET /v1/inspections?status=submitted,in_review', await call('GET', `/v1/inspections?${q}&status=submitted,in_review`), is(200), '200');
check('read', 'GET /v1/inspections?limit=0 (bad)', await call('GET', `/v1/inspections?${q}&limit=0`), is(400), '400');
check('read', 'GET /v1/inspections/review-queue (DB 070)', await call('GET', `/v1/inspections/review-queue?${q}&limit=5`), (r) => r.status === 200 && Array.isArray(r.body) && r.body.every((x) => 'waitingHours' in x && 'assignedToMe' in x && 'templateTitle' in x), '200, queue columns');
check('read', 'GET /v1/inspections/:random (404)', await call('GET', `/v1/inspections/${U()}`), is(404), '404');
check('read', 'GET /v1/inspections/:random/reviews (empty list)', await call('GET', `/v1/inspections/${U()}/reviews`), (r) => r.status === 200 && Array.isArray(r.body) && r.body.length === 0, '200 []');
check('read', 'GET /v1/inspections/:random/history (DB 062, empty list)', await call('GET', `/v1/inspections/${U()}/history`), (r) => r.status === 200 && Array.isArray(r.body) && r.body.length === 0, '200 []');
check('read', 'GET /v1/inspections/:random/findings (empty list)', await call('GET', `/v1/inspections/${U()}/findings`), (r) => r.status === 200 && Array.isArray(r.body) && r.body.length === 0, '200 []');
if (e.INSPECTION_ID) {
  const id = e.INSPECTION_ID;
  check('read', 'GET /v1/inspections/:INSPECTION_ID (has answers)', await call('GET', `/v1/inspections/${id}`), (r) => r.status === 200 && 'answers' in (r.body ?? {}), '200 with answers');
  check('read', '.../reviews (DB 070: flaggedQuestionIds column)', await call('GET', `/v1/inspections/${id}/reviews`), (r) => r.status === 200 && Array.isArray(r.body) && r.body.every((x) => 'flaggedQuestionIds' in x), '200, flaggedQuestionIds');
  check('read', '.../history (DB 062)', await call('GET', `/v1/inspections/${id}/history`), (r) => r.status === 200 && Array.isArray(r.body), '200');
  check('read', '.../findings (DB 070: photoRefs column)', await call('GET', `/v1/inspections/${id}/findings`), (r) => r.status === 200 && Array.isArray(r.body) && r.body.every((x) => 'photoRefs' in x), '200, photoRefs');
}

// sync: NOT called. api.inspection_sync stores every op result, even a rejected one, so one run would write a ledger row. QA's smoke covers sync.

// reviews (DB 062)
const R = U();
check('review', 'POST /v1/inspections/:random/review (refused)', await call('POST', `/v1/inspections/${R}/review`, { expectedRevision: 1, decision: 'approve' }), is(404, 403, 409), '404/403/409');
check('review', 'POST /v1/inspections/:random/resubmit (refused)', await call('POST', `/v1/inspections/${R}/resubmit`, { expectedRevision: 1 }), is(404, 403, 409), '404/403/409');
check('review', 'POST /v1/inspections/:random/reassign (404 for a non-manager or missing)', await call('POST', `/v1/inspections/${R}/reassign`, { expectedRevision: 1, membershipId: U() }), is(404, 403), '404/403');
check('review', 'POST /v1/inspections/:random/reopen (no DB function exists: the Backend answers 501)', await call('POST', `/v1/inspections/${R}/reopen`, { expectedRevision: 1, reason: 'live check' }), is(501), '501');

// evidence (DB 063/068; intents is not called)
check('evidence', 'POST /v1/evidence/:random/confirm (refused)', await call('POST', `/v1/evidence/${U()}/confirm`, { sha256: 'a'.repeat(64) }), is(404, 403, 409, 422), '404/403/409/422');
check('evidence', 'POST /v1/evidence/:random/discard (refused, no leak)', await call('POST', `/v1/evidence/${U()}/discard`, { tenantId: T }), is(403, 404), '403/404');
check('evidence', 'GET /v1/evidence/:random/download (refused)', await call('GET', `/v1/evidence/${U()}/download?tenantId=${T}`), is(404, 403, 409), '404/403/409');

// schedules (DB 069)
check('schedules', 'GET /v1/schedules', await call('GET', `/v1/schedules?tenantId=${T}`), (r) => r.status === 200 && Array.isArray(r.body), '200 array');
check('schedules', 'GET /v1/occurrences', await call('GET', `/v1/occurrences?tenantId=${T}`), (r) => r.status === 200 && Array.isArray(r.body), '200 array');
check('schedules', 'GET /v1/occurrences?overdue=maybe (bad is 400)', await call('GET', `/v1/occurrences?tenantId=${T}&overdue=maybe`), is(400), '400');
check('schedules', 'POST /v1/schedules/:random/cancel (refused)', await call('POST', `/v1/schedules/${U()}/cancel`, { expectedRevision: 1, reason: 'live check' }), is(404, 403), '404/403');
check('schedules', 'POST /v1/schedules/:random/reassign (refused)', await call('POST', `/v1/schedules/${U()}/reassign`, { expectedRevision: 1, membershipId: U() }), is(404, 403), '404/403');
check('schedules', 'POST /v1/schedules/:random/upgrade (refused)', await call('POST', `/v1/schedules/${U()}/upgrade`, { expectedRevision: 1 }), is(404, 403), '404/403');
check('schedules', 'GET /v1/occurrences?overdue=true (provisional rule)', await call('GET', `/v1/occurrences?tenantId=${T}&overdue=true&limit=5`), (r) => r.status === 200 && Array.isArray(r.body), '200 array');

// headers
const h = await call('GET', '/health', undefined, null);
check('headers', 'Cache-Control: no-store and no x-powered-by', h, (r) => r.headers?.get('cache-control') === 'no-store' && !r.headers?.get('x-powered-by'), 'no-store');

console.log(DRY ? `\n${rows.length} checks listed. DRY RUN: nothing was called, nothing was checked.` : `\n${rows.length} checks, ${fails} FAIL`);
process.exit(fails ? 1 : 0);
