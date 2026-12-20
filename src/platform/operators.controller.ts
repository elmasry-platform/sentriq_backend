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

  /** `:operator` is the operator id or the operator's email (URL-encoded); the database resolves the address. */
  @Patch('operators/:operator/status')
  @RequirePlatformOperator('write')
  operatorStatus(@Req() r: AuthenticatedRequest, @Param('operator') operator: string, @Body() d: OperatorStatusDto) {
    return this.s.setOperatorStatus(tok(r), operator, d);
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

  /**
   * The acceptance link the operator hands the invitee. Nothing here sends email, and the token is stored only as a
   * hash, so this is the one way a pending invitation becomes usable: it mints a fresh token for that invitation and
   * returns it. The previous link stops working, and the expiry is the invitation's own - it is never extended here.
   */
  @Post('invitations/:id/link')
  @HttpCode(200)
  @RequirePlatformOperator('write')
  invitationLink(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.s.invitationLink(tok(r), id);
  }

  /** `:invitation` is the invitation id or the recipient's email (URL-encoded, with `companyId` in the body). */
  @Patch('invitations/:invitation')
  @RequirePlatformOperator('write')
  setStatus(@Req() r: AuthenticatedRequest, @Param('invitation') invitation: string, @Body() d: PlatformInvitationStatusDto) {
    return this.s.setInvitationStatus(tok(r), invitation, d);
  }
}
