import { AsciiInt } from '../common/ascii-digits';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, MaxLength, Min } from 'class-validator';

/** POST /v1/evidence/intents -> api.evidence_create_intent(p_tenant_id, p_linked_type, p_linked_id, p_file_name, p_mime_type, p_size_bytes, p_original_sha256, p_supersedes, p_client_request_id) (DB 068, migration text). */
export const EVIDENCE_LINKED_TYPES = ['inspection', 'finding', 'action', 'follow_up'] as const;
export class EvidenceIntentDto {
  @IsUUID() tenantId!: string;
  /** REQUIRED, client-generated (offline retry idempotency); the same id on retry returns the same row (DB: p_client_request_id). The DB refuses a reused id with different content (evidence_request_id_reused). */
  @IsUUID() clientEvidenceId!: string;
  @IsIn(EVIDENCE_LINKED_TYPES as unknown as string[]) linkedType!: (typeof EVIDENCE_LINKED_TYPES)[number];
  @IsUUID() linkedId!: string;
  @IsString() @MaxLength(255) fileName!: string;
  @IsString() @MaxLength(100) mimeType!: string;
  @AsciiInt() @IsInt() @Min(1) bytes!: number;
  /** Hash of the original before client-side compression (kept for provenance). */
  @IsOptional() @Matches(/^[a-f0-9]{64}$/) originalSha256?: string;
  /** The evidence row this one replaces (DB checks it at confirm: evidence_supersede_invalid). */
  @IsOptional() @IsUUID() supersedes?: string;
}
/** POST /v1/evidence/:id/confirm -> api.evidence_confirm(p_tenant_id, p_evidence_id, p_sha256). The hash is the uploader's repeat of the stored object's sha256. */
export class EvidenceConfirmDto {
  @IsUUID() tenantId!: string;
  @Matches(/^[a-f0-9]{64}$/) sha256!: string;
}
/** POST /v1/evidence/:id/discard (DB 068 api.evidence_discard). Spec only until 068 is applied and verified. */
/** GET /v1/evidence/:id/download?tenantId= (DB 068: api.evidence_get_download(p_tenant_id, p_evidence_id)). */
export class EvidenceDownloadQuery { @IsUUID() tenantId!: string; }
export class EvidenceDiscardDto {
  @IsUUID() tenantId!: string;
}
