import { fileRefusalStore } from './refusals';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decideMode, loadConfig } from './config';
import { stdoutLogger } from './log';
import { acquireLock } from './lock';
import { runOnce } from './run';
import { DbClient } from './rpc';
import { createScanner, MalwareScanner } from './scanner';
import { HttpStorage } from './storage';

/**
 * node worker/main.js [--apply]      (no secret ever goes on the command line)
 * Dry-run is the default. Real changes need BOTH the flag --apply AND the environment variable WORKER_APPLY=yes.
 * Exit codes: 0 ok, 1 failure (config, lock, database, scanner failure, any error), 2 alert raised (backlog or stuck items, deadline), 3 another run holds the lock.
 * The runner (not this file) must provide the environment from Vault.
 */
async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const mode = decideMode(args, process.env);
  if (mode.refused) { stdoutLogger('refused', { reason: 'unknown_argument' }); return 1; }
  const apply = mode.apply;
  if (mode.downgraded) stdoutLogger('apply_downgraded_to_dry_run', { reason: 'WORKER_APPLY_not_yes' });
  let cfg; try { cfg = loadConfig(process.env); } catch (e) { stdoutLogger('config_error', { reason: String((e as Error).message).replace(/[^a-z0-9_:]/gi, '').slice(0, 64) }); return 1; }
  // Layer 2 is mandatory: a scanner that cannot be built stops the run here, before the lock, the database or any Storage call.
  let scanner: MalwareScanner;
  try { scanner = createScanner(cfg); } catch (e) { stdoutLogger('config_error', { reason: String((e as Error).message).replace(/[^a-z0-9_:]/gi, '').slice(0, 64) }); return 1; }
  const release = acquireLock(process.env.WORKER_LOCK_PATH || join(tmpdir(), 'sentriq-evidence-worker.lock'));
  if (!release) { stdoutLogger('lock_held', {}); return 3; }
  let db: DbClient | undefined;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { Client } = require('pg') as { Client: new (c: { connectionString: string; ssl: boolean | { rejectUnauthorized: boolean }; connectionTimeoutMillis: number }) => DbClient & { connect(): Promise<void> } };
    const c = new Client({ connectionString: cfg.databaseUrl, ssl: { rejectUnauthorized: true }, connectionTimeoutMillis: 10000 });
    await c.connect(); db = c;
    const s = await runOnce(db, new HttpStorage(cfg.supabaseUrl, cfg.storageToken), stdoutLogger, {
      apply,
      scanner,
      refusals: fileRefusalStore(process.env.WORKER_STATE_PATH || join(tmpdir(), 'sentriq-evidence-worker-refusals.json')),
      limit: 20,
      objectTimeoutMs: 60000,
      deadlineMs: 5 * 60 * 1000,
    });
    return s.errors > 0 ? 1 : s.alerts.length > 0 ? 2 : 0;
  } catch { stdoutLogger('run_failed', { reason: 'connect_or_run_failure' }); return 1; }
  finally { await db?.end().catch(() => undefined); release(); }
}
main().then((code) => { process.exitCode = code; });
