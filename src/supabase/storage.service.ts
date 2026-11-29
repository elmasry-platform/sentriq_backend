import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from '../config/env';

/** Signs storage links with the END USER's token (storage RLS applies). No service key. */
@Injectable()
export class StorageService {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  async signedDownloadUrl(bucket: string, path: string, expiresIn: number, token: string): Promise<string> {
    const res = await fetch(`${this.config.supabaseUrl}/storage/v1/object/sign/${encodeURIComponent(bucket)}/${path.split('/').map(encodeURIComponent).join('/')}`, {
      method: 'POST',
      headers: { apikey: this.config.supabaseAnonKey, authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ expiresIn }),
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) throw new Error(`storage_sign_${res.status}`);
    const body = (await res.json()) as { signedURL?: string };
    if (!body.signedURL) throw new Error('storage_sign_empty');
    return `${this.config.supabaseUrl}/storage/v1${body.signedURL}`;
  }

  /** Reads at most `maxBytes` from the start of a stored object with the END USER's token (storage RLS applies), then stops. Fails closed: any non-200/206 or empty body throws.
   *  Not verified: whether Storage honours a Range header, so this reads the stream and cancels it. */
  async readPrefix(bucket: string, path: string, maxBytes: number, token: string): Promise<Uint8Array> {
    const res = await fetch(`${this.config.supabaseUrl}/storage/v1/object/authenticated/${encodeURIComponent(bucket)}/${path.split('/').map(encodeURIComponent).join('/')}`, {
      method: 'GET', headers: { apikey: this.config.supabaseAnonKey, authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(3000),
    });
    if (!res.ok || !res.body) throw new Error(`storage_read_${res.status}`);
    const reader = res.body.getReader(); const out = new Uint8Array(maxBytes); let n = 0;
    try {
      while (n < maxBytes) {
        const { done, value } = await reader.read();
        if (done || !value) break;
        const take = Math.min(value.length, maxBytes - n); out.set(value.subarray(0, take), n); n += take;
      }
    } finally { await reader.cancel().catch(() => undefined); }
    if (n === 0) throw new Error('storage_read_empty');
    return out.slice(0, n);
  }
}
