/** Reads ONLY the worker configuration variables below from the environment, ignores every other variable, and never puts a value into an error message. */
export interface WorkerConfig {
  databaseUrl: string;
  supabaseUrl: string;
  storageToken: string;
  /** Layer 2 is mandatory: exactly one of clamavHost / scannerUrl is always set by loadConfig. */
  clamavHost?: string;
  clamavPort?: number;
  scannerUrl?: string;
  scannerToken?: string;
}
const SUPABASE_HOST = /^https:\/\/[a-z0-9][a-z0-9-]*\.supabase\.co$/;
const SAFE_HOST = /^[a-z0-9.-]+$/i;
const SCANNER_URL = /^(https:\/\/[a-z0-9][a-z0-9.-]*|http:\/\/(localhost|127\.0\.0\.1))(:\d+)?(\/.*)?$/i;
export const WORKER_ROLE = 'sentriq_evidence_worker';
/** The only identity that may open the connection: a login role that holds nothing itself and is granted WORKER_ROLE. The privilege role itself stays NOLOGIN. */
export const WORKER_LOGIN_ROLE = 'sentriq_evidence_worker_login';
const ACCEPTED_LOGINS = [WORKER_LOGIN_ROLE, WORKER_ROLE];
const DEFAULT_CLAMAV_PORT = 3310;
export function loadConfig(env: NodeJS.ProcessEnv): WorkerConfig {
  const databaseUrl = (env.WORKER_DATABASE_URL ?? '').trim();
  const supabaseUrl = (env.WORKER_SUPABASE_URL ?? '').trim().replace(/\/+$/, '');
  const storageToken = (env.WORKER_STORAGE_TOKEN ?? '').trim();
  if (!databaseUrl) throw new Error('config_missing:WORKER_DATABASE_URL');
  if (!storageToken) throw new Error('config_missing:WORKER_STORAGE_TOKEN');
  if (!SUPABASE_HOST.test(supabaseUrl)) throw new Error('config_invalid:WORKER_SUPABASE_URL');
  let u: URL; try { u = new URL(databaseUrl); } catch { throw new Error('config_invalid:WORKER_DATABASE_URL'); }
  if (u.protocol !== 'postgresql:' && u.protocol !== 'postgres:') throw new Error('config_invalid:WORKER_DATABASE_URL');
  // The login must be the worker identity (the pooler form is "<role>.<project-ref>"). Any other login (postgres, service_role, an owner) is refused before connecting.
  const user = decodeURIComponent(u.username);
  const loginRole = user.includes('.') ? user.slice(0, user.indexOf('.')) : user;
  if (!ACCEPTED_LOGINS.includes(loginRole)) throw new Error('config_refused:database_login_is_not_the_worker_role');
  // node-pg lets a sslmode parameter in the URL override the ssl option set in code. Refuse any such parameter; the code sets TLS with certificate checks itself.
  for (const k of ['sslmode', 'ssl', 'sslcert', 'sslkey', 'sslrootcert']) if (u.searchParams.has(k)) throw new Error('config_refused:tls_set_in_url');

  const cfg: WorkerConfig = { databaseUrl, supabaseUrl, storageToken };

  // Layer 2 (malware scanning) is mandatory and there is no implicit default endpoint: a run without a configured scanner
  // could only ever produce a 'clean' result that nothing verified, so a configuration without one is refused here,
  // before any database or Storage connection is opened. Exactly one of the two scanners may be configured.
  const clamavHost = (env.WORKER_CLAMAV_HOST ?? '').trim();
  const clamavPortRaw = (env.WORKER_CLAMAV_PORT ?? '').trim();
  const scannerUrl = (env.WORKER_SCANNER_URL ?? '').trim();
  const scannerToken = (env.WORKER_SCANNER_TOKEN ?? '').trim();
  if (!clamavHost && !scannerUrl) throw new Error('config_missing:WORKER_SCANNER');
  if (clamavHost && scannerUrl) throw new Error('config_conflict:two_scanners_configured');
  if (!clamavHost && clamavPortRaw) throw new Error('config_invalid:WORKER_CLAMAV_PORT_without_WORKER_CLAMAV_HOST');
  if (!scannerUrl && scannerToken) throw new Error('config_invalid:WORKER_SCANNER_TOKEN_without_WORKER_SCANNER_URL');

  if (clamavHost) {
    if (!SAFE_HOST.test(clamavHost)) throw new Error('config_invalid:WORKER_CLAMAV_HOST');
    cfg.clamavHost = clamavHost;
    if (clamavPortRaw) {
      const port = Number(clamavPortRaw);
      if (!/^\d+$/.test(clamavPortRaw) || !Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error('config_invalid:WORKER_CLAMAV_PORT');
      }
      cfg.clamavPort = port;
    } else {
      cfg.clamavPort = DEFAULT_CLAMAV_PORT;
    }
  }

  if (scannerUrl) {
    if (!SCANNER_URL.test(scannerUrl)) throw new Error('config_invalid:WORKER_SCANNER_URL');
    // An unauthenticated scan endpoint accepts uploads from anyone who can reach it, so a URL without a token is refused.
    if (!scannerToken) throw new Error('config_missing:WORKER_SCANNER_TOKEN');
    cfg.scannerUrl = scannerUrl;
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
