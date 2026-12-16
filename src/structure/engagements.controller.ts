import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Req, UseFilters, UseGuards } from '@nestjs/common';
import { ApiErrorFilter } from '../common/api-error';
import { CapabilityGuard, RequireCapability } from '../common/capability.guard';
import { tenantIdOf } from '../common/tenant';
import { AuthenticatedRequest, SupabaseAuthGuard } from '../identity/supabase-auth.guard';
import { CreateEngagementDto, ListEngagementsQuery, SupervisorNoteDto, UpdateEngagementDto } from './dto';
import { EngagementsService } from './engagements.service';

const tok = (r: AuthenticatedRequest) => r.accessToken as string;
const tenant = (r: AuthenticatedRequest) => tenantIdOf(r);

/**
 * CONTRACT.md §4.2. Notes are the one write a supervisor may make: the route declares no manage_structure key and the
 * database decides through the engagement's own supervisor scope, refusing with notes_only_scope_required.
 */
@Controller('v1/engagements')
@UseGuards(SupabaseAuthGuard, CapabilityGuard)
@UseFilters(ApiErrorFilter)
export class EngagementsController {
  constructor(private readonly s: EngagementsService) {}

  @Get()
  list(@Req() r: AuthenticatedRequest, @Query() q: ListEngagementsQuery) {
    return this.s.list(tok(r), tenant(r), q);
  }

  @Get(':id/notes')
  notes(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.s.notes(tok(r), tenant(r), id);
  }

  @Post()
  @HttpCode(201)
  @RequireCapability('manage_structure', 'write')
  create(@Req() r: AuthenticatedRequest, @Body() d: CreateEngagementDto) {
    return this.s.create(tok(r), tenant(r), d);
  }

  @Patch(':id')
  @RequireCapability('manage_structure', 'write')
  update(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() d: UpdateEngagementDto) {
    return this.s.update(tok(r), tenant(r), id, d);
  }

  @Post(':id/notes')
  @HttpCode(201)
  addNote(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() d: SupervisorNoteDto) {
    return this.s.addNote(tok(r), tenant(r), id, d);
  }
}
