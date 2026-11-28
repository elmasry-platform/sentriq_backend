import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayUnique, IsArray, IsIn, IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';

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
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(MAX_LIST_LIMIT) limit?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(100000) offset?: number;
}
