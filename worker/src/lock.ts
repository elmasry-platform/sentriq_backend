import { closeSync, openSync, statSync, unlinkSync, writeSync } from 'node:fs';
/** Run lock on this host: two runs started on the same machine do not overlap. It does NOT stop runs on different machines; the DB functions are idempotent and take row locks, and the runner must run one schedule only. */
export function acquireLock(path: string, staleMs = 15 * 60 * 1000, now = Date.now): (() => void) | null {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(path, 'wx', 0o600); writeSync(fd, String(process.pid)); closeSync(fd);
      return () => { try { unlinkSync(path); } catch { /* already gone */ } };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      try { if (now() - statSync(path).mtimeMs > staleMs) unlinkSync(path); else return null; } catch { return null; }
    }
  }
  return null;
}
