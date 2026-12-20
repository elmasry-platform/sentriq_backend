import { AsciiInt } from '../common/ascii-digits';
import { Transform } from 'class-transformer';
import { ArrayMaxSize, ArrayUnique, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from 'class-validator';

export const INSPECTION_STATUSES = ['draft', 'submitted', 'in_review', 'returned', 'approved'] as const;
export const MAX_LIST_LIMIT = 200;
export const DEFAULT_LIST_LIMIT = 50;

/** GET /v1/inspections. No review queue exists in the DB: a reviewer's queue is status=submitted,in_review (RLS limits rows to the stage the user holds). */
export class ListInspectionsQuery {
  @IsUUID() tenantId!: string;
  @IsOptional() @IsUUID() siteId?: string;
  /** Comma separated, e.g. status=submitted,in_review. */
  @IsOptional() @Transform(({ value }) => (typeof value === 'string' ? value.split(',').filter(Boolean) : value))
  @IsArray() @ArrayMaxSize(INSPECTION_STATUSES.length) @ArrayUnique() @IsIn(INSPECTION_STATUSES as unknown as string[], { each: true }) status?: string[];
  /** mine=true keeps only inspections assigned to the caller: inspectorMembershipId = the caller's own membership id, read from api.v_memberships with the verified user id from the token (never from the request). */
  @IsOptional() @Transform(({ value }) => (value === 'true' ? true : value === 'false' ? false : value)) @IsBoolean() mine?: boolean;
  /** The register's search box (CONTRACT §5.2): matches the inspection title, its code, the inspector or the site, like the actions register. */
  @IsOptional() @IsString() @MaxLength(200) q?: string;
  /** Keyset paging: the X-Next-Cursor value of the previous page. Not combined with offset. */
  @IsOptional() @IsString() @MaxLength(400) @Matches(/^[A-Za-z0-9_-]+$/) cursor?: string;
  @IsOptional() @AsciiInt() @IsInt() @Min(1) @Max(MAX_LIST_LIMIT) limit?: number;
  @IsOptional() @AsciiInt() @IsInt() @Min(0) @Max(100000) offset?: number;
}

/** GET /v1/inspections/review-queue (reads api.v_review_queue, DB 070, local draft: NOT on TEST). */
export class ReviewQueueQuery {
  @IsUUID() tenantId!: string;
  @IsOptional() @IsUUID() siteId?: string;
  /** assignedToMe=true keeps only rows where the reader holds the review key. */
  @IsOptional() @Transform(({ value }) => (value === 'true' ? true : value === 'false' ? false : value)) @IsBoolean() assignedToMe?: boolean;
  /** Keyset paging: the X-Next-Cursor value of the previous page. Not combined with offset. */
  @IsOptional() @IsString() @MaxLength(400) @Matches(/^[A-Za-z0-9_-]+$/) cursor?: string;
  @IsOptional() @AsciiInt() @IsInt() @Min(1) @Max(MAX_LIST_LIMIT) limit?: number;
  @IsOptional() @AsciiInt() @IsInt() @Min(0) @Max(100000) offset?: number;
}
