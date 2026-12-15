import { Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Req, UseFilters, UseGuards } from '@nestjs/common';
import { ApiErrorFilter } from '../common/api-error';
import { CapabilityGuard, RequirePlatformOperator } from '../common/capability.guard';
import { AuthenticatedRequest, SupabaseAuthGuard } from '../identity/supabase-auth.guard';
import { AddOperatorDto, IssueInvitationDto, ListInvitationsQuery, OperatorStatusDto, PlatformInvitationStatusDto } from './dto';
import { requireIdempotencyKey } from './companies.service';
import { PlatformOperatorsService } from './operators.service';

const tok = (r: AuthenticatedRequest) => r.accessToken as string;

/** CONTRACT.md §3.2. The subowner restriction is the database's `owner_only` refusal, never a hidden control. */
@Controller('v1/platform')
@UseGuards(SupabaseAuthGuard, CapabilityGuard)
@UseFilters(ApiErrorFilter)
export class PlatformOperatorsController {
  constructor(private readonly s: PlatformOperatorsService) {}

  @Get('operators')
  @RequirePlatformOperator('read')
  operators(@Req() r: AuthenticatedRequest) {
    return this.s.listOperators(tok(r)).then((items) => ({ items }));
  }

  @Post('operators')
  @HttpCode(201)
  @RequirePlatformOperator('write')
  addOperator(@Req() r: AuthenticatedRequest, @Body() d: AddOperatorDto) {
    return this.s.addOperator(tok(r), d);
  }

  @Patch('operators/:id/status')
  @RequirePlatformOperator('write')
  operatorStatus(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() d: OperatorStatusDto) {
    return this.s.setOperatorStatus(tok(r), id, d);
  }

  @Get('invitations')
  @RequirePlatformOperator('read')
  invitations(@Req() r: AuthenticatedRequest, @Query() q: ListInvitationsQuery) {
    return this.s.listInvitations(tok(r), q).then((items) => ({ items }));
  }

  @Post('invitations')
  @HttpCode(201)
  @RequirePlatformOperator('write')
  issue(@Req() r: AuthenticatedRequest, @Body() d: IssueInvitationDto, @Headers('idempotency-key') key?: string) {
    return this.s.issueInvitation(tok(r), d, requireIdempotencyKey(key));
  }

  @Patch('invitations/:id')
  @RequirePlatformOperator('write')
  setStatus(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() d: PlatformInvitationStatusDto) {
    return this.s.setInvitationStatus(tok(r), id, d);
  }
}
