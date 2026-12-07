#!/usr/bin/env node
// Live check: editing a PUBLISHED form replaces the served content in place.
// Staging rule (owner 56374532): revision/canary ceremony is for production only; on staging an edit replaces the
// existing version in place. Expected:
//   - PUT /v1/forms/:id on a published form answers 200 and the form stays published,
//   - revision increments and updatedAt moves,
//   - GET /v1/forms/:id returns the new content immediately,
//   - GET /v1/forms/:id/versions has one more row and its snapshot is the new content,
//   - no submit/approve round trip and no second person are needed for that edit path,
//   - the draft path, submit, return-to-draft and approve keep working exactly as before,
//   - a retired form still refuses the edit,
//   - retiring the edited published form and un-retiring it via POST /v1/forms/:id/status (status: 'published',
//     DB migration 202612040002) succeeds, increments revision, preserves the active version snapshot, and allows
//     subsequent in-place edits without regression.
//
// This script writes to the target it is pointed at. It creates its own fixture form (draft -> edit -> submit ->
// return -> submit -> approve by a second account -> published) so no existing form is disturbed, and it prints
// every request and response with the formId it used.
//
// Required env:
//   BASE_URL                 the Backend under test (http(s)://host, no trailing slash)
//   SUPABASE_URL             the project auth endpoint base
//   SUPABASE_ANON_KEY        public anon key (never printed)
//   TENANT_ID                workspace the fixture form is created in
//   AUTHOR_EMAIL             account that creates/edits (needs forms manage)
//   AUTHOR_PASSWORD_FILE     path to a 0600 file holding that account's password
//   APPROVER_EMAIL           second account that approves (needs forms approve)
//   APPROVER_PASSWORD_FILE   path to a 0600 file holding that account's password
// Optional:
//   RETIRED_FORM_ID          a retired form to prove it still refuses the edit
//   TRANSCRIPT_FILE          write the JSON transcript here
//
// Exit 0 = every assertion passed. Exit 1 = at least one failed (the transcript says which).
// No secrets are printed: tokens and passwords stay in memory, only status codes and bodies are shown.

import fs from 'node:fs';

const env = process.env;
const need = ['BASE_URL', 'SUPABASE_URL', 'SUPABASE_ANON_KEY', 'TENANT_ID', 'AUTHOR_EMAIL', 'AUTHOR_PASSWORD_FILE', 'APPROVER_EMAIL', 'APPROVER_PASSWORD_FILE'];
const missing = need.filter((k) => !env[k]);
if (missing.length) {
  console.error(`missing env: ${missing.join(', ')}`);
  process.exit(2);
}
const BASE = env.BASE_URL.replace(/\/+$/, '');
const ANON = env.SUPABASE_ANON_KEY;
const readPw = (p) => fs.readFileSync(p, 'utf8').trim();
const transcript = [];
const record = (entry) => { transcript.push(entry); console.log(JSON.stringify(entry)); };

async function login(email, password) {
  const r = await fetch(`${env.SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', apikey: ANON, authorization: `Bearer ${ANON}` },
    body: JSON.stringify({ email, password }),
  });
  const body = await r.json().catch(() => ({}));
  if (r.status !== 200 || !body.access_token) throw new Error(`sign-in failed for ${email}: ${r.status}`);
  return body.access_token;
}

async function call(tok, method, path, body) {
  const r = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'content-type': 'application/json', apikey: ANON, authorization: `Bearer ${tok}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let parsed;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text.slice(0, 400); }
  return { status: r.status, body: parsed };
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const def = (label) => ({
  sections: [{ id: 's1', title: { en: 'Section 1' }, questionIds: ['q1'] }],
  questions: [{
    id: 'q1', type: 'short_text', title: { en: label }, config: { maxLength: 100 },
    required: false, sectionId: 's1', conditions: [],
  }],
});

const results = [];
const check = (name, ok, detail) => { results.push({ check: name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`); };

try {
  const author = await login(env.AUTHOR_EMAIL, readPw(env.AUTHOR_PASSWORD_FILE));
  const approver = await login(env.APPROVER_EMAIL, readPw(env.APPROVER_PASSWORD_FILE));
  const tenantId = env.TENANT_ID;

  // 1. fixture, draft path first (unchanged behaviour): create, edit while draft, submit, return, submit, approve
  const createBody = { tenantId, title: { en: `QA edit-in-place ${stamp}` }, category: 'QA', definition: def(`edit-in-place ${stamp}`), languages: ['en'] };
  const created = await call(author, 'POST', '/v1/forms', createBody);
  record({ step: 'create', request: { method: 'POST', path: '/v1/forms', body: createBody }, response: created });
  if (created.status !== 201 && created.status !== 200) throw new Error(`create failed: ${created.status}`);
  const id = created.body.id;

  // PUT takes the form body without tenantId (SaveFormDto); sending it is a 400.
  const draftEditBody = { title: { en: `QA edit-in-place ${stamp} draft2` }, category: 'QA', definition: def(`edit-in-place ${stamp} draft2`), languages: ['en'], expectedRevision: 1 };
  const draftEdit = await call(author, 'PUT', `/v1/forms/${id}`, draftEditBody);
  record({ step: 'edit-draft', request: { method: 'PUT', path: `/v1/forms/${id}`, body: draftEditBody }, response: draftEdit });
  const afterDraftEdit = await call(author, 'GET', `/v1/forms/${id}`);
  record({ step: 'read-draft', request: { method: 'GET', path: `/v1/forms/${id}` }, response: afterDraftEdit });
  check('a draft edit still stays draft', draftEdit.status === 200 && afterDraftEdit.body?.status === 'draft', `status=${afterDraftEdit.body?.status} revision=${afterDraftEdit.body?.revision}`);
  const draftVersions = await call(author, 'GET', `/v1/forms/${id}/versions`);
  record({ step: 'versions-draft', request: { method: 'GET', path: `/v1/forms/${id}/versions` }, response: draftVersions });
  check('a draft edit writes no version row', Array.isArray(draftVersions.body) && draftVersions.body.length === 0, `count=${draftVersions.body?.length}`);

  const rev = afterDraftEdit.body.revision;
  const submitted = await call(author, 'POST', `/v1/forms/${id}/submit`, { expectedRevision: rev, changeNote: 'edit-in-place live check' });
  record({ step: 'submit', request: { method: 'POST', path: `/v1/forms/${id}/submit`, body: { expectedRevision: rev, changeNote: 'edit-in-place live check' } }, response: submitted });
  const returned = await call(author, 'POST', `/v1/forms/${id}/return`, { expectedRevision: rev, reason: 'return path live check' });
  record({ step: 'return-to-draft', request: { method: 'POST', path: `/v1/forms/${id}/return`, body: { expectedRevision: rev, reason: 'return path live check' } }, response: returned });
  const afterReturn = await call(author, 'GET', `/v1/forms/${id}`);
  check('return to draft still works', returned.status === 204 && afterReturn.body?.status === 'draft', `status=${returned.status} form=${afterReturn.body?.status}`);

  const resubmitted = await call(author, 'POST', `/v1/forms/${id}/submit`, { expectedRevision: rev, changeNote: 'edit-in-place live check resubmit' });
  record({ step: 'submit-again', request: { method: 'POST', path: `/v1/forms/${id}/submit`, body: { expectedRevision: rev, changeNote: 'edit-in-place live check resubmit' } }, response: resubmitted });
  const approved = await call(approver, 'POST', `/v1/forms/${id}/approve`, { expectedRevision: rev });
  record({ step: 'approve', request: { method: 'POST', path: `/v1/forms/${id}/approve`, body: { expectedRevision: rev } }, response: approved });
  check('submit and approve still publish', approved.status === 200, `approve=${approved.status} version=${approved.body?.version}`);

  const before = await call(author, 'GET', `/v1/forms/${id}`);
  record({ step: 'read-before', request: { method: 'GET', path: `/v1/forms/${id}` }, response: before });
  check('fixture is published before the edit', before.body?.status === 'published', `status=${before.body?.status} revision=${before.body?.revision}`);

  // 2. the edit under test
  const editBody = {
    expectedRevision: before.body.revision,
    title: { en: `QA edit-in-place ${stamp} v2` },
    category: 'QA',
    definition: def(`edit-in-place ${stamp} v2`),
    languages: ['en'],
  };
  const put = await call(author, 'PUT', `/v1/forms/${id}`, editBody);
  record({ step: 'edit', request: { method: 'PUT', path: `/v1/forms/${id}`, body: editBody }, response: put });
  check('PUT on a published form answers 200', put.status === 200, `status=${put.status}`);

  const after = await call(author, 'GET', `/v1/forms/${id}`);
  record({ step: 'read-after', request: { method: 'GET', path: `/v1/forms/${id}` }, response: after });
  check('form is still published after the edit', after.body?.status === 'published', `status=${after.body?.status}`);
  check('revision moved by one', after.body?.revision === before.body.revision + 1, `revision ${before.body?.revision} -> ${after.body?.revision}`);
  check('updatedAt moved', after.body?.updatedAt !== before.body?.updatedAt, `${before.body?.updatedAt} -> ${after.body?.updatedAt}`);
  check('GET returns the new content', after.body?.title?.en === editBody.title.en && after.body?.definition?.questions?.[0]?.title?.en === editBody.definition.questions[0].title.en);

  // 3. the served version moved with it
  const versions = await call(author, 'GET', `/v1/forms/${id}/versions`);
  record({ step: 'versions', request: { method: 'GET', path: `/v1/forms/${id}/versions` }, response: versions });
  const list = Array.isArray(versions.body) ? versions.body : [];
  check('versions gained exactly one row', list.length === 2, `count=${list.length}`);
  const newest = list[0];
  const snap = newest ? await call(author, 'GET', `/v1/forms/${id}/versions/${newest.version}`) : { status: 0, body: null };
  record({ step: 'newest-snapshot', request: { method: 'GET', path: `/v1/forms/${id}/versions/${newest?.version}` }, response: snap });
  check('newest version snapshot is the edited content', snap.body?.title?.en === editBody.title.en && snap.body?.template_revision === after.body?.revision,
    `snapshot.title=${snap.body?.title?.en} template_revision=${snap.body?.template_revision}`);

  // 4. the edit path needs no approval round trip
  const secondBody = { ...editBody, expectedRevision: after.body.revision, title: { en: `QA edit-in-place ${stamp} v3` }, definition: def(`edit-in-place ${stamp} v3`) };
  const second = await call(author, 'PUT', `/v1/forms/${id}`, secondBody);
  record({ step: 'edit-again', request: { method: 'PUT', path: `/v1/forms/${id}`, body: secondBody }, response: second });
  check('a second edit needs no approval', second.status === 200, `status=${second.status}`);
  const final = await call(author, 'GET', `/v1/forms/${id}`);
  record({ step: 'read-final', request: { method: 'GET', path: `/v1/forms/${id}` }, response: final });
  check('form still published after the second edit', final.body?.status === 'published', `status=${final.body?.status} revision=${final.body?.revision}`);

  // 5. BE-03 (DB migration 202612040002): retire the edited published form -> verify edit refusal -> un-retire to published -> verify active version consistency -> edit in place again
  const retireBody = { expectedRevision: final.body.revision, status: 'retired', reason: 'retire after in-place edit live check' };
  const retireRes = await call(author, 'POST', `/v1/forms/${id}/status`, retireBody);
  record({ step: 'retire-edited-published', request: { method: 'POST', path: `/v1/forms/${id}/status`, body: retireBody }, response: retireRes });
  check('retire edited published form answers 204', retireRes.status === 204, `status=${retireRes.status}`);

  const afterRetire = await call(author, 'GET', `/v1/forms/${id}`);
  record({ step: 'read-after-retire', request: { method: 'GET', path: `/v1/forms/${id}` }, response: afterRetire });
  check('form status is retired and revision incremented', afterRetire.body?.status === 'retired' && afterRetire.body?.revision === final.body.revision + 1,
    `status=${afterRetire.body?.status} revision=${afterRetire.body?.revision}`);

  const refusedOnRetired = await call(author, 'PUT', `/v1/forms/${id}`, {
    expectedRevision: afterRetire.body.revision,
    title: { en: 'should be refused while retired' },
    category: 'QA',
    definition: def('should be refused while retired'),
    languages: ['en'],
  });
  record({ step: 'edit-while-retired', request: { method: 'PUT', path: `/v1/forms/${id}`, body: { expectedRevision: afterRetire.body.revision } }, response: refusedOnRetired });
  check('retired fixture refuses in-place edit with 409', refusedOnRetired.status === 409, `status=${refusedOnRetired.status} code=${refusedOnRetired.body?.code}`);

  const unretireBody = { expectedRevision: afterRetire.body.revision, status: 'published' };
  const unretireRes = await call(author, 'POST', `/v1/forms/${id}/status`, unretireBody);
  record({ step: 'unretire-edited-form', request: { method: 'POST', path: `/v1/forms/${id}/status`, body: unretireBody }, response: unretireRes });
  check('un-retire after published edit in place answers 204 (DB 202612040002)', unretireRes.status === 204, `status=${unretireRes.status} code=${unretireRes.body?.code}`);

  const afterUnretire = await call(author, 'GET', `/v1/forms/${id}`);
  record({ step: 'read-after-unretire', request: { method: 'GET', path: `/v1/forms/${id}` }, response: afterUnretire });
  check('un-retired form is published and revision incremented', afterUnretire.body?.status === 'published' && afterUnretire.body?.revision === afterRetire.body.revision + 1,
    `status=${afterUnretire.body?.status} revision=${afterUnretire.body?.revision}`);
  check('un-retired form serves the latest edited content (v3)', afterUnretire.body?.title?.en === secondBody.title.en,
    `title=${afterUnretire.body?.title?.en}`);

  const versionsAfterUnretire = await call(author, 'GET', `/v1/forms/${id}/versions`);
  record({ step: 'versions-after-unretire', request: { method: 'GET', path: `/v1/forms/${id}/versions` }, response: versionsAfterUnretire });
  const unretiredList = Array.isArray(versionsAfterUnretire.body) ? versionsAfterUnretire.body : [];
  const unretiredNewest = unretiredList[0];
  const unretiredSnap = unretiredNewest ? await call(author, 'GET', `/v1/forms/${id}/versions/${unretiredNewest.version}`) : { status: 0, body: null };
  record({ step: 'snapshot-after-unretire', request: { method: 'GET', path: `/v1/forms/${id}/versions/${unretiredNewest?.version}` }, response: unretiredSnap });
  check('active version snapshot matches edited v3 content after un-retire',
    unretiredSnap.body?.title?.en === secondBody.title.en,
    `version=${unretiredNewest?.version} snapshot.title=${unretiredSnap.body?.title?.en} template_revision=${unretiredSnap.body?.template_revision}`);

  // Non-regression: edit in place again (v4) after un-retire
  const postUnretireEditBody = {
    ...secondBody,
    expectedRevision: afterUnretire.body.revision,
    title: { en: `QA edit-in-place ${stamp} v4-after-unretire` },
    definition: def(`edit-in-place ${stamp} v4-after-unretire`),
  };
  const postUnretirePut = await call(author, 'PUT', `/v1/forms/${id}`, postUnretireEditBody);
  record({ step: 'edit-after-unretire', request: { method: 'PUT', path: `/v1/forms/${id}`, body: postUnretireEditBody }, response: postUnretirePut });
  check('in-place edit after un-retire answers 200 (non-regression)', postUnretirePut.status === 200, `status=${postUnretirePut.status}`);
  const finalStateAfterUnretire = await call(author, 'GET', `/v1/forms/${id}`);
  record({ step: 'read-after-post-unretire-edit', request: { method: 'GET', path: `/v1/forms/${id}` }, response: finalStateAfterUnretire });
  check('form stays published with v4 content after post-unretire edit',
    finalStateAfterUnretire.body?.status === 'published' && finalStateAfterUnretire.body?.title?.en === postUnretireEditBody.title.en,
    `status=${finalStateAfterUnretire.body?.status} revision=${finalStateAfterUnretire.body?.revision}`);

  // 6. optional external retired form check
  if (env.RETIRED_FORM_ID) {
    const retired = await call(author, 'GET', `/v1/forms/${env.RETIRED_FORM_ID}`);
    record({ step: 'read-retired', request: { method: 'GET', path: `/v1/forms/${env.RETIRED_FORM_ID}` }, response: retired });
    const refused = await call(author, 'PUT', `/v1/forms/${env.RETIRED_FORM_ID}`, {
      expectedRevision: retired.body?.revision, title: { en: 'should not land' }, category: retired.body?.category ?? 'QA',
      definition: def('should not land'), languages: retired.body?.languages ?? ['en'],
    });
    record({ step: 'edit-retired', request: { method: 'PUT', path: `/v1/forms/${env.RETIRED_FORM_ID}`, body: { expectedRevision: retired.body?.revision } }, response: refused });
    check('retired form refuses the edit', refused.status === 409, `status=${refused.status} code=${refused.body?.code}`);
    const stillRetired = await call(author, 'GET', `/v1/forms/${env.RETIRED_FORM_ID}`);
    record({ step: 'read-retired-after', request: { method: 'GET', path: `/v1/forms/${env.RETIRED_FORM_ID}` }, response: stillRetired });
    check('retired form is unchanged', stillRetired.body?.status === 'retired' && stillRetired.body?.revision === retired.body?.revision,
      `status=${stillRetired.body?.status} revision=${stillRetired.body?.revision}`);
  }

  const finalVersions = await call(author, 'GET', `/v1/forms/${id}/versions`);
  record({ step: 'fixture', formId: id, tenantId, finalState: { status: finalStateAfterUnretire.body?.status, revision: finalStateAfterUnretire.body?.revision, updatedAt: finalStateAfterUnretire.body?.updatedAt, versions: finalVersions.body?.length } });
} catch (e) {
  console.error(`ERROR ${e.message}`);
  results.push({ check: 'run', ok: false, detail: e.message });
}

if (env.TRANSCRIPT_FILE) fs.writeFileSync(env.TRANSCRIPT_FILE, transcript.map((e) => JSON.stringify(e)).join('\n') + '\n');
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
