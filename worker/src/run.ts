import { createHash } from 'node:crypto';
import { detectKind, PREFIX_BYTES } from '../../src/evidence/content-signature';
import { callRpc, DbClient, RpcError } from './rpc';
import { Logger } from './log';
import { MalwareScanner, ScanResult } from './scanner';
import { EVIDENCE_BUCKET, normEtag, QUARANTINE_BUCKET, StorageClient, validKey } from './storage';

/**
 * One run:
 *  1. Two-layer validation of pending files:
 *     - Layer 1: Magic Bytes & declared MIME format validation (`detectKind`). Mismatches report `type_rejected`.
 *     - Layer 2: Malware scanning (`MalwareScanner`, ClamAV INSTREAM or an external scanner service). Mandatory: a run with no
 *       scanner is refused before any RPC, and a scan that does not return a positive verdict is never reported as clean.
 *       - `clean` -> reports `clean` with SHA-256, size, detected MIME, objectId, and ETag.
 *       - `infected` -> reports `infected` so the file is moved to `sentriq-hse-quarantine`.
 *       - `error` -> fails closed (never reports `clean`, increments `errors` and `scanErrors`, raises alert).
 *  2. Move of `infected` files into `sentriq-hse-quarantine` (`evidence_worker_quarantine` -> `POST /storage/v1/object/move` -> `evidence_worker_quarantine_done`).
 *  3. Cleanup of expired/rejected objects (`evidence_worker_cleanup` -> `DELETE /storage/v1/object/...` -> `evidence_worker_cleanup_done`).
 */
export const MAX_OBJECT_BYTES = 25 * 1024 * 1024;
export const ALERT_PENDING_MINUTES = 60;
export const ALERT_QUARANTINE_MINUTES = 15;
const KIND_MIME = { jpeg: 'image/jpeg', png: 'image/png', pdf: 'application/pdf' } as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface RunOptions {
  apply: boolean;
  limit: number;
  objectTimeoutMs: number;
  deadlineMs: number;
  now?: () => number;
  refusals?: RefusalStore;
  /** Layer 2. Required: a run without a scanner could only report a 'clean' nothing verified, so it is refused. */
  scanner: MalwareScanner;
}
/** Counts, per evidence id, in how many runs in a row the database refused the report. Ids only. Same host only. */
export interface RefusalStore { load(): Record<string, number>; save(r: Record<string, number>): void }
/** Refusals that happen in normal races (the row changed while the Worker read it). Every other refusal name raises an alert. */
export const BENIGN_REFUSALS = new Set(['evidence_not_pending', 'evidence_object_changed']);
export const REPEAT_REFUSAL_RUNS = 3;
export interface Summary {
  mode: 'dry-run' | 'apply';
  pendingSeen: number;
  typeVerified: number;
  typeRejected: number;
  infectedDetected: number;
  scanErrors: number;
  reportRefused: number;
  errors: number;
  quarantineSeen: number;
  quarantined: number;
  cleanupExpired: number;
  deletable: number;
  deleted: number;
  deadlineHit: boolean;
  backlogMayRemain: boolean;
  backlogAgeUnknown: boolean;
  alerts: string[];
}
const ageMinutes = (iso: unknown, now: number): number | null => { if (typeof iso !== 'string') return null; const t = Date.parse(iso); return Number.isFinite(t) ? Math.max(0, (now - t) / 60000) : null; };

/**
 * The scanner must see the whole object. Handing it the 4 KB header prefix would let everything after the header through
 * while the worker still reported `clean` for the whole file, so a missing buffer is a failure, never a fallback.
 */
export function fullObjectBytes(got: { bytes?: Uint8Array }): Uint8Array {
  if (!got.bytes || got.bytes.length === 0) throw new Error('object_bytes_unavailable');
  return got.bytes;
}

async function inspect(
  storage: StorageClient,
  key: string,
  wantAll: boolean,
  collectBytes: boolean,
  expectedSize: number,
  timeoutMs: number,
  listedEtag: string,
): Promise<{ prefix: Uint8Array; bytes?: Uint8Array; sha256?: string; size: number }> {
  const signal = AbortSignal.timeout(timeoutMs);
  const { etag, chunks } = await storage.read(EVIDENCE_BUCKET, key, signal);
  // The object may have been replaced between the list and the read. The read response must carry the same ETag as the listed one (refuse on mismatch or when missing).
  if (etag === null || etag !== normEtag(listedEtag)) throw new Error('object_etag_differs');
  const prefix = new Uint8Array(PREFIX_BYTES);
  let have = 0, size = 0;
  const h = wantAll ? createHash('sha256') : null;
  const allChunks: Uint8Array[] = [];
  for await (const c of chunks) {
    size += c.length;
    if (size > MAX_OBJECT_BYTES || (wantAll && size > expectedSize)) throw new Error('object_larger_than_declared');
    if (have < PREFIX_BYTES) { const t = Math.min(c.length, PREFIX_BYTES - have); prefix.set(c.subarray(0, t), have); have += t; }
    h?.update(c);
    if (collectBytes) allChunks.push(c);
    if (!wantAll && !collectBytes && have >= PREFIX_BYTES) break;
  }
  if (wantAll && size !== expectedSize) throw new Error('size_differs_from_row');
  let bytes: Uint8Array | undefined;
  if (collectBytes) {
    bytes = new Uint8Array(size);
    let offset = 0;
    for (const c of allChunks) {
      bytes.set(c, offset);
      offset += c.length;
    }
  }
  return { prefix: prefix.slice(0, have), bytes, sha256: h?.digest('hex'), size };
}

export async function runOnce(db: DbClient, storage: StorageClient, log: Logger, o: RunOptions): Promise<Summary> {
  // Fail closed before any RPC or Storage read: without a usable scanner there is no Layer 2, and Layer 1 (header check) is not malware scanning.
  if (!o.scanner || typeof o.scanner.scan !== 'function') {
    log('refused', { reason: 'scanner_not_configured' });
    throw new Error('scanner_not_configured');
  }
  const now = o.now ?? Date.now; const start = now();
  const s: Summary = {
    mode: o.apply ? 'apply' : 'dry-run',
    pendingSeen: 0,
    typeVerified: 0,
    typeRejected: 0,
    infectedDetected: 0,
    scanErrors: 0,
    reportRefused: 0,
    errors: 0,
    quarantineSeen: 0,
    quarantined: 0,
    cleanupExpired: 0,
    deletable: 0,
    deleted: 0,
    deadlineHit: false,
    backlogMayRemain: false,
    backlogAgeUnknown: false,
    alerts: [],
  };
  const expired = () => { if (now() - start > o.deadlineMs) { s.deadlineHit = true; return true; } return false; };
  const fail = (event: string, e: unknown, extra: Record<string, string> = {}) => { s.errors++; log(event, { ...extra, reason: e instanceof RpcError ? e.name2 : 'failure' }); };
  log('run_start', { mode: s.mode, limit: o.limit });

  // 1. Layer 1 (Magic Bytes) + Layer 2 (Malware Scanner) check of pending files
  let pending: unknown[] = [];
  try { const r = await callRpc(db, 'evidence_worker_pending_scans', [o.limit]); pending = Array.isArray(r) ? r : []; if (!Array.isArray(r)) fail('pending_bad_shape', new Error('shape')); } catch (e) { fail('pending_failed', e); }
  s.pendingSeen = pending.length; s.backlogMayRemain = pending.length >= o.limit;
  let oldestPending: number | null = null; const refusedNow: Record<string, number> = {}; const prevRefusals = o.refusals?.load() ?? {};
  for (const raw of pending) {
    if (expired()) break;
    const r = raw as Record<string, unknown>;
    const id = String(r?.evidenceId ?? '');
    const a = ageMinutes(r?.createdAt, now()); if (a === null) s.backlogAgeUnknown = true; else oldestPending = Math.max(oldestPending ?? 0, a);
    if (!UUID.test(id) || !UUID.test(String(r.tenantId)) || !validKey(r.storageKey) || typeof r.mimeType !== 'string' || typeof r.fileName !== 'string' || !Number.isSafeInteger(r.sizeBytes) || (r.sizeBytes as number) <= 0 || (r.sizeBytes as number) > MAX_OBJECT_BYTES || !UUID.test(String(r.objectId)) || typeof r.objectEtag !== 'string') { fail('pending_row_refused', new Error('row'), { evidenceId: UUID.test(id) ? id : 'unknown' }); continue; }
    try {
      // The whole object is read in every mode because Layer 2 scans all of it; the SHA-256 is only needed for a report.
      const got = await inspect(storage, r.storageKey as string, o.apply, true, r.sizeBytes as number, o.objectTimeoutMs, r.objectEtag as string);
      const kind = detectKind(got.prefix);
      const typeOk = kind !== null && KIND_MIME[kind] === (r.mimeType as string).toLowerCase();

      if (!typeOk) {
        if (!o.apply) {
          s.typeRejected++;
          log('would_report', { evidenceId: id, typeVerified: false });
          continue;
        }
        await callRpc(db, 'evidence_worker_report_scan', [r.tenantId, id, 'type_rejected', null, null, null, null, null]);
        s.typeRejected++;
        log('reported', { evidenceId: id, typeVerified: false });
        continue;
      }

      // Layer 2: malware scan, mandatory. Every outcome other than a positive verdict fails closed.
      // The scan input is the whole object: if the bytes were not collected this throws and the file is counted as an
      // error, so the run never scans a prefix and reports clean for the rest.
      const scanInput = fullObjectBytes(got);
      let scanRes: ScanResult;
      try {
        scanRes = await o.scanner.scan(scanInput, AbortSignal.timeout(o.objectTimeoutMs));
      } catch {
        scanRes = { verdict: 'error', reason: 'scanner_exception' };
      }
      if (scanRes.verdict === 'error') {
        // Fail closed: NEVER report 'clean' when malware scanning cannot be completed.
        s.scanErrors++;
        fail('scanner_failed', new Error(scanRes.reason), { evidenceId: id });
        continue;
      }
      if (scanRes.verdict === 'infected') {
        if (!o.apply) {
          s.infectedDetected++;
          log('would_report_infected', { evidenceId: id });
          continue;
        }
        await callRpc(db, 'evidence_worker_report_scan', [
          r.tenantId,
          id,
          'infected',
          got.sha256,
          got.size,
          KIND_MIME[kind as keyof typeof KIND_MIME],
          r.objectId,
          r.objectEtag,
        ]);
        s.infectedDetected++;
        log('reported_infected', { evidenceId: id });
        continue;
      }

      if (!o.apply) {
        s.typeVerified++;
        log('would_report', { evidenceId: id, typeVerified: true });
        continue;
      }
      await callRpc(db, 'evidence_worker_report_scan', [
        r.tenantId,
        id,
        'clean',
        got.sha256,
        got.size,
        KIND_MIME[kind as keyof typeof KIND_MIME],
        r.objectId,
        r.objectEtag,
      ]);
      s.typeVerified++;
      log('reported', { evidenceId: id, typeVerified: true });
    } catch (e) {
      if (e instanceof RpcError) { s.reportRefused++; refusedNow[id] = (prevRefusals[id] ?? 0) + 1; if (BENIGN_REFUSALS.has(e.name2)) log('report_refused', { evidenceId: id, reason: e.name2 }); else fail('report_refused_unexpected', e, { evidenceId: id }); } else fail('scan_failed', e, { evidenceId: id });
    }
  }

  // 2. infected files: move to quarantine
  let quarantine: unknown[] = [];
  try { const r = await callRpc(db, 'evidence_worker_quarantine', [o.limit]); quarantine = Array.isArray(r) ? r : []; } catch (e) { fail('quarantine_list_failed', e); }
  s.quarantineSeen = quarantine.length; let oldestQ: number | null = null; let quarantineStuck = 0;
  for (const raw of quarantine) {
    if (expired()) break;
    const r = raw as Record<string, unknown>; const id = String(r?.evidenceId ?? '');
    const a = ageMinutes(r?.createdAt, now()); if (a !== null) oldestQ = Math.max(oldestQ ?? 0, a);
    if (!UUID.test(id) || !validKey(r.storageKey) || r.fromBucket !== EVIDENCE_BUCKET || r.toBucket !== QUARANTINE_BUCKET) { fail('quarantine_row_refused', new Error('row'), { evidenceId: UUID.test(id) ? id : 'unknown' }); quarantineStuck++; continue; }
    if (!o.apply) continue;
    try {
      await storage.move(EVIDENCE_BUCKET, QUARANTINE_BUCKET, r.storageKey as string, AbortSignal.timeout(o.objectTimeoutMs));
      await callRpc(db, 'evidence_worker_quarantine_done', [[id]]); s.quarantined++; log('quarantined', { evidenceId: id });
    } catch (e) { quarantineStuck++; fail('quarantine_failed', e, { evidenceId: id }); }
  }

  // 3. cleanup (expired pending rows are rejected by the DB call itself when not dry; deletable objects are removed here)
  try {
    const r = (await callRpc(db, 'evidence_worker_cleanup', [!o.apply, o.limit])) as Record<string, unknown> | null;
    const keys = Array.isArray(r?.storageKeys) ? (r?.storageKeys as unknown[]) : []; const ids = Array.isArray(r?.evidenceIds) ? (r?.evidenceIds as unknown[]) : [];
    const qkeys = Array.isArray(r?.quarantineKeys) ? (r?.quarantineKeys as unknown[]) : []; const qids = Array.isArray(r?.quarantineEvidenceIds) ? (r?.quarantineEvidenceIds as unknown[]) : [];
    s.cleanupExpired = Number.isSafeInteger(r?.expiredRejected) ? (r?.expiredRejected as number) : 0; s.deletable = ids.length + qids.length;
    if (keys.length !== ids.length || qkeys.length !== qids.length) fail('cleanup_bad_shape', new Error('shape'));
    else if (o.apply) {
      for (const [bucket, ks, is] of [[EVIDENCE_BUCKET, keys, ids], [QUARANTINE_BUCKET, qkeys, qids]] as const) {
        for (let i = 0; i < ks.length; i++) {
          if (expired()) break;
          const id = String(is[i]); if (!UUID.test(id) || !validKey(ks[i])) { fail('cleanup_row_refused', new Error('row')); continue; }
          try { await storage.remove(bucket, ks[i] as string, AbortSignal.timeout(o.objectTimeoutMs)); await callRpc(db, 'evidence_worker_cleanup_done', [[id]]); s.deleted++; log('deleted', { evidenceId: id }); }
          catch (e) { fail('delete_failed', e, { evidenceId: id }); }
        }
      }
    }
  } catch (e) { fail('cleanup_failed', e); }

  if (o.apply && o.refusals) { try { o.refusals.save(refusedNow); } catch { fail('refusal_store_failed', new Error('store')); } }
  if (Object.values(refusedNow).some((n) => n >= REPEAT_REFUSAL_RUNS)) s.alerts.push('same_file_refused_3_runs');
  // alerts (the Worker only raises them in its log and exit code; who receives them is the runner's job)
  if (s.scanErrors > 0) s.alerts.push('scanner_failed');
  if (s.errors > 0) s.alerts.push('errors');
  if (s.deadlineHit) s.alerts.push('deadline_hit');
  if (oldestPending !== null && oldestPending > ALERT_PENDING_MINUTES) s.alerts.push('pending_older_than_60_min');
  if (oldestQ !== null && oldestQ > ALERT_QUARANTINE_MINUTES) s.alerts.push('infected_not_quarantined_over_15_min');
  if (quarantineStuck > 0) s.alerts.push('quarantine_stuck');
  if (o.apply && s.backlogMayRemain) s.alerts.push('backlog_may_remain');
  log('run_end', { ...s, alerts: s.alerts });
  return s;
}
