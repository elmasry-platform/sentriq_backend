import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req, UseFilters, UseGuards } from '@nestjs/common';
import { ApiErrorFilter } from '../common/api-error';
import { CapabilityGuard, RequireCapability } from '../common/capability.guard';
import { tenantIdOf } from '../common/tenant';
import { AuthenticatedRequest, SupabaseAuthGuard } from '../identity/supabase-auth.guard';
import { CreateOrgUnitDto, CreatePersonDto, ListOrgUnitsQuery, ListPeopleQuery, OrgUnitSitesDto, PersonStatusDto, UpdateOrgUnitDto } from './dto';
import { OrgUnitsService } from './org-units.service';
import { PeopleService } from './people.service';

const tok = (r: AuthenticatedRequest) => r.accessToken as string;
const tenant = (r: AuthenticatedRequest) => tenantIdOf(r);

/** CONTRACT.md §4.1: organizational units and their explicit site links. */
@Controller('v1/org-units')
@UseGuards(SupabaseAuthGuard, CapabilityGuard)
@UseFilters(ApiErrorFilter)
export class OrgUnitsController {
  constructor(private readonly s: OrgUnitsService) {}

  @Get()
  list(@Req() r: AuthenticatedRequest, @Query() q: ListOrgUnitsQuery) {
    return this.s.list(tok(r), tenant(r), q);
  }

  @Post()
  @HttpCode(201)
  @RequireCapability('manage_structure', 'write')
  create(@Req() r: AuthenticatedRequest, @Body() d: CreateOrgUnitDto) {
    return this.s.create(tok(r), tenant(r), d);
  }

  @Patch(':id')
  @RequireCapability('manage_structure', 'write')
  update(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() d: UpdateOrgUnitDto) {
    return this.s.update(tok(r), tenant(r), id, d);
  }

  @Put(':id/sites')
  @RequireCapability('manage_structure', 'write')
  setSites(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() d: OrgUnitSitesDto) {
    return this.s.setSites(tok(r), tenant(r), id, d);
  }
}

/** CONTRACT.md §4.2: the workforce directory. Adding a person needs membership; activate/suspend is manage_user_lifecycle. */
@Controller('v1/people')
@UseGuards(SupabaseAuthGuard, CapabilityGuard)
@UseFilters(ApiErrorFilter)
export class PeopleController {
  constructor(private readonly s: PeopleService) {}

  @Get()
  list(@Req() r: AuthenticatedRequest, @Query() q: ListPeopleQuery) {
    return this.s.list(tok(r), tenant(r), q);
  }

  @Get(':id')
  get(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.s.get(tok(r), tenant(r), id);
  }

  @Post()
  @HttpCode(201)
  create(@Req() r: AuthenticatedRequest, @Body() d: CreatePersonDto) {
    return this.s.create(tok(r), tenant(r), d);
  }

  @Patch(':id/status')
  @RequireCapability('manage_user_lifecycle', 'write')
  status(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() d: PersonStatusDto) {
    return this.s.setStatus(tok(r), tenant(r), id, d);
  }
}
