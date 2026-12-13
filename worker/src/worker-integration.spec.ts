import { createHash } from 'node:crypto';
import * as http from 'node:http';
import * as net from 'node:net';
import { AddressInfo } from 'node:net';
import { loadConfig } from './config';
import { scrub } from './log';
import { DbClient } from './rpc';
import { runOnce } from './run';
import { ClamAvScanner, createScanner, HttpMalwareScanner, parseClamAvResponse } from './scanner';
import { EVIDENCE_BUCKET, HttpStorage, QUARANTINE_BUCKET } from './storage';

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const EICAR = Buffer.from('X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*', 'ascii');
const CLEAN_JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);
const INFECTED_JPEG = Uint8Array.from([...CLEAN_JPEG, ...EICAR]);
const CLEAN_PDF = Uint8Array.from(Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n', 'ascii'));
const SPOOFED_EXE_AS_JPG = Uint8Array.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]);

interface StoredObject {
  bytes: Uint8Array;
  etag: string;
  objectId: string;
}

interface EvidenceRecord {
  evidenceId: string;
  tenantId: string;
  storageKey: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  objectId: string;
  objectEtag: string;
  status: 'confirmed' | 'rejected';
  scanState: 'not_scanned' | 'clean' | 'infected' | 'type_rejected';
  quarantined: boolean;
  deleted: boolean;
  sha256: string | null;
  detectedMime: string | null;
  expired?: boolean;
}

/**
 * In-process HTTP server implementing the exact Supabase Storage endpoints used by HttpStorage:
 *  - GET    /storage/v1/object/authenticated/:bucket/:key
 *  - POST   /storage/v1/object/move
 *  - DELETE /storage/v1/object/:bucket/:key
 */
async function startSupabaseStorageServer(validToken = 'WORKER_STORAGE_JWT') {
  const buckets = new Map<string, Map<string, StoredObject>>([
    [EVIDENCE_BUCKET, new Map()],
    [QUARANTINE_BUCKET, new Map()],
  ]);
  const requests: Array<{ method: string; url: string; body?: unknown }> = [];
  let failNextMove = false;
  let failNextDelete = false;

  const server = http.createServer((req, res) => {
    const auth = req.headers['authorization'];
    if (auth !== `Bearer ${validToken}`) {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }

    const url = req.url ?? '/';
    const method = req.method ?? 'GET';

    if (method === 'GET' && url.startsWith('/storage/v1/object/authenticated/')) {
      const rest = url.slice('/storage/v1/object/authenticated/'.length);
      const slash = rest.indexOf('/');
      const bucket = decodeURIComponent(rest.slice(0, slash));
      const key = rest.slice(slash + 1).split('/').map(decodeURIComponent).join('/');
      requests.push({ method, url });
      const b = buckets.get(bucket);
      const obj = b?.get(key);
      if (!obj) {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'Not found' }));
        return;
      }
      res.writeHead(200, {
        'content-type': 'application/octet-stream',
        etag: `"${obj.etag}"`,
      });
      res.end(Buffer.from(obj.bytes));
      return;
    }

    if (method === 'POST' && url === '/storage/v1/object/move') {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          bucketId: string;
          sourceKey: string;
          destinationBucket: string;
          destinationKey: string;
        };
        requests.push({ method, url, body });
        if (failNextMove) {
          failNextMove = false;
          res.writeHead(500, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'Simulated storage move failure' }));
          return;
        }
        const srcBucket = buckets.get(body.bucketId);
        const dstBucket = buckets.get(body.destinationBucket);
        const obj = srcBucket?.get(body.sourceKey);
        if (!srcBucket || !dstBucket || !obj) {
          res.writeHead(404, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'Object not found' }));
          return;
        }
        srcBucket.delete(body.sourceKey);
        dstBucket.set(body.destinationKey, obj);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ message: 'Successfully moved' }));
      });
      return;
    }

    if (method === 'DELETE' && url.startsWith('/storage/v1/object/')) {
      const rest = url.slice('/storage/v1/object/'.length);
      const slash = rest.indexOf('/');
      const bucket = decodeURIComponent(rest.slice(0, slash));
      const key = rest.slice(slash + 1).split('/').map(decodeURIComponent).join('/');
      requests.push({ method, url });
      if (failNextDelete) {
        failNextDelete = false;
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'Simulated delete error' }));
        return;
      }
      const b = buckets.get(bucket);
      if (!b || !b.has(key)) {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'Not found' }));
        return;
      }
      b.delete(key);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ message: 'Successfully deleted' }));
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    buckets,
    requests,
    setFailNextMove: (v: boolean) => { failNextMove = v; },
    setFailNextDelete: (v: boolean) => { failNextDelete = v; },
    putObject: (bucket: string, key: string, bytes: Uint8Array, etag: string, objectId: string) => {
      buckets.get(bucket)?.set(key, { bytes, etag, objectId });
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/**
 * In-process TCP server speaking ClamAV's `zINSTREAM\0` protocol:
 *  - Reads `zINSTREAM\0`, then length-prefixed chunks until a 0-length terminator.
 *  - Replies `stream: Eicar-Test-Signature FOUND\0` if the payload contains the EICAR test string.
 *  - Replies `stream: OK\0` for clean payloads, or `stream: Scanner internal error ERROR\0` when failMode is active.
 */
async function startClamAvTcpServer() {
  let mode: 'normal' | 'error' | 'drop' = 'normal';

  const server = net.createServer((socket) => {
    let buf = Buffer.alloc(0);
    let headerChecked = false;
    const payloadChunks: Buffer[] = [];

    socket.on('data', (chunk: Buffer) => {
      if (mode === 'drop') {
        socket.destroy();
        return;
      }
      buf = Buffer.concat([buf, chunk]);
      if (!headerChecked) {
        if (buf.length < 10) return;
        const cmd = buf.subarray(0, 10).toString('ascii');
        if (cmd !== 'zINSTREAM\0') {
          socket.end('stream: UNKNOWN COMMAND ERROR\0');
          return;
        }
        buf = buf.subarray(10);
        headerChecked = true;
      }
      while (buf.length >= 4) {
        const len = buf.readUInt32BE(0);
        if (len === 0) {
          const full = Buffer.concat(payloadChunks);
          if (mode === 'error') {
            socket.end('stream: Database initialization error ERROR\0');
          } else if (full.includes(EICAR)) {
            socket.end('stream: Eicar-Test-Signature FOUND\0');
          } else {
            socket.end('stream: OK\0');
          }
          return;
        }
        if (buf.length < 4 + len) return;
        payloadChunks.push(buf.subarray(4, 4 + len));
        buf = buf.subarray(4 + len);
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    host: '127.0.0.1',
    port,
    setMode: (m: 'normal' | 'error' | 'drop') => { mode = m; },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/**
 * Stateful in-memory DB contract harness implementing the 6 api.evidence_worker_* RPCs
 * and verifying consistency with the actual Storage buckets.
 */
function createStatefulDb(
  records: Map<string, EvidenceRecord>,
  buckets: Map<string, Map<string, StoredObject>>,
): DbClient {
  return {
    async query(text: string, params: unknown[]) {
      if (text.includes('api.evidence_worker_pending_scans(')) {
        const limit = Number(params[0]);
        const list = [...records.values()]
          .filter((r) => r.status === 'confirmed' && r.scanState === 'not_scanned' && !r.deleted)
          .slice(0, limit)
          .map((r) => ({
            evidenceId: r.evidenceId,
            tenantId: r.tenantId,
            storageKey: r.storageKey,
            fileName: r.fileName,
            mimeType: r.mimeType,
            sizeBytes: r.sizeBytes,
            objectId: r.objectId,
            objectEtag: r.objectEtag,
          }));
        return { rows: [{ r: list }] };
      }

      if (text.includes('api.evidence_worker_report_scan(')) {
        const [tenantId, evidenceId, state, sha256, sizeBytes, detectedMime, objectId, objectEtag] = params as [
          string, string, 'clean' | 'infected' | 'type_rejected', string | null, number | null, string | null, string | null, string | null,
        ];
        const rec = records.get(evidenceId);
        if (!rec || rec.tenantId !== tenantId || rec.scanState !== 'not_scanned') {
          throw Object.assign(new Error('evidence_not_pending'), { code: '22023' });
        }
        if (state === 'clean' || state === 'infected') {
          const live = buckets.get(EVIDENCE_BUCKET)?.get(rec.storageKey);
          if (!live || live.objectId !== objectId || live.etag !== objectEtag) {
            throw Object.assign(new Error('evidence_object_changed'), { code: '22023' });
          }
          rec.scanState = state;
          rec.sha256 = sha256;
          rec.detectedMime = detectedMime;
          rec.sizeBytes = Number(sizeBytes);
          if (state === 'infected') rec.status = 'rejected';
        } else if (state === 'type_rejected') {
          rec.scanState = 'type_rejected';
          rec.status = 'rejected';
        }
        return { rows: [{ r: null }] };
      }

      if (text.includes('api.evidence_worker_quarantine(')) {
        const limit = Number(params[0]);
        const list = [...records.values()]
          .filter((r) => r.scanState === 'infected' && !r.quarantined && !r.deleted)
          .slice(0, limit)
          .map((r) => ({
            evidenceId: r.evidenceId,
            fromBucket: EVIDENCE_BUCKET,
            toBucket: QUARANTINE_BUCKET,
            storageKey: r.storageKey,
          }));
        return { rows: [{ r: list }] };
      }

      if (text.includes('api.evidence_worker_quarantine_done(')) {
        const ids = params[0] as string[];
        for (const id of ids) {
          const rec = records.get(id);
          if (rec) {
            const inEvidence = buckets.get(EVIDENCE_BUCKET)?.has(rec.storageKey);
            const inQuarantine = buckets.get(QUARANTINE_BUCKET)?.has(rec.storageKey);
            if (!inEvidence && inQuarantine) {
              rec.quarantined = true;
            }
          }
        }
        return { rows: [{ r: ids.length }] };
      }

      if (text.includes('api.evidence_worker_cleanup(')) {
        const [dryRun, limit] = params as [boolean, number];
        let expiredRejected = 0;
        if (!dryRun) {
          for (const rec of records.values()) {
            if (rec.expired && rec.status !== 'rejected') {
              rec.status = 'rejected';
              expiredRejected++;
            }
          }
        }
        const evRows = [...records.values()]
          .filter((r) => r.status === 'rejected' && r.scanState !== 'infected' && !r.deleted)
          .slice(0, limit);
        const qRows = [...records.values()]
          .filter((r) => r.scanState === 'infected' && r.quarantined && r.expired && !r.deleted)
          .slice(0, limit);
        return {
          rows: [{
            r: {
              dryRun,
              expiredRejected,
              storageKeys: evRows.map((r) => r.storageKey),
              evidenceIds: evRows.map((r) => r.evidenceId),
              quarantineKeys: qRows.map((r) => r.storageKey),
              quarantineEvidenceIds: qRows.map((r) => r.evidenceId),
            },
          }],
        };
      }

      if (text.includes('api.evidence_worker_cleanup_done(')) {
        const ids = params[0] as string[];
        for (const id of ids) {
          const rec = records.get(id);
          if (rec) {
            const inEv = buckets.get(EVIDENCE_BUCKET)?.has(rec.storageKey);
            const inQ = buckets.get(QUARANTINE_BUCKET)?.has(rec.storageKey);
            if (!inEv && !inQ) rec.deleted = true;
          }
        }
        return { rows: [{ r: ids.length }] };
      }

      throw new Error('unexpected_query');
    },
    async end() { /* no-op */ },
  };
}

describe('BE-01: Evidence Worker Real HTTP Storage & TCP ClamAV Integration', () => {
  let storageServer: Awaited<ReturnType<typeof startSupabaseStorageServer>>;
  let clamServer: Awaited<ReturnType<typeof startClamAvTcpServer>>;

  beforeEach(async () => {
    storageServer = await startSupabaseStorageServer('WORKER_TOKEN_1');
    clamServer = await startClamAvTcpServer();
  });

  afterEach(async () => {
    await storageServer.close();
    await clamServer.close();
  });

  it('processes clean, infected, and invalid files end-to-end across HTTP Storage and TCP ClamAV', async () => {
    const records = new Map<string, EvidenceRecord>();
    const addEvidence = (
      n: number,
      bytes: Uint8Array,
      mimeType: string,
      fileName: string,
      expired = false,
    ) => {
      const evidenceId = U(n);
      const storageKey = `${U(900)}/${evidenceId}/${fileName}`;
      const objectId = U(500 + n);
      const objectEtag = `etag-${n}`;
      storageServer.putObject(EVIDENCE_BUCKET, storageKey, bytes, objectEtag, objectId);
      records.set(evidenceId, {
        evidenceId,
        tenantId: U(900),
        storageKey,
        fileName,
        mimeType,
        sizeBytes: bytes.length,
        objectId,
        objectEtag,
        status: 'confirmed',
        scanState: 'not_scanned',
        quarantined: false,
        deleted: false,
        sha256: null,
        detectedMime: null,
        expired,
      });
      return { evidenceId, storageKey };
    };

    // 1. Valid clean JPEG
    const cleanJpeg = addEvidence(1, CLEAN_JPEG, 'image/jpeg', 'site-photo.jpg');
    // 2. Valid clean PDF
    const cleanPdf = addEvidence(2, CLEAN_PDF, 'application/pdf', 'permit.pdf');
    // 3. Infected JPEG (valid JPEG magic bytes + EICAR signature inside body)
    const infectedJpeg = addEvidence(3, INFECTED_JPEG, 'image/jpeg', 'malicious.jpg');
    // 4. Spoofed EXE pretending to be a JPEG (rejected at Layer 1 Magic Bytes)
    const spoofedExe = addEvidence(4, SPOOFED_EXE_AS_JPG, 'image/jpeg', 'fake.jpg');

    const db = createStatefulDb(records, storageServer.buckets);
    const storage = new HttpStorage(storageServer.baseUrl, 'WORKER_TOKEN_1');
    const scanner = new ClamAvScanner(clamServer.host, clamServer.port);
    const logs: Array<{ event: string; fields: Record<string, unknown> }> = [];
    const logger = (event: string, fields: Record<string, unknown> = {}) => {
      logs.push({ event, fields: scrub(fields as never) as unknown as Record<string, unknown> });
    };

    const summary = await runOnce(db, storage, logger, {
      apply: true,
      limit: 20,
      objectTimeoutMs: 5000,
      deadlineMs: 30000,
      scanner,
    });

    // Verify summary counts
    expect(summary).toMatchObject({
      mode: 'apply',
      pendingSeen: 4,
      typeVerified: 2,
      typeRejected: 1,
      infectedDetected: 1,
      scanErrors: 0,
      errors: 0,
      quarantineSeen: 1,
      quarantined: 1,
      deleted: 1,
      alerts: [],
    });

    // 1 & 2: Clean files transitioned from not_scanned -> clean and remained in sentriq-hse-evidence
    expect(records.get(cleanJpeg.evidenceId)).toMatchObject({
      scanState: 'clean',
      status: 'confirmed',
      sha256: createHash('sha256').update(CLEAN_JPEG).digest('hex'),
      detectedMime: 'image/jpeg',
      quarantined: false,
      deleted: false,
    });
    expect(storageServer.buckets.get(EVIDENCE_BUCKET)?.has(cleanJpeg.storageKey)).toBe(true);

    expect(records.get(cleanPdf.evidenceId)).toMatchObject({
      scanState: 'clean',
      status: 'confirmed',
      sha256: createHash('sha256').update(CLEAN_PDF).digest('hex'),
      detectedMime: 'application/pdf',
    });
    expect(storageServer.buckets.get(EVIDENCE_BUCKET)?.has(cleanPdf.storageKey)).toBe(true);

    // 3: Infected file was detected by ClamAV, marked 'infected', and moved via POST /storage/v1/object/move to sentriq-hse-quarantine
    expect(records.get(infectedJpeg.evidenceId)).toMatchObject({
      scanState: 'infected',
      status: 'rejected',
      quarantined: true,
      deleted: false,
    });
    expect(storageServer.buckets.get(EVIDENCE_BUCKET)?.has(infectedJpeg.storageKey)).toBe(false);
    expect(storageServer.buckets.get(QUARANTINE_BUCKET)?.has(infectedJpeg.storageKey)).toBe(true);

    const moveReq = storageServer.requests.find((r) => r.method === 'POST' && r.url === '/storage/v1/object/move');
    expect(moveReq?.body).toEqual({
      bucketId: EVIDENCE_BUCKET,
      sourceKey: infectedJpeg.storageKey,
      destinationBucket: QUARANTINE_BUCKET,
      destinationKey: infectedJpeg.storageKey,
    });

    // 4: Type-rejected file was rejected at Layer 1 and deleted from Storage during Step 3 cleanup
    expect(records.get(spoofedExe.evidenceId)).toMatchObject({
      scanState: 'type_rejected',
      status: 'rejected',
      deleted: true,
    });
    expect(storageServer.buckets.get(EVIDENCE_BUCKET)?.has(spoofedExe.storageKey)).toBe(false);

    // Verify logs never expose file contents, EICAR signature text, storage keys, or tokens
    const serializedLogs = JSON.stringify(logs);
    expect(serializedLogs).not.toContain('EICAR');
    expect(serializedLogs).not.toContain('WORKER_TOKEN_1');
    expect(serializedLogs).not.toContain('site-photo.jpg');
    expect(serializedLogs).not.toContain('malicious.jpg');

    // Re-running on the same state is a no-op (no duplicate processing or inconsistent records)
    const repeat = await runOnce(db, storage, logger, {
      apply: true,
      limit: 20,
      objectTimeoutMs: 5000,
      deadlineMs: 30000,
      scanner,
    });
    expect(repeat).toMatchObject({
      pendingSeen: 0,
      typeVerified: 0,
      infectedDetected: 0,
      quarantineSeen: 0,
      quarantined: 0,
      deleted: 0,
      errors: 0,
    });
  });

  it('fails closed when ClamAV returns an error or drops connection: never reports clean', async () => {
    const records = new Map<string, EvidenceRecord>();
    const evidenceId = U(10);
    const storageKey = `${U(900)}/${evidenceId}/photo.jpg`;
    storageServer.putObject(EVIDENCE_BUCKET, storageKey, CLEAN_JPEG, 'etag-10', U(510));
    records.set(evidenceId, {
      evidenceId,
      tenantId: U(900),
      storageKey,
      fileName: 'photo.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: CLEAN_JPEG.length,
      objectId: U(510),
      objectEtag: 'etag-10',
      status: 'confirmed',
      scanState: 'not_scanned',
      quarantined: false,
      deleted: false,
      sha256: null,
      detectedMime: null,
    });

    const db = createStatefulDb(records, storageServer.buckets);
    const storage = new HttpStorage(storageServer.baseUrl, 'WORKER_TOKEN_1');
    const scanner = new ClamAvScanner(clamServer.host, clamServer.port);

    // 1. ClamAV returns ERROR response
    clamServer.setMode('error');
    const sumErr = await runOnce(db, storage, () => undefined, {
      apply: true,
      limit: 20,
      objectTimeoutMs: 5000,
      deadlineMs: 30000,
      scanner,
    });
    expect(sumErr.typeVerified).toBe(0);
    expect(sumErr.scanErrors).toBe(1);
    expect(sumErr.errors).toBe(1);
    expect(sumErr.alerts).toEqual(expect.arrayContaining(['scanner_failed', 'errors']));
    expect(records.get(evidenceId)?.scanState).toBe('not_scanned');

    // 2. ClamAV drops TCP connection abruptly
    clamServer.setMode('drop');
    const sumDrop = await runOnce(db, storage, () => undefined, {
      apply: true,
      limit: 20,
      objectTimeoutMs: 5000,
      deadlineMs: 30000,
      scanner,
    });
    expect(sumDrop.typeVerified).toBe(0);
    expect(sumDrop.scanErrors).toBe(1);
    expect(records.get(evidenceId)?.scanState).toBe('not_scanned');

    // 3. ClamAV recovers -> file is now scanned and verified clean on retry
    clamServer.setMode('normal');
    const sumRecovered = await runOnce(db, storage, () => undefined, {
      apply: true,
      limit: 20,
      objectTimeoutMs: 5000,
      deadlineMs: 30000,
      scanner,
    });
    expect(sumRecovered.typeVerified).toBe(1);
    expect(sumRecovered.errors).toBe(0);
    expect(records.get(evidenceId)?.scanState).toBe('clean');
  });

  it('recovers cleanly from a failed Storage move to quarantine without losing consistency', async () => {
    const records = new Map<string, EvidenceRecord>();
    const evidenceId = U(20);
    const storageKey = `${U(900)}/${evidenceId}/infected.jpg`;
    storageServer.putObject(EVIDENCE_BUCKET, storageKey, INFECTED_JPEG, 'etag-20', U(520));
    records.set(evidenceId, {
      evidenceId,
      tenantId: U(900),
      storageKey,
      fileName: 'infected.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: INFECTED_JPEG.length,
      objectId: U(520),
      objectEtag: 'etag-20',
      status: 'confirmed',
      scanState: 'not_scanned',
      quarantined: false,
      deleted: false,
      sha256: null,
      detectedMime: null,
    });

    const db = createStatefulDb(records, storageServer.buckets);
    const storage = new HttpStorage(storageServer.baseUrl, 'WORKER_TOKEN_1');
    const scanner = new ClamAvScanner(clamServer.host, clamServer.port);

    // First run: scan detects infection, but POST /storage/v1/object/move returns 500
    storageServer.setFailNextMove(true);
    const run1 = await runOnce(db, storage, () => undefined, {
      apply: true,
      limit: 20,
      objectTimeoutMs: 5000,
      deadlineMs: 30000,
      scanner,
    });
    expect(run1.infectedDetected).toBe(1);
    expect(run1.quarantined).toBe(0);
    expect(run1.errors).toBe(1);
    expect(run1.alerts).toEqual(expect.arrayContaining(['errors', 'quarantine_stuck']));
    // DB shows infected but NOT quarantined, and object is still in evidence bucket
    expect(records.get(evidenceId)?.scanState).toBe('infected');
    expect(records.get(evidenceId)?.quarantined).toBe(false);
    expect(storageServer.buckets.get(EVIDENCE_BUCKET)?.has(storageKey)).toBe(true);
    expect(storageServer.buckets.get(QUARANTINE_BUCKET)?.has(storageKey)).toBe(false);

    // Second run: retries quarantine move, succeeds, and updates DB state
    const run2 = await runOnce(db, storage, () => undefined, {
      apply: true,
      limit: 20,
      objectTimeoutMs: 5000,
      deadlineMs: 30000,
      scanner,
    });
    expect(run2.quarantineSeen).toBe(1);
    expect(run2.quarantined).toBe(1);
    expect(run2.errors).toBe(0);
    expect(records.get(evidenceId)?.quarantined).toBe(true);
    expect(storageServer.buckets.get(EVIDENCE_BUCKET)?.has(storageKey)).toBe(false);
    expect(storageServer.buckets.get(QUARANTINE_BUCKET)?.has(storageKey)).toBe(true);
  });

  it('supports external HttpMalwareScanner and validates scanner configuration in loadConfig', async () => {
    expect(parseClamAvResponse('stream: OK')).toEqual({ verdict: 'clean' });
    expect(parseClamAvResponse('stream: Win.Test.EICAR_HDB-1 FOUND')).toEqual({
      verdict: 'infected',
      signature: 'Win.Test.EICAR_HDB-1',
    });
    expect(parseClamAvResponse('stream: Size limit reached ERROR')).toEqual({
      verdict: 'error',
      reason: 'scanner_protocol_error',
    });

    const httpClean = new HttpMalwareScanner(
      'https://scanner.internal/scan',
      'SCAN_TOK',
      jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ verdict: 'clean' }) }) as never,
    );
    expect(await httpClean.scan(CLEAN_JPEG, AbortSignal.timeout(1000))).toEqual({ verdict: 'clean' });

    const httpInfected = new HttpMalwareScanner(
      'https://scanner.internal/scan',
      'SCAN_TOK',
      jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ verdict: 'infected', signature: 'Eicar-Test' }),
      }) as never,
    );
    expect(await httpInfected.scan(INFECTED_JPEG, AbortSignal.timeout(1000))).toEqual({
      verdict: 'infected',
      signature: 'Eicar-Test',
    });

    const httpError = new HttpMalwareScanner(
      'https://scanner.internal/scan',
      'SCAN_TOK',
      jest.fn().mockResolvedValue({ ok: false, status: 503 }) as never,
    );
    expect(await httpError.scan(CLEAN_JPEG, AbortSignal.timeout(1000))).toEqual({
      verdict: 'error',
      reason: 'scanner_http_503',
    });

    const baseEnv = {
      WORKER_DATABASE_URL: 'postgresql://sentriq_evidence_worker:PW@db.example.com:5432/postgres',
      WORKER_SUPABASE_URL: 'https://abcd.supabase.co',
      WORKER_STORAGE_TOKEN: 'TOK',
    };
    const cfgClam = loadConfig({ ...baseEnv, WORKER_CLAMAV_HOST: 'clamav.internal', WORKER_CLAMAV_PORT: '3310' });
    expect(cfgClam.clamavHost).toBe('clamav.internal');
    expect(cfgClam.clamavPort).toBe(3310);
    expect(createScanner(cfgClam)).toBeInstanceOf(ClamAvScanner);

    const cfgHttp = loadConfig({ ...baseEnv, WORKER_SCANNER_URL: 'https://scanner.example.com/v1/scan', WORKER_SCANNER_TOKEN: 'S_TOK' });
    expect(createScanner(cfgHttp)).toBeInstanceOf(HttpMalwareScanner);

    expect(() => loadConfig({ ...baseEnv, WORKER_CLAMAV_PORT: '99999' })).toThrow('config_invalid:WORKER_CLAMAV_PORT');
    expect(() => loadConfig({ ...baseEnv, WORKER_SCANNER_URL: 'ftp://bad.host' })).toThrow('config_invalid:WORKER_SCANNER_URL');
  });
});
