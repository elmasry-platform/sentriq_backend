import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

/** SPEC S10: the four template categories the library ships. */
export const TEMPLATE_CATEGORIES = ['equipment', 'storage', 'chemical', 'contractor'] as const;

export class ListTemplatesQuery {
  @IsOptional() @IsIn([...TEMPLATE_CATEGORIES]) category?: (typeof TEMPLATE_CATEGORIES)[number];
}

/** POST /v1/forms/from-template: the copy is a new draft at revision 1; the source template is untouched. */
export class FromTemplateDto {
  @IsString() templateId!: string;
  @IsOptional() @IsString() @MaxLength(200) titleEn?: string;
  @IsOptional() @IsString() @MaxLength(200) titleAr?: string;
}
