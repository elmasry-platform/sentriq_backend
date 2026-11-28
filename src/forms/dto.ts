import { Type } from 'class-transformer';
import { IsArray, IsIn, IsInt, IsObject, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';

export class FormBodyDto {
  @IsObject() title!: Record<string, string>;
  @IsString() @MaxLength(100) category!: string;
  @IsObject() definition!: Record<string, unknown>;
  @IsOptional() @IsArray() @IsString({ each: true }) languages?: string[];
}
export class CreateFormDto extends FormBodyDto {
  @IsUUID() tenantId!: string;
}
export class SaveFormDto extends FormBodyDto {
  @Type(() => Number) @IsInt() @Min(1) expectedRevision!: number;
}
export class SubmitFormDto {
  @Type(() => Number) @IsInt() @Min(1) expectedRevision!: number;
  @IsString() @MaxLength(2000) changeNote!: string;
}
export class ApproveFormDto {
  @Type(() => Number) @IsInt() @Min(1) expectedRevision!: number;
}
export class ReturnFormDto {
  @Type(() => Number) @IsInt() @Min(1) expectedRevision!: number;
  @IsString() @MaxLength(2000) reason!: string;
}
export class StatusFormDto {
  @Type(() => Number) @IsInt() @Min(1) expectedRevision!: number;
  /** Retire replaces Archive (Mohamed, Nov 28): `archived` is no longer accepted from the API. The DB function still knows it; existing archived templates are untouched. */
  @IsIn(['retired', 'draft']) status!: 'retired' | 'draft';
  /** Mandatory (DB 059 fixup 2) when retiring or archiving. */
  @IsOptional() @IsString() @MaxLength(2000) reason?: string;
}
export class CloneFormDto {
  @IsOptional() @IsObject() title?: Record<string, string>;
}
export class ValidateFormDto {
  @IsUUID() tenantId!: string;
  @IsObject() title!: Record<string, string>;
  @IsOptional() @IsArray() @IsString({ each: true }) languages?: string[];
  @IsObject() definition!: Record<string, unknown>;
}

/** GET /v1/forms: same paging style as the other lists. Default and maximum 200 (the old fixed limit); over the maximum is 400, not clamped. */
export class ListFormsQuery {
  @IsUUID() tenantId!: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(100000) offset?: number;
}
