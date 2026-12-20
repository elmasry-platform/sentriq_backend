import { Controller, Get, Param, ParseUUIDPipe, Query, Req, UseFilters, UseGuards } from '@nestjs/common';
import { ApiErrorFilter } from '../common/api-error';
import { AuthenticatedRequest, SupabaseAuthGuard } from '../identity/supabase-auth.guard';
import { ListTemplatesQuery } from './dto';
import { LibraryService } from './library.service';

/** SPEC S10/S11: the five curated starter templates and their read-only detail. */
@Controller('v1/library/templates')
@UseGuards(SupabaseAuthGuard)
@UseFilters(ApiErrorFilter)
export class LibraryController {
  constructor(private readonly s: LibraryService) {}

  @Get()
  list(@Req() r: AuthenticatedRequest, @Query() q: ListTemplatesQuery) {
    return this.s.list(r.accessToken as string, q).then((items) => ({ items }));
  }

  @Get(':id')
  get(@Req() r: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.s.get(r.accessToken as string, id);
  }
}
