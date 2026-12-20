import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import { classifyDbObjectsByTier, DB_CONTRACT, DbClassification, JOURNEY_PENDING_OBJECTS, pendingDbObjects } from './db-contract';

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? sources(p) : p.endsWith('.ts') && !p.endsWith('.spec.ts') ? [p] : [];
  });
}

describe('DB contract', () => {
  const backendCode = sources(join(__dirname)).map((p) => readFileSync(p, 'utf8')).join('\n');
  const workerCode = sources(join(__dirname, '..', 'worker', 'src')).map((p) => readFileSync(p, 'utf8')).join('\n');

  const backendCalls = new Set<string>();
  for (const m of backendCode.matchAll(/\.(?:rpc|rpcSingle|select)(?:\s*<[^(\n]+>)?\(\s*'([a-z_0-9]+)'/g)) backendCalls.add(m[1]);

  const workerCalls = new Set<string>();
  for (const m of workerCode.matchAll(/callRpc\(\s*db\s*,\s*'([a-z_0-9]+)'/g)) workerCalls.add(m[1]);

  it('every DB object the Backend code calls is listed in the manifest', () => {
    const missing = [...backendCalls].filter((n) => !(n in DB_CONTRACT));
    expect(missing).toEqual([]);
  });

  it('every DB object the Evidence Worker code calls is listed in the manifest with caller=worker', () => {
    expect(workerCalls.size).toBe(6);
    for (const name of workerCalls) {
      expect(DB_CONTRACT).toHaveProperty(name);
      expect(DB_CONTRACT[name].caller).toBe('worker');
    }
  });

  it('every callable DB_CONTRACT entry is called in src/ or worker/src/ (no stale entries)', () => {
    for (const [name, entry] of Object.entries(DB_CONTRACT)) {
      expect(entry.requiredGrant).not.toBe('none_called');
      if (entry.caller === 'backend') {
        expect(backendCalls.has(name)).toBe(true);
      } else {
        expect(workerCalls.has(name)).toBe(true);
      }
    }
  });

  it('review decide depends on migration 062 (p_flagged_question_ids), and every PR #45 RPC is applied on TEST (sentriq main run 48673566957)', () => {
    expect(DB_CONTRACT['inspection_review_decide']).toMatchObject({ migration: '062 (M04)', status: 'on_test' });
    expect(backendCode).toContain('p_flagged_question_ids');
    // PR #45's six functions are applied on TEST. The new journey objects are the ONLY pending ones, and they are
    // pending because the database PR written from SCHEMA.md has not landed yet: the list is exact, not a wildcard.
    const pendingNames = Object.entries(DB_CONTRACT).filter(([, entry]) => entry.status === 'pending').map(([name]) => name).sort();
    expect(pendingNames).toEqual([...JOURNEY_PENDING_OBJECTS].sort());
    expect(pendingDbObjects()).toHaveLength(JOURNEY_PENDING_OBJECTS.length);
    for (const name of ['action_create', 'action_update', 'action_comment', 'dashboard_summary', 'report_findings', 'report_actions']) {
      expect(DB_CONTRACT[name]).toMatchObject({ status: 'on_test' });
      expect(DB_CONTRACT[name].classifications).toContain('present_on_test');
    }
  });

  it('scripts/check-db-contract.sql covers every callable view and RPC in DB_CONTRACT with matching kind, caller, args, and grant', () => {
    const sql = readFileSync(join(__dirname, '..', 'scripts', 'check-db-contract.sql'), 'utf8');
    const sqlEntries = new Map<string, { kind: string; caller: string; args: string | null; grant: string; security: string }>();
    const rowRe = /\(\s*'(view|rpc)'\s*,\s*'(backend|worker)'\s*,\s*'([a-z0-9_]+)'\s*,\s*(null|'[^']*')\s*,\s*'([a-z0-9_]+)'\s*,\s*'([a-z_]+)'/g;
    for (const m of sql.matchAll(rowRe)) {
      sqlEntries.set(m[3], {
        kind: m[1],
        caller: m[2],
        args: m[4] === 'null' ? null : m[4].slice(1, -1),
        grant: m[5],
        security: m[6],
      });
    }
    const callableNames = Object.keys(DB_CONTRACT).sort();
    expect([...sqlEntries.keys()].sort()).toEqual(callableNames);
    for (const name of callableNames) {
      const entry = DB_CONTRACT[name];
      const sqlRow = sqlEntries.get(name);
      expect(sqlRow).toBeDefined();
      expect(sqlRow?.kind).toBe(entry.kind);
      expect(sqlRow?.caller).toBe(entry.caller);
      expect(sqlRow?.grant).toBe(entry.requiredGrant);
      expect(sqlRow?.security).toBe(entry.securityModel);
      if (entry.kind === 'rpc') {
        expect(sqlRow?.args).toBe((entry.args ?? []).join(','));
      } else {
        expect(sqlRow?.args).toBeNull();
      }
    }
  });

  it('every DB_CONTRACT entry carries valid 7-tier classifications', () => {
    const validTiers = new Set<DbClassification>([
      'present_in_migration_source',
      'present_on_test',
      'signature_verified',
      'grant_verified',
      'real_route_verified',
      'mock_tested_only',
      'not_proven',
    ]);
    for (const [, entry] of Object.entries(DB_CONTRACT)) {
      expect(entry.classifications.length).toBeGreaterThan(0);
      for (const c of entry.classifications) {
        expect(validTiers.has(c)).toBe(true);
      }
    }
    expect(classifyDbObjectsByTier('real_route_verified').length).toBe(15);
    expect(classifyDbObjectsByTier('not_proven').length).toBeGreaterThan(0);
  });
});
