import * as net from 'node:net';
import { WorkerConfig } from './config';

/**
 * Malware scanning engine layer (Layer 2, after Layer 1 Magic Bytes header validation).
 * Fail-closed contract:
 *  - Only an explicit positive clean response from the configured scanner returns { verdict: 'clean' }.
 *  - A positive malware detection returns { verdict: 'infected', signature }.
 *  - Any connection error, timeout, protocol error, ambiguous or unexpected response returns { verdict: 'error', reason }
 *    so the Worker NEVER reports a file as 'clean' when scanning could not be completed.
 *  - There is no scanner that returns clean by default: a missing configuration is an error, not a clean result.
 */
export type ScanResult =
  | { verdict: 'clean' }
  | { verdict: 'infected'; signature: string }
  | { verdict: 'error'; reason: string };

export interface MalwareScanner {
  scan(bytes: Uint8Array, signal: AbortSignal): Promise<ScanResult>;
}

const CHUNK_SIZE = 16 * 1024;
const MAX_RESPONSE_BYTES = 1024;
const SAFE_SIGNATURE = /[^a-zA-Z0-9._-]/g;

const safeSignature = (raw: string): string => raw.trim().replace(SAFE_SIGNATURE, '_').slice(0, 64) || 'malware_detected';

/**
 * ClamAV clamd TCP INSTREAM client (`zINSTREAM\0` null-terminated command protocol).
 * Speaks directly to a ClamAV sidecar or container over TCP without writing files to disk.
 */
export class ClamAvScanner implements MalwareScanner {
  constructor(
    private readonly host: string,
    private readonly port: number,
  ) {}

  async scan(bytes: Uint8Array, signal: AbortSignal): Promise<ScanResult> {
    if (signal.aborted) return { verdict: 'error', reason: 'scanner_timeout' };
    return new Promise<ScanResult>((resolve) => {
      let settled = false;
      const done = (r: ScanResult) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        socket.destroy();
        resolve(r);
      };

      const socket = new net.Socket();
      const chunks: Buffer[] = [];
      let totalLen = 0;

      const onAbort = () => done({ verdict: 'error', reason: 'scanner_timeout' });
      signal.addEventListener('abort', onAbort, { once: true });

      socket.on('error', () => done({ verdict: 'error', reason: 'scanner_unreachable' }));
      socket.on('timeout', () => done({ verdict: 'error', reason: 'scanner_timeout' }));

      socket.on('data', (data: Buffer) => {
        totalLen += data.length;
        // A clamd reply is one short line. Anything larger is not a verdict this client understands: fail closed instead of parsing a truncated reply.
        if (totalLen > MAX_RESPONSE_BYTES) { done({ verdict: 'error', reason: 'scanner_response_too_large' }); return; }
        chunks.push(data);
      });

      socket.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8').replace(/\0+$/, '').trim();
        done(parseClamAvResponse(raw));
      });

      socket.on('close', () => {
        if (!settled) {
          const raw = Buffer.concat(chunks).toString('utf8').replace(/\0+$/, '').trim();
          done(raw ? parseClamAvResponse(raw) : { verdict: 'error', reason: 'scanner_connection_closed' });
        }
      });

      socket.connect(this.port, this.host, () => {
        try {
          socket.write(Buffer.from('zINSTREAM\0', 'ascii'));
          for (let offset = 0; offset < bytes.length; offset += CHUNK_SIZE) {
            const slice = bytes.subarray(offset, Math.min(offset + CHUNK_SIZE, bytes.length));
            const header = Buffer.alloc(4);
            header.writeUInt32BE(slice.length, 0);
            socket.write(header);
            socket.write(Buffer.from(slice.buffer, slice.byteOffset, slice.byteLength));
          }
          const terminator = Buffer.alloc(4, 0);
          socket.write(terminator);
        } catch {
          done({ verdict: 'error', reason: 'scanner_write_failed' });
        }
      });
    });
  }
}

export function parseClamAvResponse(input: string): ScanResult {
  const raw = input.replace(/\0+$/, '').trim();
  if (!raw) return { verdict: 'error', reason: 'scanner_empty_response' };
  // More than one line is not a single verdict (for example a clean line followed by a detection line): refuse instead of picking one.
  if (/[\r\n]/.test(raw)) return { verdict: 'error', reason: 'scanner_protocol_error' };
  // Standard clamd INSTREAM replies:
  //   "stream: OK"
  //   "stream: Eicar-Test-Signature FOUND"
  //   "stream: <reason> ERROR"
  if (/^stream:\s*OK$/i.test(raw)) {
    return { verdict: 'clean' };
  }
  const found = /^stream:\s*(.+?)\s+FOUND$/i.exec(raw);
  if (found && found[1]) {
    return { verdict: 'infected', signature: safeSignature(found[1]) };
  }
  return { verdict: 'error', reason: 'scanner_protocol_error' };
}

/**
 * Parses the body of an HTTP scanner reply. Strict on purpose: a reply that carries two fields that disagree,
 * a clean verdict that also carries a signature, an unknown verdict word, or a non-boolean flag is an error,
 * never a clean result. Accepted shapes: {"verdict":"clean"|"infected"}, {"clean":true|false}, and the two
 * together only when they agree.
 */
export function parseHttpScanResponse(body: unknown): ScanResult {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return { verdict: 'error', reason: 'scanner_bad_response' };
  const b = body as Record<string, unknown>;
  const has = (k: string) => Object.prototype.hasOwnProperty.call(b, k);
  const hasVerdict = has('verdict');
  const hasClean = has('clean');
  const hasSignature = has('signature');
  if (!hasVerdict && !hasClean) return { verdict: 'error', reason: 'scanner_bad_response' };
  if (hasVerdict && typeof b.verdict !== 'string') return { verdict: 'error', reason: 'scanner_bad_response' };
  if (hasClean && typeof b.clean !== 'boolean') return { verdict: 'error', reason: 'scanner_bad_response' };
  const verdict = hasVerdict ? (b.verdict as string).trim().toLowerCase() : null;
  if (verdict !== null && verdict !== 'clean' && verdict !== 'infected') return { verdict: 'error', reason: 'scanner_bad_response' };
  const cleanByVerdict = verdict === null ? null : verdict === 'clean';
  const cleanByFlag = hasClean ? (b.clean as boolean) : null;
  // Contradictory fields are ambiguous: the scanner did not say one thing, so the Worker does not decide for it.
  if (cleanByVerdict !== null && cleanByFlag !== null && cleanByVerdict !== cleanByFlag) {
    return { verdict: 'error', reason: 'scanner_ambiguous_verdict' };
  }
  const isClean = cleanByVerdict ?? (cleanByFlag as boolean);
  if (isClean) {
    // A clean verdict that also reports a signature is contradictory.
    if (hasSignature) return { verdict: 'error', reason: 'scanner_ambiguous_verdict' };
    return { verdict: 'clean' };
  }
  if (hasSignature && typeof b.signature !== 'string') return { verdict: 'error', reason: 'scanner_bad_response' };
  return { verdict: 'infected', signature: safeSignature(hasSignature ? (b.signature as string) : '') };
}

async function readBoundedResponseText(
  res: Response,
  maxBytes: number,
  signal: AbortSignal,
): Promise<{ ok: true; text: string } | { ok: false; reason: 'scanner_response_too_large' | 'scanner_timeout' | 'scanner_bad_json' }> {
  const declaredRaw = res.headers?.get?.('content-length');
  if (declaredRaw !== null && declaredRaw !== undefined && declaredRaw.trim() !== '') {
    const declared = Number(declaredRaw);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await res.body?.cancel?.().catch(() => undefined);
      return { ok: false, reason: 'scanner_response_too_large' };
    }
  }

  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          totalBytes += value.byteLength;
          if (totalBytes > maxBytes) {
            await reader.cancel().catch(() => undefined);
            return { ok: false, reason: 'scanner_response_too_large' };
          }
          chunks.push(value);
        }
      }
      return { ok: true, text: Buffer.concat(chunks).toString('utf8') };
    } catch {
      await reader.cancel().catch(() => undefined);
      return { ok: false, reason: signal.aborted ? 'scanner_timeout' : 'scanner_bad_json' };
    }
  }

  // Fallback for lightweight unit mocks that omit res.body.
  try {
    let raw: string;
    if (typeof (res as { text?: unknown }).text === 'function') {
      raw = await res.text();
    } else if (typeof (res as { json?: unknown }).json === 'function') {
      raw = JSON.stringify(await res.json());
    } else {
      return { ok: false, reason: 'scanner_bad_json' };
    }
    if (Buffer.byteLength(raw, 'utf8') > maxBytes) {
      return { ok: false, reason: 'scanner_response_too_large' };
    }
    return { ok: true, text: raw };
  } catch {
    return { ok: false, reason: signal.aborted ? 'scanner_timeout' : 'scanner_bad_json' };
  }
}

/**
 * External HTTP malware-scanning service client.
 * Sends the binary object via POST with Bearer token authentication and fails closed on any non-200 or invalid JSON response.
 * DATA RESIDENCY: unlike ClamAV over a local socket, this sends the evidence bytes to whatever host WORKER_SCANNER_URL names,
 * which may be outside the Supabase project and outside the deployment region. See worker/README.md before enabling it.
 */
export class HttpMalwareScanner implements MalwareScanner {
  constructor(
    private readonly url: string,
    private readonly token: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async scan(bytes: Uint8Array, signal: AbortSignal): Promise<ScanResult> {
    let res: Response;
    try {
      res = await this.fetchImpl(this.url, {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream', authorization: `Bearer ${this.token}` },
        body: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength),
        signal,
      });
    } catch {
      return { verdict: 'error', reason: signal.aborted ? 'scanner_timeout' : 'scanner_unreachable' };
    }
    if (!res.ok) return { verdict: 'error', reason: `scanner_http_${res.status}` };
    const read = await readBoundedResponseText(res, MAX_RESPONSE_BYTES, signal);
    if (!read.ok) return { verdict: 'error', reason: read.reason };
    let body: unknown;
    try {
      body = JSON.parse(read.text);
    } catch {
      return { verdict: 'error', reason: signal.aborted ? 'scanner_timeout' : 'scanner_bad_json' };
    }
    return parseHttpScanResponse(body);
  }
}

/**
 * Builds the scanner from the configuration. There is no default endpoint: a configuration without a scanner throws,
 * so a caller that ignores loadConfig still cannot get a scanner that reports clean without scanning.
 */
export function createScanner(cfg: WorkerConfig, fetchImpl: typeof fetch = fetch): MalwareScanner {
  if (cfg.scannerUrl) {
    if (!cfg.scannerToken) throw new Error('scanner_not_configured');
    return new HttpMalwareScanner(cfg.scannerUrl, cfg.scannerToken, fetchImpl);
  }
  if (cfg.clamavHost) {
    return new ClamAvScanner(cfg.clamavHost, cfg.clamavPort ?? 3310);
  }
  throw new Error('scanner_not_configured');
}
