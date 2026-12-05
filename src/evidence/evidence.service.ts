import { BadGatewayException, ConflictException, ForbiddenException, HttpException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { PostgrestError, PostgrestService, BusyException, DatabaseTimeoutException, isDbTimeout, isLockTimeout, normalizePostgrestError } from '../supabase/postgrest.service';
import { StorageService } from '../supabase/storage.service';
import { EVIDENCE_POLICY as P, evidenceFlags } from '../policy/policy';
import { canDownload, checkEvidenceName, checkEvidenceTotals, checkEvidenceUpload, normaliseEvidenceMime, EvidenceUsage } from '../policy/evidence-check';
import { contentMatchesName, PREFIX_BYTES } from './content-signature';
import { EvidenceConfirmDto, EvidenceDiscardDto, EvidenceIntentDto } from './dto';

export const EVIDENCE_BUCKET = 'sentriq-hse-evidence';

/** DB (DE, M05/062) owns rows, scan_status, aggregate limit and authz. Expected RPCs: evidence_create_intent, evidence_confirm, evidence_get_download. */
/** DB 068 evidence error names (all SQLSTATE 22023 unless noted). The DB owns the names; the HTTP status is the Backend's choice and each keeps its own code so the UI can say why.
 *  422 = the content or request is wrong. 409 = the record's state does not allow it now. 413 = ONE file over its own limit. Per-inspection totals (full, bytes_exceeded) are 422, like submission_too_large. */
export const EVIDENCE_ERROR_STATUS: Record<string, number> = {
  evidence_infected: 422, evidence_hash_mismatch: 422, evidence_hash_invalid: 422, evidence_content_mismatch: 422, evidence_detected_mime_invalid: 422, evidence_object_mismatch: 422,
  evidence_name_invalid: 422, evidence_type_blocked: 422, evidence_type_not_allowed: 422, evidence_size_invalid: 422, evidence_archive_refused: 422, evidence_mime_mismatch: 422,
  evidence_inspection_full: 422, evidence_inspection_bytes_exceeded: 422,
  evidence_file_too_large: 413, evidence_photo_too_large: 413,
  evidence_scan_required: 409, evidence_scan_state_invalid: 409, evidence_pending_expired: 409, evidence_object_missing: 409, evidence_object_changed: 409, evidence_supersede_invalid: 409, evidence_request_id_reused: 409, evidence_not_available: 409,
  // DB 074 (stack22, draft): a cancelled schedule draft cannot get evidence. Final for that inspection: 409, the client must not retry it.
  inspection_cancelled: 409,
};

@Injectable()
export class EvidenceService {
  constructor(private readonly pg: PostgrestService, private readonly storage: StorageService) {}

  private fail(rawError: unknown): Error {
    const e = normalizePostgrestError(rawError);
    if (e instanceof HttpException) return e;
    if (!(e instanceof PostgrestError)) return e instanceof Error ? e : new Error('unknown_error');
    if (isLockTimeout(e)) return new BusyException();
    if (e.message === 'evidence_not_pending') return new ConflictException({ code: 'evidence_not_pending' });
    if (e.message === 'evidence_not_found') return new NotFoundException({ code: 'evidence_not_found' });
    // DB 068: the inspection a new evidence row points to is gone. A missing resource, like evidence_not_found: 404 with its own code.
    if (e.message === 'evidence_target_missing') return new NotFoundException({ code: 'evidence_target_missing' });
    if (e.message === 'evidence_payload_mismatch') return new ConflictException({ code: 'payload_mismatch' });
    if (e.message === 'evidence_submission_too_large') return new UnprocessableEntityException({ code: 'submission_too_large' });
    const status = EVIDENCE_ERROR_STATUS[e.message];
    if (status) return new HttpException({ code: e.message }, status);
    if (e.code === '42501' || e.status === 401 || e.status === 403) return new ForbiddenException({ code: 'forbidden' });
    if (isDbTimeout(e)) return new DatabaseTimeoutException(true);
    return new BadGatewayException('database_error');
  }

  /** Draft api.evidence_usage(p_tenant_id, p_linked_type, p_linked_id, p_supersedes uuid default null) -> {inspectionId, count, bytes, maxFiles, maxBytes} (nulls for a target with no inspection: action, follow-up; DE redraft: callable with the user's token, permission-checked, not service_role).
   *  NOT in any migration I hold; only called when evidenceFlags.usageRpc is on. Fails closed. The user's token is forwarded; the Backend holds no service key. */
  private async usage(token: string, d: EvidenceIntentDto): Promise<EvidenceUsage> {
    let u: unknown;
    try { u = await this.pg.rpc('evidence_usage', { p_tenant_id: d.tenantId, p_linked_type: d.linkedType, p_linked_id: d.linkedId, p_supersedes: d.supersedes ?? null }, token); } catch (e) { throw this.fail(e); }
    const o = u as Partial<EvidenceUsage> | null;
    const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
    const opt = (v: unknown) => v === undefined || v === null || num(v); // null means no limit (a target with no inspection)
    if (!o || !num(o.count) || !num(o.bytes) || !opt(o.maxFiles) || !opt(o.maxBytes)) throw new BadGatewayException('database_error');
    return { count: o.count as number, bytes: o.bytes as number, maxFiles: o.maxFiles, maxBytes: o.maxBytes };
  }

  async createIntent(token: string, d: EvidenceIntentDto) {
    // Declared data only: the Backend never sees the bytes, so this does not prove the content. The DB scan path does, once a scanner exists.
    const mime = normaliseEvidenceMime(d.fileName, d.mimeType);
    const reject = checkEvidenceUpload({ mimeType: mime, bytes: d.bytes }, []) ?? checkEvidenceName(d.fileName, mime);
    if (reject) throw new UnprocessableEntityException({ code: reject });
    if (evidenceFlags.usageRpc) {
      const full = checkEvidenceTotals(await this.usage(token, d), d.bytes);
      if (full) throw new UnprocessableEntityException({ code: full });
    }
    try {
      return await this.pg.rpc('evidence_create_intent', {
        p_tenant_id: d.tenantId, p_linked_type: d.linkedType, p_linked_id: d.linkedId,
        p_file_name: d.fileName, p_mime_type: mime, p_size_bytes: d.bytes,
        p_original_sha256: d.originalSha256 ?? null, p_supersedes: d.supersedes ?? null, p_client_request_id: d.clientEvidenceId,
      }, token);
    } catch (e) { throw this.fail(e); }
  }

  /** Draft api.evidence_get_pending(p_tenant_id, p_evidence_id) -> {storageKey, fileName, mimeType, sizeBytes, status}, uploader only, user token. DE draft 083, not applied anywhere; used only when evidenceFlags.contentCheck is on. */
  private async contentCheck(token: string, id: string, tenantId: string): Promise<void> {
    let row: { storageKey?: unknown; fileName?: unknown; status?: unknown } | null;
    try { row = await this.pg.rpc('evidence_get_pending', { p_tenant_id: tenantId, p_evidence_id: id }, token); } catch (e) { throw this.fail(e); }
    if (!row || typeof row.storageKey !== 'string' || row.storageKey === '' || typeof row.fileName !== 'string') throw new BadGatewayException('database_error');
    // Already confirmed (a retry): no read, no discard; the DB confirm decides (it is idempotent there, or answers by name).
    if (row.status === 'confirmed') return;
    if (row.status !== 'pending') throw new ConflictException({ code: 'evidence_not_pending' });
    let bytes: Uint8Array | null = null;
    try { bytes = await this.storage.readPrefix(EVIDENCE_BUCKET, row.storageKey, PREFIX_BYTES, token); }
    catch (e) {
      const m = String((e as Error)?.message);
      if (m === 'storage_read_empty') bytes = new Uint8Array(0); // an empty object is a mismatch, not a gateway error
      else throw /storage_read_404/.test(m) ? new ConflictException({ code: 'evidence_object_missing' }) : new BadGatewayException('storage_read_failed');
    }
    if (!contentMatchesName(row.fileName, bytes)) {
      // The row can never be confirmed: reject it as the uploader (pending only). Best effort; the object itself stays in Storage (no cleanup owner exists).
      try { await this.pg.rpc('evidence_discard', { p_tenant_id: tenantId, p_evidence_id: id }, token); } catch { /* the 422 below is the answer either way */ }
      throw new HttpException({ code: 'evidence_content_mismatch' }, 422);
    }
  }

  async confirm(token: string, id: string, d: EvidenceConfirmDto) {
    if (evidenceFlags.contentCheck) await this.contentCheck(token, id, d.tenantId);
    try { return await this.pg.rpc('evidence_confirm', { p_tenant_id: d.tenantId, p_evidence_id: id, p_sha256: d.sha256 }, token); } catch (e) { throw this.fail(e); }
  }

  /** api.evidence_get_download(p_tenant_id, p_evidence_id) -> {evidenceId, storageKey, fileName, mimeType, sizeBytes, sha256, supersededBy, expiresInSeconds, disposition} (DB 068; 081 draft adds a reviewer branch).
   *  The DB decides who may download and refuses unavailable files (evidence_not_available, 22023) before returning a key, so there is no scan gate here. The storage key is used only to sign the link and is never returned to the caller. */
  async download(token: string, id: string, tenantId: string) {
    let row: { storageKey?: string; fileName?: string; mimeType?: string; sizeBytes?: number; sha256?: string; supersededBy?: string | null; disposition?: string; scanState?: string; scanStatus?: string };
    try { row = await this.pg.rpc('evidence_get_download', { p_tenant_id: tenantId, p_evidence_id: id }, token); } catch (e) { throw this.fail(e); }
    if (!row?.storageKey) throw new NotFoundException({ code: 'evidence_not_found' });
    // Second layer: the 068/081 return has NO scan field today, so this only acts if the DB ever returns one. 'clean' is the only value that passes.
    const scan = row.scanState ?? row.scanStatus;
    if (scan !== undefined && !canDownload(scan)) throw new HttpException({ code: 'evidence_not_available', scanStatus: scan }, 409);
    try {
      const url = await this.storage.signedDownloadUrl(EVIDENCE_BUCKET, row.storageKey, P.signedLinkTtlSeconds, token);
      return { url, expiresInSeconds: P.signedLinkTtlSeconds, evidenceId: id, fileName: row.fileName, mimeType: row.mimeType, sizeBytes: row.sizeBytes, sha256: row.sha256, supersededBy: row.supersededBy ?? null, disposition: row.disposition ?? 'attachment' };
    } catch {
      throw new ForbiddenException({ code: 'forbidden' });
    }
  }

  /** api.evidence_get_status(p_tenant_id, p_evidence_id) -> {id, status, scanState, fileName, sizeBytes}. Uploader only, authenticated token (DB 084). */
  async getStatus(token: string, id: string, tenantId: string) {
    try { return await this.pg.rpc('evidence_get_status', { p_tenant_id: tenantId, p_evidence_id: id }, token); } catch (e) { throw this.fail(e); }
  }

  /** api.evidence_discard(p_tenant_id, p_evidence_id) -> void. Uploader only, pending only; sets status rejected, does NOT delete the storage object (no cleanup owner exists). DB 068, not on TEST. */
  async discard(token: string, id: string, d: EvidenceDiscardDto): Promise<void> {
    try { await this.pg.rpc('evidence_discard', { p_tenant_id: d.tenantId, p_evidence_id: id }, token); } catch (e) { throw this.fail(e); }
  }
}
