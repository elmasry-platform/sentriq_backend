import { isUUID } from 'class-validator';
import { BadGatewayException, PayloadTooLargeException, BadRequestException, ConflictException, ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { PostgrestError, PostgrestService, BusyException, DatabaseTimeoutException, SyncCapException, isDbTimeout, isLockTimeout } from '../supabase/postgrest.service';
import { SyncBatchDto, SyncOpDto } from './dto';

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
  if (kind === 'submit' && flat.reply !== undefined && (typeof flat.reply !== 'string' || flat.reply.length > MAX_REPLY_LENGTH)) {
    throw new BadRequestException({ code: 'reply_invalid', clientOpId: o.clientOpId });
  }
  // payload.siteId and payload.templateId are not covered by the DTO validators: same uuid check here, a clear 400 for the batch instead of the DB's op_failed.
  if (kind === 'start') {
    for (const f of ['siteId', 'templateId']) {
      if (flat[f] !== undefined && (typeof flat[f] !== 'string' || !isUUID(flat[f] as string))) throw new BadRequestException({ code: 'invalid_uuid', field: f, clientOpId: o.clientOpId });
    }
    // Title Guard at the flatten step, same length rules as the DB guard v3: the effective title (top-level field wins over
    // payload.title) must be a JSON string, and a string with visible characters must be at most 300 chars after
    // trimming spaces (the DB btrim before counting). Absent and null mean "no title sent" and keep the template-title
    // fallback. A title that is present but has no visible character (empty string, spaces, tabs, line breaks, no-break
    // space) is refused with reason blank, never replaced by the template title. The DTO top-level field still measures
    // the raw string (MaxLength 300), one case tighter than the DB.
    const t = flat.title;
    if (t !== undefined && t !== null) {
      if (typeof t !== 'string' || t.replace(/^ +| +$/g, '').length > 300) {
        throw new BadRequestException({ code: 'title_invalid', field: 'title', clientOpId: o.clientOpId });
      }
      if (/^\s*$/.test(t)) throw new BadRequestException({ code: 'title_invalid', field: 'title', reason: 'blank', clientOpId: o.clientOpId });
    }
  }
  const out: Record<string, unknown> = {};
  for (const k of OP_KEYS[kind] ?? []) {
    let v = flat[k];
    if (v === undefined) continue;
    if (k === 'answers' && Array.isArray(v)) v = v.map((i) => pick(i, ANSWER_KEYS));
    if (k === 'findings' && Array.isArray(v)) v = v.map((i) => pick(i, FINDING_KEYS));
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
    let raw: unknown;
    try {
      raw = await this.pg.rpc('inspection_sync', { p_ops: pOps }, token);
    } catch (e) {
      if (isLockTimeout(e)) throw new BusyException();
      // DB 073 draft: the log cap (SY001, message sync_log_cap_reached) fails the whole call. PostgREST reports an unknown SQLSTATE as 400, so match on code and message, not on the status. Retry later, never a blocked entry.
      if (e instanceof PostgrestError && e.code === 'SY001' && e.message === 'sync_log_cap_reached') throw new SyncCapException();
      // The DB's own size refusal (22023, message payload_too_large) is the client's to fix: 413. Other 22023 (ops_not_an_array, too_many_ops) are OUR bugs: log, 502.
      if (e instanceof PostgrestError && e.code === '22023') {
        if (e.message === 'payload_too_large') throw new PayloadTooLargeException({ code: 'payload_too_large' });
        this.log.error('inspection_sync code=22023'); // code only: never the DB message
      }
      if (e instanceof PostgrestError && (e.code === 'P0409' || e.code === '40001' || e.message === 'inspection_review_stale')) {
        throw new ConflictException({ code: 'inspection_revision_conflict' });
      }
      if (e instanceof PostgrestError && (e.code === '42501' || e.status === 401 || e.status === 403)) {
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
