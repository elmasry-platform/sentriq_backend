import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsISO8601, IsObject, IsOptional, IsUUID, ValidateNested } from 'class-validator';

export const SYNC_OP_TYPES = ['start', 'answers', 'attach_evidence', 'findings', 'submit'] as const;
export const MAX_SYNC_OPS = 100;

export class SyncOpDto {
  /** Client-generated, stable across retries. Same id + same payload = same result, never a duplicate. */
  @IsUUID() clientOpId!: string;
  @IsIn(SYNC_OP_TYPES as unknown as string[]) type!: (typeof SYNC_OP_TYPES)[number];
  /** Client-generated inspection id. */
  @IsUUID() inspectionId!: string;
  @IsObject() payload!: Record<string, unknown>;
  @IsOptional() @IsObject() clientMeta?: Record<string, unknown>;
  /** Device clock (ISO 8601) when the op was sent. Forwarded as is; the DB strips it before computing the payload hash, so a retry with a new value is still the same op. */
  @IsOptional() @IsISO8601({ strict: true }) deviceNowAtSend?: string;
}
export class SyncBatchDto {
  @IsUUID() tenantId!: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(MAX_SYNC_OPS) @ValidateNested({ each: true }) @Type(() => SyncOpDto)
  ops!: SyncOpDto[];
}
