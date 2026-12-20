import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acquireLock } from './lock';
import { decideMode, loadConfig } from './config';
import { scrub } from './log';
import { ALLOWED_RPCS, callRpc, DbClient, safeDbName } from './rpc';
import { ALERT_PENDING_MINUTES, fullObjectBytes, runOnce, RunOptions } from './run';
import { createScanner, HttpMalwareScanner, MalwareScanner } from './scanner';
import { EVIDENCE_BUCKET, HttpStorage, normEtag, QUARANTINE_BUCKET, StorageClient } from './storage';

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const asc = (s: string) => Array.from(s).map((c) => c.charCodeAt(0));
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9]);
const PDF = Uint8Array.from(asc('%PDF-1.7 hello'));
const HEIC = Uint8Array.from([0, 0, 0, 24, ...asc('ftyp'), ...asc('heic'), 0, 0, 0, 0, ...asc('mif1'), ...asc('heic')]);
/** Layer 2 is mandatory now: every run in this file gets a scanner, and the tests that need another verdict pass their own. */
const cleanScanner = { async scan() { return { verdict: 'clean' as const }; } };
const opts = (o: Partial<RunOptions> = {}): RunOptions => ({ apply: false, limit: 20, objectTimeoutMs: 1000, deadlineMs: 60000, scanner: cleanScanner, ...o });
const row = (n: number, bytes: Uint8Array, mime: string, extra: Record<string, unknown> = {}) => ({ evidenceId: U(n), tenantId: U(900), storageKey: `t/${n}/file`, fileName: 'x', mimeType: mime, sizeBytes: bytes.length, objectId: U(500 + n), objectEtag: `etag${n}`, ...extra });

interface World { pending?: unknown; quarantine?: unknown; cleanup?: unknown; failReport?: Record<string, string>; }
function mkDb(w: World) {
  const calls: Array<{ text: string; params: unknown[] }> = [];
  const db: DbClient = {
    async query(text, params) {
      calls.push({ text, params });
      if (text.includes('evidence_worker_pending_scans')) return { rows: [{ r: w.pending ?? [] }] };
      if (text.includes('evidence_worker_quarantine(')) return { rows: [{ r: w.quarantine ?? [] }] };
      if (text.includes('evidence_worker_cleanup(')) return { rows: [{ r: w.cleanup ?? { dryRun: true, expiredRejected: 0, storageKeys: [], evidenceIds: [], quarantineKeys: [], quarantineEvidenceIds: [] } }] };
      if (text.includes('evidence_worker_report_scan')) { const m = w.failReport?.[String(params[1])]; if (m) throw Object.assign(new Error(m), { code: '22023' }); return { rows: [{ r: null }] }; }
      return { rows: [{ r: 1 }] };
    },
    async end() { /* nothing */ },
  };
  return { db, calls, names: () => calls.map((c) => /api\.(\w+)\(/.exec(c.text)?.[1]) };
}
function mkStorage(objects: Record<string, Uint8Array>, failMove = false, etags: Record<string, string | null> = {}) {
  const log: string[] = [];
  const st: StorageClient = {
    async read(bucket, key) { log.push(`read:${bucket}:${key}`); const b = objects[key]; if (!b) throw new Error('storage_read_404'); return { etag: etags[key] !== undefined ? etags[key] : `etag${key.split('/')[1]}`, chunks: (async function* () { yield b.subarray(0, 5); yield b.subarray(5); })() }; },
    async move(f, t, key) { log.push(`move:${f}:${t}:${key}`); if (failMove) throw new Error('storage_move_500'); },
    async remove(bucket, key) { log.push(`remove:${bucket}:${key}`); },
  };
  return { st, log };
}
const sink = () => { const events: Array<[string, Record<string, unknown>]> = []; return { events, log: (e: string, f: Record<string, unknown> = {}) => { events.push([e, f]); } }; };

describe('Worker draft (mocked only: no database, no Storage, no TEST)', () => {
  it('the allowlist is exactly the 6 DE functions; anything else is refused before any query; SQL is one fixed shape; DB text never escapes', async () => {
    expect([...ALLOWED_RPCS].sort()).toEqual(['evidence_worker_cleanup', 'evidence_worker_cleanup_done', 'evidence_worker_pending_scans', 'evidence_worker_quarantine', 'evidence_worker_quarantine_done', 'evidence_worker_report_scan']);
    const w = mkDb({});
    for (const bad of ['evidence_report_scan', 'evidence_cleanup_expired', 'x; drop table y', 'toString', '__proto__']) await expect(callRpc(w.db, bad as never, [])).rejects.toMatchObject({ name2: 'rpc_not_allowed' });
    await expect(callRpc(w.db, 'evidence_worker_cleanup', [true])).rejects.toMatchObject({ name2: 'wrong_argument_count' });
    expect(w.calls).toEqual([]);
    await callRpc(w.db, 'evidence_worker_cleanup', [true, 5]);
    expect(w.calls[0].text).toBe('select api.evidence_worker_cleanup($1::boolean, $2::integer) as r');
    expect(safeDbName(new Error('password authentication failed for user "x" at host 10.0.0.1'))).toBe('unknown_error');
    expect(safeDbName(Object.assign(new Error('boom boom'), { code: '28P01' }))).toBe('sqlstate_28P01');
    expect(safeDbName(new Error('evidence_object_changed'))).toBe('evidence_object_changed');
  });

  it('log scrub: only ids, short names, numbers and booleans pass; keys, file names, hashes and secrets are omitted', () => {
    expect(scrub('tenant/abc/def.jpg')).toBe('[omitted]'); expect(scrub('photo.jpg')).toBe('[omitted]'); expect(scrub('0123456789abcdef0123456789abcdef')).toBe('[omitted]'); expect(scrub('a'.repeat(64))).toBe('[omitted]'); expect(scrub('postgresql://u:p@h/db')).toBe('[omitted]');
    expect(scrub(U(1))).toBe(U(1)); expect(scrub('dry-run')).toBe('dry-run'); expect(scrub(5)).toBe(5); expect(scrub([U(1), 'a b'])).toEqual([U(1), '[omitted]']);
  });

  it('config: only the worker role may log in, TLS required, errors never contain a value, other env is ignored', () => {
    const ok = { WORKER_DATABASE_URL: 'postgresql://sentriq_evidence_worker_login.abcd:SECRETPW@h.pooler.supabase.com:5432/postgres', WORKER_SUPABASE_URL: 'https://abcd.supabase.co', WORKER_STORAGE_TOKEN: 'TOKENVALUE', WORKER_CLAMAV_HOST: 'clamav.internal', SUPABASE_SERVICE_ROLE_KEY: 'IGNORED' };
    expect(loadConfig(ok)).toEqual({ databaseUrl: ok.WORKER_DATABASE_URL, supabaseUrl: ok.WORKER_SUPABASE_URL, storageToken: 'TOKENVALUE', clamavHost: 'clamav.internal', clamavPort: 3310 });
    expect(Object.keys(loadConfig(ok)).sort()).toEqual(['clamavHost', 'clamavPort', 'databaseUrl', 'storageToken', 'supabaseUrl']);
    const bads: Array<Record<string, string>> = [{ WORKER_DATABASE_URL: 'postgresql://postgres.abcd:SECRETPW@h/db' }, { WORKER_DATABASE_URL: 'postgresql://sentriq_evidence_worker_login_x:SECRETPW@h/db' }, { WORKER_DATABASE_URL: 'postgresql://service_role:SECRETPW@h/db' }, { WORKER_DATABASE_URL: 'postgresql://sentriq_evidence_worker:SECRETPW@h/db?sslmode=disable' }, { WORKER_DATABASE_URL: 'mysql://sentriq_evidence_worker:SECRETPW@h/db' }, { WORKER_DATABASE_URL: 'not a url SECRETPW' }, { WORKER_DATABASE_URL: '' }, { WORKER_STORAGE_TOKEN: '' }, { WORKER_SUPABASE_URL: 'https://evil.example.com' }];
    for (const b of bads) { let msg = ''; try { loadConfig({ ...ok, ...b }); } catch (e) { msg = (e as Error).message; } expect(msg).not.toBe(''); expect(msg).not.toMatch(/SECRETPW|TOKENVALUE/); }
    // Layer 2 is mandatory: no scanner, two scanners, a scanner option without its scanner, and an HTTP scanner without a token are all refused.
    const scannerCases: Array<[Record<string, string>, string]> = [
      [{ WORKER_CLAMAV_HOST: '' }, 'config_missing:WORKER_SCANNER'],
      [{ WORKER_SCANNER_URL: 'https://scanner.example.com/scan', WORKER_SCANNER_TOKEN: 'S' }, 'config_conflict:two_scanners_configured'],
      [{ WORKER_CLAMAV_HOST: '', WORKER_CLAMAV_PORT: '3310', WORKER_SCANNER_URL: 'https://scanner.example.com/scan', WORKER_SCANNER_TOKEN: 'S' }, 'config_invalid:WORKER_CLAMAV_PORT_without_WORKER_CLAMAV_HOST'],
      [{ WORKER_SCANNER_TOKEN: 'S' }, 'config_invalid:WORKER_SCANNER_TOKEN_without_WORKER_SCANNER_URL'],
      [{ WORKER_CLAMAV_HOST: '', WORKER_SCANNER_URL: 'https://scanner.example.com/scan' }, 'config_missing:WORKER_SCANNER_TOKEN'],
      [{ WORKER_CLAMAV_HOST: 'not a host SECRETPW' }, 'config_invalid:WORKER_CLAMAV_HOST'],
    ];
    for (const [b, want] of scannerCases) {
      let msg = ''; try { loadConfig({ ...ok, ...b }); } catch (e) { msg = (e as Error).message; }
      expect(msg).toBe(want);
      expect(msg).not.toMatch(/SECRETPW|TOKENVALUE/);
    }
    // There is no default scanner: createScanner refuses a configuration it cannot build one from.
    expect(() => createScanner({ databaseUrl: 'x', supabaseUrl: 'https://abcd.supabase.co', storageToken: 'T' })).toThrow('scanner_not_configured');
  });

  it('mode: dry-run is the default; --apply needs WORKER_APPLY=yes; any other argument is refused', () => {
    expect(decideMode([], {})).toEqual({ refused: false, apply: false, downgraded: false });
    expect(decideMode(['--apply'], {})).toEqual({ refused: false, apply: false, downgraded: true });
    expect(decideMode(['--apply'], { WORKER_APPLY: 'yes' }).apply).toBe(true);
    expect(decideMode([], { WORKER_APPLY: 'yes' }).apply).toBe(false);
    expect(decideMode(['postgresql://u:p@h/db'], {}).refused).toBe(true); expect(decideMode(['--token=abc'], {}).refused).toBe(true);
  });

  it('dry-run: reads and counts, calls no report, no move, no delete, cleanup is asked as dry', async () => {
    const w = mkDb({ pending: [row(1, JPEG, 'image/jpeg'), row(2, JPEG, 'image/png'), row(3, PDF, 'application/pdf')], quarantine: [{ evidenceId: U(4), fromBucket: EVIDENCE_BUCKET, toBucket: QUARANTINE_BUCKET, storageKey: 't/4/file' }], cleanup: { expiredRejected: 2, storageKeys: ['t/5/file'], evidenceIds: [U(5)], quarantineKeys: [], quarantineEvidenceIds: [] } });
    const s = mkStorage({ 't/1/file': JPEG, 't/2/file': JPEG, 't/3/file': PDF }); const l = sink();
    const sum = await runOnce(w.db, s.st, l.log, opts());
    expect(sum).toMatchObject({ mode: 'dry-run', pendingSeen: 3, typeVerified: 2, typeRejected: 1, quarantineSeen: 1, quarantined: 0, deletable: 1, deleted: 0, errors: 0 });
    expect(w.names()).toEqual(['evidence_worker_pending_scans', 'evidence_worker_quarantine', 'evidence_worker_cleanup']);
    expect(w.calls[2].params).toEqual([true, 20]);
    expect(s.log.every((x) => x.startsWith('read:'))).toBe(true);
  });

  it('apply: type verified gets sha256, size, detected type, object id and etag; a renamed or HEIC file is type_rejected with nothing else; only allowlisted SQL runs', async () => {
    const w = mkDb({ pending: [row(1, JPEG, 'image/jpeg'), row(2, JPEG, 'image/png'), row(3, HEIC, 'image/heic'), row(4, PNG, 'image/png')] });
    const s = mkStorage({ 't/1/file': JPEG, 't/2/file': JPEG, 't/3/file': HEIC, 't/4/file': PNG });
    const sum = await runOnce(w.db, s.st, sink().log, opts({ apply: true }));
    expect(sum).toMatchObject({ typeVerified: 2, typeRejected: 2, errors: 0 });
    const reports = w.calls.filter((c) => c.text.includes('report_scan'));
    expect(reports[0].params).toEqual([U(900), U(1), 'clean', createHash('sha256').update(JPEG).digest('hex'), JPEG.length, 'image/jpeg', U(501), 'etag1']);
    expect(reports[1].params).toEqual([U(900), U(2), 'type_rejected', null, null, null, null, null]);
    expect(reports[2].params).toEqual([U(900), U(3), 'type_rejected', null, null, null, null, null]);
    expect(reports[3].params[3]).toBe(createHash('sha256').update(PNG).digest('hex'));
    for (const c of w.calls) expect(c.text).toMatch(/^select api\.evidence_worker_(pending_scans|report_scan|cleanup|cleanup_done|quarantine|quarantine_done)\(.*\) as r$/);
  });

  it('apply: a stored size that differs from the row is an error (no report); a DB refusal is counted and the batch goes on; bad rows and bad keys are refused', async () => {
    const w = mkDb({ pending: [row(1, JPEG, 'image/jpeg', { sizeBytes: JPEG.length + 1 }), row(2, JPEG, 'image/jpeg'), row(3, JPEG, 'image/jpeg', { storageKey: '../x' }), { evidenceId: 'nope' }, row(4, PDF, 'application/pdf')], failReport: { [U(2)]: 'evidence_object_changed' } });
    const s = mkStorage({ 't/1/file': JPEG, 't/2/file': JPEG, 't/4/file': PDF }); const l = sink();
    const sum = await runOnce(w.db, s.st, l.log, opts({ apply: true }));
    expect(sum).toMatchObject({ errors: 3, reportRefused: 1, typeVerified: 1 });
    expect(w.calls.filter((c) => c.text.includes('report_scan')).map((c) => c.params[1])).toEqual([U(2), U(4)]);
    expect(s.log.some((x) => x.includes('../'))).toBe(false);
    expect(l.events.find((e) => e[0] === 'report_refused')?.[1]).toEqual({ evidenceId: U(2), reason: 'evidence_object_changed' });
  });

  it('quarantine (SIMULATED infected rows; no real scanner exists): move then done, per id; a wrong bucket in the answer is refused without any move; a failed move reports nothing', async () => {
    const good = { evidenceId: U(7), fromBucket: EVIDENCE_BUCKET, toBucket: QUARANTINE_BUCKET, storageKey: 't/7/file' };
    const wrong = { evidenceId: U(8), fromBucket: 'other', toBucket: QUARANTINE_BUCKET, storageKey: 't/8/file' };
    const w = mkDb({ quarantine: [good, wrong] }); const s = mkStorage({});
    const sum = await runOnce(w.db, s.st, sink().log, opts({ apply: true }));
    expect(s.log).toEqual([`move:${EVIDENCE_BUCKET}:${QUARANTINE_BUCKET}:t/7/file`]);
    expect(w.calls.filter((c) => c.text.includes('quarantine_done')).map((c) => c.params)).toEqual([[[U(7)]]]);
    expect(sum).toMatchObject({ quarantined: 1, errors: 1 }); expect(sum.alerts).toContain('quarantine_stuck');
    const w2 = mkDb({ quarantine: [good] }); const s2 = mkStorage({}, true);
    const sum2 = await runOnce(w2.db, s2.st, sink().log, opts({ apply: true }));
    expect(w2.names()).not.toContain('evidence_worker_quarantine_done'); expect(sum2.alerts).toEqual(expect.arrayContaining(['errors', 'quarantine_stuck']));
  });

  it('cleanup apply: deletes in the right bucket, then reports done per id; a failed delete is not reported; dry never deletes', async () => {
    const cleanup = { expiredRejected: 1, storageKeys: ['t/5/file', 't/6/file'], evidenceIds: [U(5), U(6)], quarantineKeys: ['t/9/file'], quarantineEvidenceIds: [U(9)] };
    const w = mkDb({ cleanup }); const s = mkStorage({});
    const st2: StorageClient = { ...s.st, async remove(b, k) { s.log.push(`remove:${b}:${k}`); if (k === 't/6/file') throw new Error('storage_delete_500'); } };
    const sum = await runOnce(w.db, st2, sink().log, opts({ apply: true }));
    expect(s.log).toEqual([`remove:${EVIDENCE_BUCKET}:t/5/file`, `remove:${EVIDENCE_BUCKET}:t/6/file`, `remove:${QUARANTINE_BUCKET}:t/9/file`]);
    expect(w.calls.filter((c) => c.text.includes('cleanup_done')).map((c) => c.params)).toEqual([[[U(5)]], [[U(9)]]]);
    expect(w.calls.find((c) => c.text.includes('evidence_worker_cleanup('))?.params).toEqual([false, 20]);
    expect(sum).toMatchObject({ deleted: 2, errors: 1, cleanupExpired: 1 });
  });

  it('alerts: backlog older than 60 min, a full batch, and a deadline raise an alert; a bad shape from the DB is an error, never a guess', async () => {
    const now = Date.parse('2026-11-29T12:00:00Z'); const old = new Date(now - (ALERT_PENDING_MINUTES + 1) * 60000).toISOString();
    const w = mkDb({ pending: [row(1, JPEG, 'image/jpeg', { createdAt: old })] }); const s = mkStorage({ 't/1/file': JPEG });
    expect((await runOnce(w.db, s.st, sink().log, opts({ now: () => now }))).alerts).toContain('pending_older_than_60_min');
    const q = mkDb({ quarantine: [{ evidenceId: U(1), fromBucket: EVIDENCE_BUCKET, toBucket: QUARANTINE_BUCKET, storageKey: 'k', createdAt: new Date(now - 16 * 60000).toISOString() }] });
    expect((await runOnce(q.db, s.st, sink().log, opts({ now: () => now }))).alerts).toContain('infected_not_quarantined_over_15_min');
    const full = mkDb({ pending: [row(1, JPEG, 'image/jpeg')] });
    const sum = await runOnce(full.db, s.st, sink().log, opts({ apply: true, limit: 1 }));
    expect(sum.backlogMayRemain).toBe(true); expect(sum.backlogAgeUnknown).toBe(true); expect(sum.alerts).toContain('backlog_may_remain');
    let t = 0; const slow = await runOnce(mkDb({ pending: [row(1, JPEG, 'image/jpeg'), row(2, JPEG, 'image/jpeg')] }).db, s.st, sink().log, opts({ deadlineMs: 5, now: () => (t += 10) }));
    expect(slow.deadlineHit).toBe(true); expect(slow.alerts).toContain('deadline_hit');
    const bad = await runOnce(mkDb({ pending: { not: 'an array' } }).db, s.st, sink().log, opts());
    expect(bad.errors).toBeGreaterThan(0);
  });

  it('run lock: a second run is refused, a stale lock is taken over, release frees it', () => {
    const p = join(mkdtempSync(join(tmpdir(), 'wl-')), 'lock');
    const r1 = acquireLock(p); expect(r1).not.toBeNull(); expect(acquireLock(p)).toBeNull();
    const old = new Date(Date.now() - 20 * 60000); utimesSync(p, old, old);
    const r2 = acquireLock(p); expect(r2).not.toBeNull(); r2?.(); expect(existsSync(p)).toBe(false); expect(acquireLock(p)).not.toBeNull();
  });

  it('HttpStorage: the token only goes in the authorization header; only the two buckets; bad keys refused; 404 on delete is fine', async () => {
    const f = jest.fn().mockResolvedValue({ ok: true, status: 200, headers: new Headers(), body: { getReader: () => ({ read: async () => ({ done: true }), cancel: async () => undefined }) } });
    const st = new HttpStorage('https://abcd.supabase.co', 'TOK', f as never); const sig = new AbortController().signal;
    for await (const _ of (await st.read(EVIDENCE_BUCKET, 'a b/c.jpg', sig)).chunks) { void _; }
    expect(f.mock.calls[0][0]).toBe('https://abcd.supabase.co/storage/v1/object/authenticated/sentriq-hse-evidence/a%20b/c.jpg'); expect(f.mock.calls[0][1].headers.authorization).toBe('Bearer TOK');
    await st.move(EVIDENCE_BUCKET, QUARANTINE_BUCKET, 'k/1', sig);
    expect(JSON.parse(f.mock.calls[1][1].body)).toEqual({ bucketId: EVIDENCE_BUCKET, sourceKey: 'k/1', destinationBucket: QUARANTINE_BUCKET, destinationKey: 'k/1' }); expect(String(f.mock.calls[1][0])).not.toContain('TOK');
    await expect(st.read('public-bucket', 'k', sig)).rejects.toThrow('storage_target_refused'); await expect(st.remove(EVIDENCE_BUCKET, '../x', sig)).rejects.toThrow('storage_target_refused');
    const g = jest.fn().mockResolvedValue({ ok: false, status: 404 }); await expect(new HttpStorage('https://abcd.supabase.co', 'TOK', g as never).remove(EVIDENCE_BUCKET, 'k', sig)).resolves.toBeUndefined();
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('revision 461: an unexpected refusal alerts; the same file refused 3 runs in a row alerts; a mismatch of ETag is refused; sslmode in the URL is refused; a token refusal has its own name', async () => {
    // (1) unexpected refusal name is an error and an alert
    const w1 = mkDb({ pending: [row(1, JPEG, 'image/jpeg')], failReport: { [U(1)]: 'evidence_hash_mismatch' } });
    const a = await runOnce(w1.db, mkStorage({ 't/1/file': JPEG }).st, sink().log, opts({ apply: true }));
    expect(a.errors).toBe(1); expect(a.alerts).toContain('errors');
    // benign refusal alone: no alert on the first run, alert on the third run in a row, reset when the file stops being refused
    let saved: Record<string, number> = {}; const store = { load: () => ({ ...saved }), save: (r: Record<string, number>) => { saved = { ...r }; } };
    const results: string[][] = [];
    for (let i = 0; i < 3; i++) { const w = mkDb({ pending: [row(2, JPEG, 'image/jpeg')], failReport: { [U(2)]: 'evidence_not_pending' } }); results.push((await runOnce(w.db, mkStorage({ 't/2/file': JPEG }).st, sink().log, opts({ apply: true, refusals: store }))).alerts); }
    expect(results).toEqual([[], [], ['same_file_refused_3_runs']]); expect(saved).toEqual({ [U(2)]: 3 });
    await runOnce(mkDb({ pending: [] }).db, mkStorage({}).st, sink().log, opts({ apply: true, refusals: store })); expect(saved).toEqual({});
    // dry-run does not touch the store
    saved = { [U(2)]: 2 }; await runOnce(mkDb({ pending: [row(2, JPEG, 'image/jpeg')] }).db, mkStorage({ 't/2/file': JPEG }).st, sink().log, opts({ refusals: store })); expect(saved).toEqual({ [U(2)]: 2 });
    // (3) ETag race: other etag, or none, is refused and nothing is reported
    for (const et of ['etagOTHER', null]) {
      const w = mkDb({ pending: [row(3, JPEG, 'image/jpeg')] }); const l = sink();
      const sum = await runOnce(w.db, mkStorage({ 't/3/file': JPEG }, false, { 't/3/file': et }).st, l.log, opts({ apply: true }));
      expect(sum.errors).toBe(1); expect(sum.typeVerified).toBe(0); expect(w.names()).not.toContain('evidence_worker_report_scan');
    }
    // ETag header form: weak marker and quotes are ignored
    expect(normEtag('W/"abc"')).toBe('abc'); expect(normEtag('"abc"')).toBe('abc'); expect(normEtag(null)).toBeNull(); expect(normEtag('')).toBeNull();
    const f = jest.fn().mockResolvedValue({ ok: true, status: 200, headers: new Headers({ etag: '"e1"' }), body: new Response('abc').body });
    const r = await new HttpStorage('https://abcd.supabase.co', 'TOK', f as never).read(EVIDENCE_BUCKET, 'k', AbortSignal.timeout(1000)); expect(r.etag).toBe('e1');
    const g = jest.fn().mockResolvedValue({ ok: false, status: 401, headers: new Headers() });
    await expect(new HttpStorage('https://abcd.supabase.co', 'TOK', g as never).read(EVIDENCE_BUCKET, 'k', AbortSignal.timeout(1000))).rejects.toThrow('storage_token_refused');
    // (5) TLS settings inside the URL are refused (node-pg would let them override the code's ssl option)
    const env = { WORKER_DATABASE_URL: 'postgresql://sentriq_evidence_worker:PW@h/db', WORKER_SUPABASE_URL: 'https://abcd.supabase.co', WORKER_STORAGE_TOKEN: 'T', WORKER_CLAMAV_HOST: 'clamav.internal' };
    expect(() => loadConfig(env)).not.toThrow();
    for (const q of ['sslmode=require', 'sslmode=no-verify', 'ssl=false', 'sslrootcert=x']) expect(() => loadConfig({ ...env, WORKER_DATABASE_URL: `${env.WORKER_DATABASE_URL}?${q}` })).toThrow('config_refused:tls_set_in_url');
  });

  it('a run with no scanner refuses before any RPC and reports nothing: header validation alone can never produce clean', async () => {
    const w = mkDb({ pending: [row(1, JPEG, 'image/jpeg')] }); const s = mkStorage({ 't/1/file': JPEG }); const l = sink();
    await expect(runOnce(w.db, s.st, l.log, { ...opts({ apply: true }), scanner: undefined as unknown as MalwareScanner })).rejects.toThrow('scanner_not_configured');
    expect(w.calls).toEqual([]);
    expect(s.log).toEqual([]);
    expect(l.events).toContainEqual(['refused', { reason: 'scanner_not_configured' }]);
    // a scanner object that is not a scanner (no scan method) is refused the same way
    await expect(runOnce(w.db, s.st, sink().log, { ...opts(), scanner: {} as unknown as MalwareScanner })).rejects.toThrow('scanner_not_configured');
    expect(w.calls).toEqual([]);
  });

  it('a scanner that errors or times out never yields a clean report, in dry-run and in apply', async () => {
    for (const reason of ['scanner_unreachable', 'scanner_timeout', 'scanner_ambiguous_verdict', 'scanner_protocol_error']) {
      for (const apply of [false, true]) {
        const w = mkDb({ pending: [row(1, JPEG, 'image/jpeg')] }); const s = mkStorage({ 't/1/file': JPEG });
        const scanner = { async scan() { return { verdict: 'error' as const, reason }; } };
        const sum = await runOnce(w.db, s.st, sink().log, opts({ apply, scanner }));
        expect(sum).toMatchObject({ typeVerified: 0, scanErrors: 1, errors: 1 });
        expect(sum.alerts).toEqual(expect.arrayContaining(['scanner_failed', 'errors']));
        expect(w.names()).not.toContain('evidence_worker_report_scan');
      }
    }
  });

  it('an infected verdict in apply reports infected (never clean) and the file is not left clean anywhere', async () => {
    const w = mkDb({ pending: [row(1, JPEG, 'image/jpeg')] }); const s = mkStorage({ 't/1/file': JPEG });
    const scanner = { async scan() { return { verdict: 'infected' as const, signature: 'Eicar-Test-Signature' }; } };
    const sum = await runOnce(w.db, s.st, sink().log, opts({ apply: true, scanner }));
    expect(sum).toMatchObject({ typeVerified: 0, infectedDetected: 1, errors: 0 });
    const reports = w.calls.filter((c) => c.text.includes('report_scan'));
    expect(reports).toHaveLength(1);
    expect(reports[0].params[2]).toBe('infected');
  });

  it('the scanner input is the whole object: no bytes is an error, never a 4 KB prefix that could be reported clean', async () => {
    // The guard on its own: it returns the full buffer or throws. It has no fallback to the header prefix.
    expect(fullObjectBytes({ bytes: JPEG })).toBe(JPEG);
    expect(() => fullObjectBytes({})).toThrow('object_bytes_unavailable');
    expect(() => fullObjectBytes({ bytes: undefined })).toThrow('object_bytes_unavailable');
    expect(() => fullObjectBytes({ bytes: new Uint8Array(0) })).toThrow('object_bytes_unavailable');
    // Wiring: runOnce collects the whole object (collectBytes is always true), so the guard is unconditional before the
    // scan and a throw from it lands in the per-file catch as scan_failed. The loop cannot reach a report_scan('clean')
    // without a scan, and the scanner-error test above already proves that a failed scan writes no report at all.
    const w = mkDb({ pending: [row(1, JPEG, 'image/jpeg')] });
    const sum = await runOnce(w.db, mkStorage({ 't/1/file': JPEG }).st, sink().log, opts({ apply: true }));
    expect(sum.typeVerified).toBe(1);
    const reports = w.calls.filter((c) => c.text.includes('report_scan'));
    expect(reports).toHaveLength(1);
    expect(reports[0].params[2]).toBe('clean');
  });

  it('HttpMalwareScanner bounds chunked ReadableStream bodies without Content-Length and cancels reader on overflow (F-BE-06)', async () => {
    let canceled = false;
    let pulled = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new Uint8Array(600).fill(97)); // 2 chunks = 1200 B > 1024 B limit
      },
      cancel() {
        canceled = true;
      },
    });
    const fetchImpl = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers(), // no content-length
      body: stream,
    });
    const res = await new HttpMalwareScanner('https://scanner.internal/scan', 'TOK', fetchImpl as never).scan(
      JPEG,
      AbortSignal.timeout(1000),
    );
    expect(res).toEqual({ verdict: 'error', reason: 'scanner_response_too_large' });
    expect(canceled).toBe(true);
    expect(pulled).toBeLessThanOrEqual(3);
  });
});
