import { Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import { AuthenticatedRequest, SupabaseAuthGuard } from '../identity/supabase-auth.guard';
import { DashboardQuery, ReportQuery } from './dto';
import { DashboardService } from './dashboard.service';
import { ReportsService } from './reports.service';

const tok = (r: AuthenticatedRequest) => r.accessToken as string;

/** The HSE dashboard: one company's counts, as the database computes them for this caller. */
@Controller('v1/dashboard')
@UseGuards(SupabaseAuthGuard)
export class DashboardController {
  constructor(private readonly s: DashboardService) {}

  @Get()
  summary(@Req() r: AuthenticatedRequest, @Query() q: DashboardQuery) {
    return this.s.summary(tok(r), q.tenantId);
  }
}

/** The two HSE reports, JSON on the page and CSV on the download link. */
@Controller('v1/reports')
@UseGuards(SupabaseAuthGuard)
export class ReportsController {
  constructor(private readonly s: ReportsService) {}

  @Get('findings')
  findings(@Req() r: AuthenticatedRequest, @Query() q: ReportQuery) {
    return this.s.findings(tok(r), q);
  }

  @Get('actions')
  actions(@Req() r: AuthenticatedRequest, @Query() q: ReportQuery) {
    return this.s.actions(tok(r), q);
  }

  /** The CSV downloads moved to JourneyReportsController: one route, SPEC S22's column order for all three datasets. */
}
