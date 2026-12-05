import { isUUID } from 'class-validator';
import { BadGatewayException, PayloadTooLargeException, BadRequestException, ConflictException, ForbiddenException, HttpException, Injectable, Logger, UnprocessableEntityException } from '@nestjs/common';
import { PostgrestError, PostgrestService, BusyException, DatabaseTimeoutException, SyncCapException, isDbTimeout, isLockTimeout, normalizePostgrestError } from '../supabase/postgrest.service';
import { MAX_FINDING_PHOTO_REFS, SyncBatchDto, SyncOpDto } from './dto';

/** The DB refuses p_ops text above 1,048,576 bytes (after the tenantId is added to each op). We stop at 900 KB, before any DB call: the client can fix it by sending fewer ops. */
export const SYNC_MAX_BYTES = 900_000;

export type SyncStatus = 'applied' | 'duplicate' | 'rejected';
export interface SyncResult { clientOpId: string; status: SyncStatus; reason?: string; details?: unknown }

/** Reasons the DB (061/067) is known to return. Any other reason that is a plain snake_case code from the DB is passed through too; anything else becomes server_conflict. */
const REASONS = new Set([
  'payload_mismatch', 'assignment_revoked', 'inspection_already_submitted', 'template_version_retired_or_missing',
  'site_access_lost', 'validation_failed', 'evidence_missing', 'server_conflict',
  'revision_conflict', 'inspection_returned', 'not_permitted', 'previous_op_rejected', 'op_not_supported', 'op_malformed', 'reply_required_when_unchanged',
  'resubmit_no_real_change', 'evidence_ref_invalid', 'evidence_ref_duplicate', // DB 076 draft (SY001, name as the op reason; DE final hash pending)
  'no_independent_reviewer', // DB 075 draft: SY001, the name reaches the sync result as the reason (DE test D3/F4)
]);
const SAFE_REASON = /^[a-z][a-z0-9_]{2,59}$/;

/**
 * The ONE place that turns a public op into the flat DB op: {clientOpId, op, tenantId, inspectionId, expectedRevision, ...content}.
 * `type` becomes `op`; the batch tenantId goes into every op (a different op-level tenantId is refused); payload fields move to the top level.
 * The reserved keys always win over anything inside payload. An op tenantId that differs from the batch tenantId is refused (400 tenant_mismatch). clientMeta is not part of the DB op and is not sent
 * (it would change the DB's payload hash). deviceNowAtSend is forwarded; the DB strips it before hashing.
 */
/** Keys the DB reads per op type (DE 061/067, read from code by DE, not run on TEST). Anything else is dropped BEFORE sending: unknown keys are part of the DB payload hash, so a changed stray key on a retry would give payload_mismatch. */
const OP_KEYS: Record<string, readonly string[]> = {
  start: ['siteId', 'templateId', 'title'],
  answers: ['expectedRevision', 'answers'],
  findings: ['expectedRevision', 'findings', 'removeFindingIds', 'confirmHiddenQuestionIds'],
  submit: ['expectedRevision', 'confirmHiddenQuestionIds', 'reply'],
  attach_evidence: [], // the DB refuses this op (op_not_supported); only the envelope is sent
};
/** Same cap as the resubmit route (ResubmitDto.reply). The DB minimum (10 characters, only when nothing changed) is the DB's rule and is not checked here. */
export const MAX_REPLY_LENGTH = 2000;
const ANSWER_KEYS = ['questionId', 'value'] as const;
const FINDING_KEYS = ['id', 'title', 'questionId', 'description', 'priority', 'photoRefs'] as const;

/**
 * Title normalization rules:
 * - Trim at both edges: the C0 whitespace controls (tab, LF, VT, FF, CR) and the Unicode separator classes Zs/Zl/Zp
 *   (plain space, no-break space, U+1680, U+2000-U+200A, line/paragraph separators, U+202F, U+205F, U+3000). NOTHING
 *   else is removed. Bidi marks (RLM U+200F, LRM U+200E, the embeddings/isolates), ZWJ U+200D and ZWNJ U+200C are kept
 *   wherever they appear, so valid Arabic text that starts or ends with a direction or joiner mark stays intact.
 * - A title needs at least one visible character: anything outside the format class Cf, the separator classes
 *   Zs/Zl/Zp and the control class Cc. An all-whitespace or all-invisible title (zero-width space U+200B, word joiner
 *   U+2060, BOM U+FEFF, soft hyphen U+00AD, a bare direction mark, tag characters, ...) is refused as blank, never
 *   replaced by the template title. Known residual: a lone combining mark (class M, e.g. U+034F, variation selectors
 *   U+FE00-U+FE0F), a blank-glyph filler (U+115F/U+1160/U+3164/U+FFA0, class Lo) or the Braille blank U+2800 (class
 *   So) counts as visible under this rule and is accepted when it is the sole content.
 * - Length is measured in Unicode code points, the same unit PostgreSQL char_length counts, after the trim: 1..300.
 */
const TITLE_EDGE_TRIM = /^[\t\n\v\f\r\p{Zs}\p{Zl}\p{Zp}]+|[\t\n\v\f\r\p{Zs}\p{Zl}\p{Zp}]+$/gu;
const TITLE_VISIBLE = /[^\p{Cf}\p{Zs}\p{Zl}\p{Zp}\p{Cc}]/u;

/** The ONE normalization for a sync start-op title, shared by the top-level field and payload.title: trim edge whitespace, then measure in code points. */
export function normalizeTitle(raw: string): string {
  return raw.replace(TITLE_EDGE_TRIM, '');
}

function codePoints(s: string): number {
  return [...s].length; // iterates code points, not UTF-16 units: the same count PostgreSQL char_length gives
}

function pick(o: unknown, keys: readonly string[]): unknown {
  if (o === null || typeof o !== 'object' || Array.isArray(o)) return o;
  const r: Record<string, unknown> = {};
  for (const k of keys) { const v = (o as Record<string, unknown>)[k]; if (v !== undefined) r[k] = v; }
  return r;
}

export function toDbOp(batchTenantId: string, o: SyncOpDto): Record<string, unknown> {
  if (o.tenantId !== undefined && o.tenantId !== batchTenantId) throw new BadRequestException({ code: 'tenant_mismatch', clientOpId: o.clientOpId });
  const { payload, type, op, clientMeta: _clientMeta, ...rest } = o as SyncOpDto & { payload?: Record<string, unknown> };
  void _clientMeta;
  // Drop undefined keys from the DTO side BEFORE merging: a class instance made by the ValidationPipe carries every declared optional field as an own key (undefined),
  // and that must not overwrite the same field sent inside payload (found by the full-pipeline test; plain-object unit tests did not show it).
  const top = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined));
  const flat: Record<string, unknown> = { ...(payload ?? {}), ...top };
  const kind = op ?? type ?? '';
  // A present, non-null title must be a JSON string on ANY op (the DTO does not type-check it), so the refusal is the
  // same 400 title_invalid whether the value arrived at the top level or inside payload. On a non-start op the key
  // would be dropped by the per-op key filter below and never reach the DB; a non-string there is still a client bug,
  // so it is refused instead of silently ignored (a string title on a non-start op is dropped untouched, as before).
  // The value rule itself is the start-op Title Guard below.
  if (flat.title !== undefined && flat.title !== null && typeof flat.title !== 'string') {
    throw new BadRequestException({ code: 'title_invalid', field: 'title', clientOpId: o.clientOpId });
  }
  if (kind === 'submit' && flat.reply !== undefined && (typeof flat.reply !== 'string' || flat.reply.length > MAX_REPLY_LENGTH)) {
    throw new BadRequestException({ code: 'reply_invalid', clientOpId: o.clientOpId });
  }
  // payload.siteId and payload.templateId are not covered by the DTO validators: same uuid check here, a clear 400 for the batch instead of the DB's op_failed.
  if (kind === 'start') {
    for (const f of ['siteId', 'templateId']) {
      if (flat[f] !== undefined && (typeof flat[f] !== 'string' || !isUUID(flat[f] as string))) throw new BadRequestException({ code: 'invalid_uuid', field: f, clientOpId: o.clientOpId });
    }
    // Title Guard at the flatten step. ONE rule for the top-level field and payload.title: a present, non-null title must be a JSON string; it is normalized (edge whitespace trimmed; bidi marks,
    // ZWJ/ZWNJ and other format characters are kept) and the normalized value must hold at least one visible character
    // and at most 300 code points. PostgreSQL char_length counts the same unit, so a title that passes here passes the
    // DB guard v3, which receives the normalized title, never the raw string. When BOTH locations carry a value, the
    // two must agree after normalization; a conflict is refused (reason mismatch). An explicit null at one location
    // while the OTHER carries a value is refused the same way (reason mismatch): neither value is silently ignored.
    // Absent, or null alone or at both locations, means "no title sent" and keeps the template-title fallback. A title
    // with no visible character (empty, whitespace-only, or only invisible format characters such as U+200B) is
    // refused with reason blank, never replaced by the template title. The error code is always title_invalid.
    const topTitle = top.title;
    const payloadTitle = payload ? (payload as Record<string, unknown>).title : undefined;
    let chosen: unknown;
    const topHas = topTitle !== undefined && topTitle !== null;
    const payloadHas = payloadTitle !== undefined && payloadTitle !== null;
    if (topHas && payloadHas) {
      if (typeof topTitle !== 'string' || typeof payloadTitle !== 'string') {
        throw new BadRequestException({ code: 'title_invalid', field: 'title', clientOpId: o.clientOpId });
      }
      const a = normalizeTitle(topTitle);
      if (a !== normalizeTitle(payloadTitle)) throw new BadRequestException({ code: 'title_invalid', field: 'title', reason: 'mismatch', clientOpId: o.clientOpId });
      chosen = a;
    } else {
      // One side carries a value and the other is an explicit null: refuse, never silently ignore either side.
      if (topHas !== payloadHas && (topTitle === null || payloadTitle === null)) {
        throw new BadRequestException({ code: 'title_invalid', field: 'title', reason: 'mismatch', clientOpId: o.clientOpId });
      }
      chosen = topTitle !== undefined ? topTitle : payloadTitle;
    }
    if (chosen !== undefined && chosen !== null) {
      if (typeof chosen !== 'string') {
        throw new BadRequestException({ code: 'title_invalid', field: 'title', clientOpId: o.clientOpId });
      }
      const normalized = normalizeTitle(chosen);
      if (!TITLE_VISIBLE.test(normalized)) throw new BadRequestException({ code: 'title_invalid', field: 'title', reason: 'blank', clientOpId: o.clientOpId });
      if (codePoints(normalized) > 300) throw new BadRequestException({ code: 'title_invalid', field: 'title', clientOpId: o.clientOpId });
      flat.title = normalized;
    } else if (chosen === null) {
      flat.title = null;
    } else {
      delete flat.title;
    }
  }
  const out: Record<string, unknown> = {};
  for (const k of OP_KEYS[kind] ?? []) {
    let v = flat[k];
    if (v === undefined) continue;
    if (k === 'answers' && Array.isArray(v)) v = v.map((i) => pick(i, ANSWER_KEYS));
    if (k === 'findings' && Array.isArray(v)) {
      v = v.map((item) => {
        const picked = pick(item, FINDING_KEYS) as Record<string, unknown> | unknown;
        if (picked && typeof picked === 'object' && !Array.isArray(picked)) {
          const findingObj = picked as Record<string, unknown>;
          const refs = findingObj.photoRefs;
          if (refs !== undefined) {
            if (!Array.isArray(refs) || refs.length > MAX_FINDING_PHOTO_REFS || !refs.every((r) => typeof r === 'string' && isUUID(r))) {
              throw new BadRequestException({ code: 'invalid_evidence_ref', field: 'photoRefs', clientOpId: o.clientOpId });
            }
            const seenRefs = new Set<string>();
            for (const ref of refs as string[]) {
              const normRef = ref.toLowerCase();
              if (seenRefs.has(normRef)) {
                throw new UnprocessableEntityException({
                  code: 'evidence_ref_duplicate',
                  clientOpId: o.clientOpId,
                  findingId: typeof findingObj.id === 'string' ? findingObj.id : undefined,
                  evidenceId: ref,
                });
              }
              seenRefs.add(normRef);
            }
          }
        }
        return picked;
      });
    }
    out[k] = v;
  }
  const env: Record<string, unknown> = { clientOpId: o.clientOpId, op: kind, tenantId: batchTenantId, inspectionId: o.inspectionId };
  if (o.deviceNowAtSend !== undefined) env.deviceNowAtSend = o.deviceNowAtSend;
  return { ...out, ...env };
}

/** Forwards the batch to api.inspection_sync (DB-owned, idempotent). The backend never decides outcomes itself. */
/** ONE place for the blocking rule. Pending product confirmation: every sync op with status rejected + reason validation_failed is BLOCKING: the client never retries it in a loop,
 *  never drops it, keeps it on the device and shows it. The DB gives an op on a cancelled schedule draft the shape rejected / validation_failed / errors[0] {op_failed, '23514'}
 *  (DE, local stack, not TEST) and the text inspection_cancelled does not reach the result, so the cause cannot be named; the Backend adds only `blocking: true`. */
export function isBlockingReject(r: { status?: string; reason?: string }): boolean {
  return r.status === 'rejected' && r.reason === 'validation_failed';
}

@Injectable()
export class InspectionSyncService {
  private readonly log = new Logger(InspectionSyncService.name);
  constructor(private readonly pg: PostgrestService) {}

  /**
   * BE-04 (Option A): Verifies that every `photoRefs` UUID on a finding references a real evidence record
   * owned by the same tenant and compatible with the inspection/finding context, using `api.evidence_get_status`
   * with the caller's access token. Rejects cross-tenant, non-existent, unauthorized, or rejected/infected evidence.
   */
  private async verifyFindingPhotoRefs(token: string, tenantId: string, pOps: Array<Record<string, unknown>>): Promise<void> {
    const verified = new Map<string, Record<string, unknown>>();
    for (const op of pOps) {
      if (op.op !== 'findings' || !Array.isArray(op.findings)) continue;
      const clientOpId = String(op.clientOpId ?? '');
      const inspectionId = String(op.inspectionId ?? '');
      for (const f of op.findings) {
        if (!f || typeof f !== 'object') continue;
        const finding = f as Record<string, unknown>;
        const findingId = typeof finding.id === 'string' ? finding.id : undefined;
        const refs = finding.photoRefs;
        if (!Array.isArray(refs) || refs.length === 0) continue;
        for (const rawRef of refs) {
          const evidenceId = String(rawRef);
          const normId = evidenceId.toLowerCase();
          let statusRec = verified.get(normId);
          if (!statusRec) {
            try {
              const res = await this.pg.rpc('evidence_get_status', { p_tenant_id: tenantId, p_evidence_id: evidenceId }, token);
              if (!res || typeof res !== 'object' || Array.isArray(res)) {
                throw new UnprocessableEntityException({ code: 'evidence_ref_invalid', clientOpId, findingId, evidenceId });
              }
              statusRec = res as Record<string, unknown>;
              verified.set(normId, statusRec);
            } catch (rawError) {
              const e = normalizePostgrestError(rawError);
              if (e instanceof HttpException) throw e;
              if (!(e instanceof PostgrestError)) throw e instanceof Error ? e : new Error('unknown_error');
              if (isLockTimeout(e)) throw new BusyException();
              if (e.message === 'evidence_not_found' || e.message === 'evidence_ref_invalid') {
                throw new UnprocessableEntityException({ code: 'evidence_ref_invalid', clientOpId, findingId, evidenceId });
              }
              if (e.code === '42501' || e.status === 401 || e.status === 403) {
                throw new ForbiddenException({ code: 'evidence_ownership_denied', clientOpId, findingId, evidenceId });
              }
              if (isDbTimeout(e)) throw new DatabaseTimeoutException(true);
              throw new BadGatewayException('database_error');
            }
          }

          const recTenant = typeof statusRec.tenantId === 'string'
            ? statusRec.tenantId
            : typeof statusRec.workspaceId === 'string'
              ? statusRec.workspaceId
              : typeof statusRec.tenant_id === 'string'
                ? statusRec.tenant_id
                : undefined;
          if (recTenant && recTenant.toLowerCase() !== tenantId.toLowerCase()) {
            throw new UnprocessableEntityException({
              code: 'evidence_ref_invalid',
              reason: 'tenant_mismatch',
              clientOpId,
              findingId,
              evidenceId,
            });
          }

          const status = typeof statusRec.status === 'string' ? statusRec.status : undefined;
          const scanState = typeof statusRec.scanState === 'string'
            ? statusRec.scanState
            : typeof statusRec.scan_state === 'string'
              ? statusRec.scan_state
              : undefined;
          if (status === 'rejected' || scanState === 'infected' || scanState === 'type_rejected') {
            throw new UnprocessableEntityException({
              code: 'evidence_ref_invalid',
              reason: 'evidence_rejected',
              clientOpId,
              findingId,
              evidenceId,
            });
          }

          const recInspectionId = typeof statusRec.inspectionId === 'string'
            ? statusRec.inspectionId
            : typeof statusRec.inspection_id === 'string'
              ? statusRec.inspection_id
              : undefined;
          if (recInspectionId && recInspectionId.toLowerCase() !== inspectionId.toLowerCase()) {
            throw new UnprocessableEntityException({
              code: 'evidence_ref_invalid',
              reason: 'context_mismatch',
              clientOpId,
              findingId,
              evidenceId,
            });
          }

          const linkedType = typeof statusRec.linkedType === 'string'
            ? statusRec.linkedType
            : typeof statusRec.linked_type === 'string'
              ? statusRec.linked_type
              : undefined;
          const linkedId = typeof statusRec.linkedId === 'string'
            ? statusRec.linkedId
            : typeof statusRec.linked_id === 'string'
              ? statusRec.linked_id
              : undefined;
          if (linkedType === 'inspection' && linkedId && linkedId.toLowerCase() !== inspectionId.toLowerCase()) {
            throw new UnprocessableEntityException({
              code: 'evidence_ref_invalid',
              reason: 'context_mismatch',
              clientOpId,
              findingId,
              evidenceId,
            });
          }
          if (linkedType === 'finding' && linkedId && findingId && linkedId.toLowerCase() !== findingId.toLowerCase()) {
            throw new UnprocessableEntityException({
              code: 'evidence_ref_invalid',
              reason: 'context_mismatch',
              clientOpId,
              findingId,
              evidenceId,
            });
          }
        }
      }
    }
  }

  async sync(token: string, dto: SyncBatchDto): Promise<{ results: SyncResult[] }> {
    const ids = new Set(dto.ops.map((o) => o.clientOpId));
    // Two ops with the same clientOpId in one batch cannot be told apart in the answer (results are matched by id): refuse the whole batch before any DB call.
    const seen = new Set<string>();
    for (const o of dto.ops) {
      const k = o.clientOpId.toLowerCase();
      if (seen.has(k)) throw new BadRequestException({ code: 'duplicate_client_op_id', clientOpId: o.clientOpId });
      seen.add(k);
    }
    const pOps = dto.ops.map((o) => toDbOp(dto.tenantId, o));
    if (Buffer.byteLength(JSON.stringify(pOps), 'utf8') > SYNC_MAX_BYTES) throw new PayloadTooLargeException({ code: 'payload_too_large' });
    await this.verifyFindingPhotoRefs(token, dto.tenantId, pOps);
    let raw: unknown;
    try {
      raw = await this.pg.rpc('inspection_sync', { p_ops: pOps }, token);
    } catch (rawError) {
      const e = normalizePostgrestError(rawError);
      if (e instanceof HttpException) throw e;
      if (!(e instanceof PostgrestError)) throw e instanceof Error ? e : new Error('unknown_error');
      if (isLockTimeout(e)) throw new BusyException();
      // DB 073 draft: the log cap (SY001, message sync_log_cap_reached) fails the whole call. PostgREST reports an unknown SQLSTATE as 400, so match on code and message, not on the status. Retry later, never a blocked entry.
      if (e.code === 'SY001' && e.message === 'sync_log_cap_reached') throw new SyncCapException();
      // The DB's own size refusal (22023, message payload_too_large) is the client's to fix: 413. Other 22023 (ops_not_an_array, too_many_ops) are OUR bugs: log, 502.
      if (e.code === '22023') {
        if (e.message === 'payload_too_large') throw new PayloadTooLargeException({ code: 'payload_too_large' });
        this.log.error('inspection_sync code=22023'); // code only: never the DB message
      }
      if (e.code === 'P0409' || e.code === '40001' || e.message === 'inspection_review_stale') {
        throw new ConflictException({ code: 'inspection_revision_conflict' });
      }
      if (e.code === '42501' || e.status === 401 || e.status === 403) {
        throw new ForbiddenException({ code: 'forbidden' });
      }
      if (isDbTimeout(e)) throw new DatabaseTimeoutException(true);
      throw new BadGatewayException('database_error');
    }
    // The DB answers {results:[...]}; a bare array is accepted too.
    const results = (raw as { results?: unknown } | null)?.results;
    const rows = Array.isArray(results) ? (results as SyncResult[]) : Array.isArray(raw) ? (raw as SyncResult[]) : [];
    // Every submitted op must get exactly one answer, in request order; anything missing is reported rejected, never assumed applied.
    // Keys are lowercase: the DB returns uuid text in lowercase, the client may have sent upper case. The result goes back with the spelling the client sent.
    const lowerIds = new Set([...ids].map((x) => x.toLowerCase()));
    const byId = new Map(rows.filter((r) => typeof r.clientOpId === 'string' && lowerIds.has(r.clientOpId.toLowerCase())).map((r) => [r.clientOpId.toLowerCase(), r]));
    return {
      results: dto.ops.map((o, idx) => {
        // The DB answers an op with a malformed uuid WITHOUT clientOpId. The Backend refuses bad uuids first (400), so this should not happen; if it does,
        // a row without clientOpId at the same position (same count of rows as ops) is taken as this op's answer and gets its clientOpId.
        const byPos = rows.length === dto.ops.length && rows[idx] && !rows[idx].clientOpId ? { ...rows[idx], clientOpId: o.clientOpId } : undefined;
        const hit = byId.get(o.clientOpId.toLowerCase());
        const r = hit ? { ...hit, clientOpId: o.clientOpId } : byPos;
        if (!r) return { clientOpId: o.clientOpId, status: 'rejected' as const, reason: 'server_no_result' };
        if (r.status === 'rejected' && r.reason && !REASONS.has(r.reason) && !SAFE_REASON.test(r.reason)) return { ...r, reason: 'server_conflict' };
        return isBlockingReject(r) ? { ...r, blocking: true } : r;
      }),
    };
  }
}
