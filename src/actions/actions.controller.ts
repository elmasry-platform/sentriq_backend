import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Req, UseFilters, UseGuards } from '@nestjs/common';
import { ApiErrorFilter } from '../common/api-error';
import { AuthenticatedRequest, SupabaseAuthGuard } from '../identity/supabase-auth.guard';
import { ActionCommentDto, ActionTransitionDto, CreateActionDto, ListActionsQuery, UpdateActionDto } from './dto';
import { ActionsService } from './actions.service';

const tok = (r: AuthenticatedRequest) => r.accessToken as string;

/** Corrective actions: the list, one action, its history, and the three moves (create, update, comment). */
@Controller('v1/actions')
@UseGuards(SupabaseAuthGuard)
@UseFilters(ApiErrorFilter)
export class ActionsController {
  constructor(private readonly s: ActionsService) {}

  @Get()
  list(@Req() r: AuthenticatedRequest, @Query() q: ListActionsQuery) {
    return this.s.list(tok(r), q, r.authUser?.id);
  }

  @Get(':id')
  get(
    @Req() r: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('tenantId', new ParseUUIDPipe()) tenantId: string,
  ) {
    return this.s.get(tok(r), tenantId, id);
  }

  @Get(':id/updates')
  updates(
    @Req() r: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('tenantId', new ParseUUIDPipe()) tenantId: string,
  ) {
    return this.s.updates(tok(r), tenantId, id);
  }

  @Post() @HttpCode(201)
  create(@Req() r: AuthenticatedRequest, @Body() d: CreateActionDto) {
    return this.s.create(tok(r), d);
  }

  /** CONTRACT §5.4: one lifecycle move. The database's api.hse_action_transition decides who may make it. */
  @Post(':id/transitions') @HttpCode(200)
  transition(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() d: ActionTransitionDto) {
    return this.s.transition(tok(r), id, d);
  }

  @Patch(':id') @HttpCode(200)
  update(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() d: UpdateActionDto) {
    return this.s.update(tok(r), id, d);
  }

  @Post(':id/comments') @HttpCode(201)
  comment(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() d: ActionCommentDto) {
    return this.s.comment(tok(r), id, d);
  }
}
