import { AsciiInt } from '../common/ascii-digits';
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
  @AsciiInt() @IsInt() @Min(1) expectedRevision!: number;
}
export class SubmitFormDto {
  @AsciiInt() @IsInt() @Min(1) expectedRevision!: number;
  @IsString() @MaxLength(2000) changeNote!: string;
}
export class ApproveFormDto {
  @AsciiInt() @IsInt() @Min(1) expectedRevision!: number;
}
export class ReturnFormDto {
  @AsciiInt() @IsInt() @Min(1) expectedRevision!: number;
  @IsString() @MaxLength(2000) reason!: string;
}
export class StatusFormDto {
  @AsciiInt() @IsInt() @Min(1) expectedRevision!: number;
  /** `retired` retires a published template. `published` un-retires a retired one back to Published on the SAME version row (DB 077 draft, not on TEST; the DB refuses it from any other state).
   *  `archived` is not accepted from the API (existing archived templates are untouched). `draft` is no longer accepted: it was the old un-retire target, and 077 removes retired to draft. */
  @IsIn(['retired', 'published']) status!: 'retired' | 'published';
  /** Mandatory (DB 059 fixup 2) when retiring; not needed to un-retire (077: the reason rule is for retired/archived). */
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
  @IsOptional() @AsciiInt() @IsInt() @Min(1) @Max(200) limit?: number;
  @IsOptional() @AsciiInt() @IsInt() @Min(0) @Max(100000) offset?: number;
}
