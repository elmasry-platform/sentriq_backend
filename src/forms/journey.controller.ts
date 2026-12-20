import { AsciiInt } from '../common/ascii-digits';
import { Body, Controller, HttpCode, Param, ParseUUIDPipe, Post, Req, UseFilters, UseGuards } from '@nestjs/common';
import { IsInt, Min } from 'class-validator';
import { ApiErrorFilter } from '../common/api-error';
import { CapabilityGuard, RequireCapability } from '../common/capability.guard';
import { tenantIdOf } from '../common/tenant';
import { AuthenticatedRequest, SupabaseAuthGuard } from '../identity/supabase-auth.guard';
import { FromTemplateDto } from '../library/dto';
import { FormJourneyService } from './journey.service';

export class PublishFormDto {
  @AsciiInt() @IsInt() @Min(1) revision!: number;
}

/** CONTRACT.md §5.1: copy-from-template and the single-call publish. Publish needs publish_forms, never manage_forms alone. */
@Controller('v1/forms')
@UseGuards(SupabaseAuthGuard, CapabilityGuard)
@UseFilters(ApiErrorFilter)
export class FormJourneyController {
  constructor(private readonly s: FormJourneyService) {}

  @Post('from-template')
  @HttpCode(201)
  @RequireCapability('manage_forms', 'write')
  fromTemplate(@Req() r: AuthenticatedRequest, @Body() d: FromTemplateDto) {
    return this.s.fromTemplate(r.accessToken as string, tenantIdOf(r), d);
  }

  @Post(':id/publish')
  @HttpCode(200)
  @RequireCapability('publish_forms', 'write')
  publish(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() d: PublishFormDto) {
    return this.s.publish(r.accessToken as string, id, d.revision);
  }
}
