import { Controller, Get, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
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

  @Get('findings.csv')
  async findingsCsv(@Req() r: AuthenticatedRequest, @Query() q: ReportQuery, @Res({ passthrough: true }) res: Response) {
    const body = await this.s.findingsCsv(tok(r), q);
    this.asFile(res, 'findings.csv');
    return body;
  }

  @Get('actions')
  actions(@Req() r: AuthenticatedRequest, @Query() q: ReportQuery) {
    return this.s.actions(tok(r), q);
  }

  @Get('actions.csv')
  async actionsCsv(@Req() r: AuthenticatedRequest, @Query() q: ReportQuery, @Res({ passthrough: true }) res: Response) {
    const body = await this.s.actionsCsv(tok(r), q);
    this.asFile(res, 'actions.csv');
    return body;
  }

  /**
   * The download headers are set only once the rows are in hand, so a refusal answers as the JSON error it is
   * instead of arriving in the browser as a one-line CSV named like a real report.
   */
  private asFile(res: Response, filename: string): void {
    res.setHeader('content-type', 'text/csv; charset=utf-8');
    res.setHeader('content-disposition', `attachment; filename="${filename}"`);
  }
}
