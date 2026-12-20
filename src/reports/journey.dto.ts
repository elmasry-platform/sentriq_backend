import { IsOptional, IsUUID } from 'class-validator';

/** CONTRACT §6: the three export datasets, and the site filter each one accepts. */
export const REPORT_DATASETS = ['inspections', 'findings', 'actions'] as const;

export class JourneyReportQuery {
  @IsOptional() @IsUUID() siteId?: string;
  /** The pre-journey spelling of the same tenant (X-Tenant-Id is the contract's). */
  @IsOptional() @IsUUID() tenantId?: string;
}

export class HseOverviewQuery {
  @IsOptional() @IsUUID() siteId?: string;
}
