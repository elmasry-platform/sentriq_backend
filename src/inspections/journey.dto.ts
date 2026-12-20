import { AsciiInt } from '../common/ascii-digits';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsObject, IsOptional, IsString, IsUUID, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';

export const INSPECTION_STATUSES = ['queued', 'in_progress', 'completed'] as const;
export const FINDING_SEVERITIES = ['critical', 'high', 'medium', 'low'] as const;
export const MAX_RESPONSES = 500;

/** POST /v1/inspections (CONTRACT §5.2): start from a published form at a site in the caller's scope. */
export class StartInspectionDto {
  @IsUUID() formId!: string;
  @IsUUID() siteId!: string;
  @IsOptional() @IsString() @MaxLength(200) facilityArea?: string;
  @IsOptional() @IsUUID() inspectorId?: string;
  @IsOptional() @IsString() @MaxLength(300) titleEn?: string;
  @IsOptional() @IsString() @MaxLength(300) titleAr?: string;
}

/** One answer, exactly as the runner keeps it (SPEC S17). The server snapshots the form text, so these fields are
 *  carried but the server's snapshot wins on a later form revision. */
export class InspectionResponseDto {
  @IsString() @MinLength(1) @MaxLength(100) questionId!: string;
  @IsOptional() @IsString() @MaxLength(100) questionCode?: string;
  @IsOptional() @IsString() @MaxLength(300) sectionTitleEn?: string;
  @IsOptional() @IsString() @MaxLength(300) sectionTitleAr?: string;
  @IsOptional() @IsString() @MaxLength(1000) promptEn?: string;
  @IsOptional() @IsString() @MaxLength(1000) promptAr?: string;
  @IsOptional() @IsString() @MaxLength(4000) value?: string;
  @IsOptional() @IsBoolean() flagged?: boolean;
  @IsOptional() @IsString() @MaxLength(2000) flagNote?: string;
  @IsOptional() @IsIn([...FINDING_SEVERITIES]) suggestedSeverity?: (typeof FINDING_SEVERITIES)[number];
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsObject({ each: true }) evidence?: Array<Record<string, unknown>>;
}

export class SaveResponsesDto {
  @IsArray() @ArrayMaxSize(MAX_RESPONSES) @ValidateNested({ each: true }) @Type(() => InspectionResponseDto)
  responses!: InspectionResponseDto[];
  @AsciiInt() @IsInt() @Min(1) revision!: number;
}

export class SubmitInspectionDto extends SaveResponsesDto {}
