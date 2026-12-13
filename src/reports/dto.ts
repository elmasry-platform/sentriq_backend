import { IsIn, IsISO8601, IsOptional, IsUUID } from 'class-validator';

/** The dashboard read: one company. The database decides which rows the caller may count. */
export class DashboardQuery {
  @IsUUID() tenantId!: string;
}

/**
 * The report reads: one company, optionally one site and a date range over the row's own date
 * (when the finding was raised, when the action was opened). `format` only picks the encoding.
 */
export class ReportQuery {
  @IsUUID() tenantId!: string;
  @IsOptional() @IsUUID() siteId?: string;
  @IsOptional() @IsISO8601() from?: string;
  @IsOptional() @IsISO8601() to?: string;
  @IsOptional() @IsIn(['json', 'csv']) format?: 'json' | 'csv';
}
