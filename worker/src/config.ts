/** Reads ONLY the worker configuration variables below from the environment, ignores every other variable, and never puts a value into an error message. */
export interface WorkerConfig {
  databaseUrl: string;
  supabaseUrl: string;
  storageToken: string;
  clamavHost?: string;
  clamavPort?: number;
  scannerUrl?: string;
  scannerToken?: string;
}
const SUPABASE_HOST = /^https:\/\/[a-z0-9][a-z0-9-]*\.supabase\.co$/;
const SAFE_HOST = /^[a-z0-9.-]+$/i;
const SCANNER_URL = /^(https:\/\/[a-z0-9][a-z0-9.-]*|http:\/\/(localhost|127\.0\.0\.1))(:\d+)?(\/.*)?$/i;
export const WORKER_ROLE = 'sentriq_evidence_worker';
export function loadConfig(env: NodeJS.ProcessEnv): WorkerConfig {
  const databaseUrl = (env.WORKER_DATABASE_URL ?? '').trim();
  const supabaseUrl = (env.WORKER_SUPABASE_URL ?? '').trim().replace(/\/+$/, '');
  const storageToken = (env.WORKER_STORAGE_TOKEN ?? '').trim();
  if (!databaseUrl) throw new Error('config_missing:WORKER_DATABASE_URL');
  if (!storageToken) throw new Error('config_missing:WORKER_STORAGE_TOKEN');
  if (!SUPABASE_HOST.test(supabaseUrl)) throw new Error('config_invalid:WORKER_SUPABASE_URL');
  let u: URL; try { u = new URL(databaseUrl); } catch { throw new Error('config_invalid:WORKER_DATABASE_URL'); }
  if (u.protocol !== 'postgresql:' && u.protocol !== 'postgres:') throw new Error('config_invalid:WORKER_DATABASE_URL');
  // The login must be the limited role (the pooler form is "<role>.<project-ref>"). Any other login (postgres, service_role, an owner) is refused before connecting.
  const user = decodeURIComponent(u.username);
  if (user !== WORKER_ROLE && !user.startsWith(`${WORKER_ROLE}.`)) throw new Error('config_refused:database_login_is_not_the_worker_role');
  // node-pg lets a sslmode parameter in the URL override the ssl option set in code. Refuse any such parameter; the code sets TLS with certificate checks itself.
  for (const k of ['sslmode', 'ssl', 'sslcert', 'sslkey', 'sslrootcert']) if (u.searchParams.has(k)) throw new Error('config_refused:tls_set_in_url');

  const cfg: WorkerConfig = { databaseUrl, supabaseUrl, storageToken };
  const clamavHost = (env.WORKER_CLAMAV_HOST ?? '').trim();
  if (clamavHost) {
    if (!SAFE_HOST.test(clamavHost)) throw new Error('config_invalid:WORKER_CLAMAV_HOST');
    cfg.clamavHost = clamavHost;
  }
  const clamavPortRaw = (env.WORKER_CLAMAV_PORT ?? '').trim();
  if (clamavPortRaw) {
    const port = Number(clamavPortRaw);
    if (!/^\d+$/.test(clamavPortRaw) || !Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error('config_invalid:WORKER_CLAMAV_PORT');
    }
    cfg.clamavPort = port;
  }
  const scannerUrl = (env.WORKER_SCANNER_URL ?? '').trim();
  if (scannerUrl) {
    if (!SCANNER_URL.test(scannerUrl)) throw new Error('config_invalid:WORKER_SCANNER_URL');
    cfg.scannerUrl = scannerUrl;
  }
  const scannerToken = (env.WORKER_SCANNER_TOKEN ?? '').trim();
  if (scannerToken) {
    cfg.scannerToken = scannerToken;
  }
  return cfg;
}

/** Dry-run is the default. Real changes need the flag --apply AND WORKER_APPLY=yes. Any other argument is refused (no secret can arrive through argv). */
export function decideMode(args: string[], env: NodeJS.ProcessEnv): { refused: boolean; apply: boolean; downgraded: boolean } {
  if (args.some((a) => a !== '--apply')) return { refused: true, apply: false, downgraded: false };
  const flag = args.includes('--apply'); const apply = flag && env.WORKER_APPLY === 'yes';
  return { refused: false, apply, downgraded: flag && !apply };
}
