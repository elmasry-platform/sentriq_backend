import { Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsDefined, IsIn, IsInt, IsObject, IsOptional, IsString, IsUUID, Length, Matches, Max, MaxLength, Min, ValidateIf, ValidateNested,
} from 'class-validator';

export const SYNC_OP_TYPES = ['start', 'answers', 'attach_evidence', 'findings', 'submit'] as const;
export const MAX_SYNC_OPS = 100;
export const FINDING_PRIORITIES = ['low', 'medium', 'high', 'critical'] as const;
export const MAX_FINDING_PHOTO_REFS = 10;
/** DB limit per findings op: 100 findings and 100 removals. */
export const MAX_FINDINGS_PER_OP = 100;

/** ISO 8601 date-time WITH a zone (Z or +hh:mm / -hh:mm). Epoch numbers and zone-less strings are refused: the DB would silently ignore them (clock note lost). */
export const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;

export class FindingDto {
  @IsUUID() id!: string;
  @IsOptional() @IsString() questionId?: string;
  @IsString() @Length(1, 200) title!: string;
  @IsOptional() @IsString() @MaxLength(4000) description?: string;
  @IsIn(FINDING_PRIORITIES as unknown as string[]) priority!: (typeof FINDING_PRIORITIES)[number];
  /** Option A (BE-04): photoRefs must be valid UUIDs referencing real evidence records in the same tenant and inspection/finding context. */
  @IsOptional() @IsArray() @ArrayMaxSize(MAX_FINDING_PHOTO_REFS) @IsUUID('all', { each: true }) photoRefs?: string[];
}

export class SyncOpDto {
  /** Client-generated, stable across retries. Same id + same payload = same result, never a duplicate. */
  @IsUUID() clientOpId!: string;
  /** Op kind. DB 067 names it `op`; `type` is the older name. Send exactly one of them. */
  @ValidateIf((o: SyncOpDto) => o.op === undefined) @IsIn(SYNC_OP_TYPES as unknown as string[]) type?: (typeof SYNC_OP_TYPES)[number];
  @ValidateIf((o: SyncOpDto) => o.type === undefined) @IsIn(SYNC_OP_TYPES as unknown as string[]) op?: (typeof SYNC_OP_TYPES)[number];
  /** Client-generated inspection id. */
  @IsUUID() inspectionId!: string;
  /** Generic payload for start/answers/attach_evidence/submit. The findings op carries its fields on the op itself.
   *  OPTIONAL: the op's fields may be sent flat instead (DE's start-op doc lists templateId, siteId and title on the op with
   *  no payload, and toDbOp merges `payload ?? {}` under the flat keys), so an absent payload is valid.
   *  A payload that IS present on a non-findings op must still be an object: string, array, number, boolean or null is refused. */
  @ValidateIf((o: SyncOpDto) => (o.op ?? o.type) !== 'findings' && o.payload !== undefined) @IsObject() payload?: Record<string, unknown>;
  @IsOptional() @IsObject() clientMeta?: Record<string, unknown>;
  /** Device clock (ISO 8601 WITH Z or offset) when the op was sent. Forwarded as is; the DB strips it before computing the payload hash. */
  @IsOptional() @Matches(ISO_WITH_OFFSET, { message: 'deviceNowAtSend must be ISO 8601 with Z or an offset' }) deviceNowAtSend?: string;

  // start / answers ops (DB 061), flat
  @IsOptional() @IsUUID() templateId?: string;
  @IsOptional() @IsUUID() siteId?: string;
  /** Start-op title. No type or length check here: one shared rule (must be a string, normalize, then 1..300 code points) lives in toDbOp for this field and payload.title, so a bad value gets the same 400 title_invalid at both locations. */
  @IsOptional() title?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(2000) @IsObject({ each: true }) answers?: Array<Record<string, unknown>>;

  // findings op (DB 067)
  @IsOptional() @IsUUID() tenantId?: string;
  @IsOptional() @IsInt() @Min(0) @Max(2147483647) expectedRevision?: number;
  @ValidateIf((o: SyncOpDto) => (o.op ?? o.type) === 'findings' || o.findings !== undefined)
  @IsDefined() @IsArray() @ArrayMaxSize(MAX_FINDINGS_PER_OP) @ValidateNested({ each: true }) @Type(() => FindingDto) findings?: FindingDto[];
  @IsOptional() @IsArray() @ArrayMaxSize(MAX_FINDINGS_PER_OP) @IsUUID('all', { each: true }) removeFindingIds?: string[];
  @IsOptional() @IsArray() @IsString({ each: true }) confirmHiddenQuestionIds?: string[];
}

export class SyncBatchDto {
  @IsUUID() tenantId!: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(MAX_SYNC_OPS) @ValidateNested({ each: true }) @Type(() => SyncOpDto)
  ops!: SyncOpDto[];
}
