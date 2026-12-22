import * as net from 'node:net';
import { WorkerConfig } from './config';

/**
 * Malware scanning engine layer (Layer 2, after Layer 1 Magic Bytes header validation).
 * Fail-closed contract:
 *  - Only an explicit positive clean response from the configured scanner returns { verdict: 'clean' }.
 *  - A positive malware detection returns { verdict: 'infected', signature }.
 *  - Any connection error, timeout, protocol error, or unexpected response returns { verdict: 'error', reason }
 *    so the Worker NEVER reports a file as 'clean' when scanning could not be completed.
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

/**
 * ClamAV clamd TCP INSTREAM client (`zINSTREAM\0` null-terminated command protocol).
 * Speaks directly to a ClamAV sidecar or container over TCP without writing files to disk.
 */
export class ClamAvScanner implements MalwareScanner {
  constructor(
    private readonly host = '127.0.0.1',
    private readonly port = 3310,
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
        if (totalLen <= MAX_RESPONSE_BYTES) chunks.push(data);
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

export function parseClamAvResponse(raw: string): ScanResult {
  if (!raw) return { verdict: 'error', reason: 'scanner_empty_response' };
  // Standard clamd INSTREAM replies:
  //   "stream: OK"
  //   "stream: Eicar-Test-Signature FOUND"
  //   "stream: <reason> ERROR"
  if (/^stream:\s*OK$/i.test(raw)) {
    return { verdict: 'clean' };
  }
  const found = /^stream:\s*(.+?)\s+FOUND$/i.exec(raw);
  if (found && found[1]) {
    const sig = found[1].trim().replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 64) || 'malware_detected';
    return { verdict: 'infected', signature: sig };
  }
  return { verdict: 'error', reason: 'scanner_protocol_error' };
}

/**
 * External HTTP malware-scanning service client.
 * Sends the binary object via POST with Bearer token authentication and fails closed on any non-200 or invalid JSON response.
 */
export class HttpMalwareScanner implements MalwareScanner {
  constructor(
    private readonly url: string,
    private readonly token?: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async scan(bytes: Uint8Array, signal: AbortSignal): Promise<ScanResult> {
    try {
      const headers: Record<string, string> = { 'content-type': 'application/octet-stream' };
      if (this.token) headers.authorization = `Bearer ${this.token}`;
      const res = await this.fetchImpl(this.url, {
        method: 'POST',
        headers,
        body: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength),
        signal,
      });
      if (!res.ok) return { verdict: 'error', reason: `scanner_http_${res.status}` };
      const body = (await res.json()) as { verdict?: unknown; clean?: unknown; signature?: unknown } | null;
      if (body?.verdict === 'clean' || body?.clean === true) return { verdict: 'clean' };
      if (body?.verdict === 'infected' || body?.clean === false) {
        const sig = typeof body?.signature === 'string'
          ? body.signature.trim().replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 64) || 'malware_detected'
          : 'malware_detected';
        return { verdict: 'infected', signature: sig };
      }
      return { verdict: 'error', reason: 'scanner_bad_response' };
    } catch {
      return { verdict: 'error', reason: 'scanner_unreachable' };
    }
  }
}

export function createScanner(cfg: WorkerConfig, fetchImpl: typeof fetch = fetch): MalwareScanner {
  if (cfg.scannerUrl) {
    return new HttpMalwareScanner(cfg.scannerUrl, cfg.scannerToken, fetchImpl);
  }
  return new ClamAvScanner(cfg.clamavHost ?? '127.0.0.1', cfg.clamavPort ?? 3310);
}
