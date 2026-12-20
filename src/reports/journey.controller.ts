import { Controller, Get, Param, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { ApiErrorFilter, apiError } from '../common/api-error';
import { CapabilityGuard, RequireCapability } from '../common/capability.guard';
import { tenantIdOf } from '../common/tenant';
import { AuthenticatedRequest, SupabaseAuthGuard } from '../identity/supabase-auth.guard';
import { HseOverviewQuery, JourneyReportQuery, REPORT_DATASETS } from './journey.dto';
import { JourneyReportsService } from './journey.service';

const tok = (r: AuthenticatedRequest) => r.accessToken as string;

/** CONTRACT.md §6: the two anchor dashboards. Reads only; the database decides which rows the caller may count. */
@Controller('v1/dashboard')
@UseGuards(SupabaseAuthGuard, CapabilityGuard)
@UseFilters(ApiErrorFilter)
export class JourneyDashboardController {
  constructor(private readonly s: JourneyReportsService) {}

  /** SPEC S02. Company Home is a company-workspace surface, so membership alone opens it. */
  @Get('company-home')
  companyHome(@Req() r: AuthenticatedRequest) {
    return this.s.companyHome(tok(r), tenantIdOf(r));
  }

  /** SPEC S09. The HSE overview is the one screen the capability matrix gates with view_hse_overview. */
  @Get('hse-overview')
  @RequireCapability('view_hse_overview', 'read')
  hseOverview(@Req() r: AuthenticatedRequest, @Query() q: HseOverviewQuery) {
    return this.s.hseOverview(tok(r), tenantIdOf(r), q.siteId);
  }
}

/** CONTRACT.md §6: the metric definitions and the three CSV exports, with SPEC S22's exact column order. */
@Controller('v1/reports')
@UseGuards(SupabaseAuthGuard, CapabilityGuard)
@UseFilters(ApiErrorFilter)
export class JourneyReportsController {
  constructor(private readonly s: JourneyReportsService) {}

  @Get('definitions')
  definitions() {
    return this.s.definitions();
  }

  /**
   * `/v1/reports/{dataset}.csv` with dataset in inspections|findings|actions. The download headers are set only once the
   * rows are in hand, so a refusal answers as the JSON error it is instead of a one-line file.
   */
  @Get(':dataset.csv')
  @RequireCapability('export_reports', 'read')
  async csv(@Req() r: AuthenticatedRequest, @Param('dataset') raw: string, @Query() q: JourneyReportQuery, @Res({ passthrough: true }) res: Response) {
    const dataset = raw.replace(/\.csv$/i, '') as (typeof REPORT_DATASETS)[number];
    if (!(REPORT_DATASETS as readonly string[]).includes(dataset)) throw apiError('validation_failed', { fields: [{ field: 'dataset', constraints: ['inspections, findings or actions'] }] });
    const body = await this.s.csv(tok(r), tenantIdOf(r), dataset, q.siteId);
    res.setHeader('content-type', 'text/csv; charset=utf-8');
    res.setHeader('content-disposition', `attachment; filename="sentriq-${dataset}.csv"`);
    return body;
  }
}
