import { AsciiDate } from '../common/ascii-digits';
import { AsciiInt } from '../common/ascii-digits';
import { Transform } from 'class-transformer';
import { IsBoolean, registerDecorator, ValidationOptions, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';

/** Shapes follow DB 069 (DE draft v3, local, NOT on TEST): api.schedule_create / cancel / reassign / upgrade, api.v_schedules, api.v_occurrences. */
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** A real calendar date: YYYY-MM-DD that survives parse and format (2026-02-31 and 2026-13-45 are refused; the DB cast would fail and the route would answer 502). */
export function isRealDate(v: unknown): boolean {
  if (typeof v !== 'string' || !DATE.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}
function IsRealDate(o?: ValidationOptions) {
  return (target: object, property: string) => registerDecorator({ name: 'isRealDate', target: target.constructor, propertyName: property, options: { message: `${property} must be a real date YYYY-MM-DD`, ...o }, validator: { validate: isRealDate } });
}
const nonBlank = /\S{1}[\s\S]*\S|\S/; // not only whitespace (the DB counts non-space characters for reasons)

export class CreateScheduleDto {
  @IsUUID() tenantId!: string;
  @IsUUID() siteId!: string;
  /** Published template; the schedule pins the LATEST version at creation. */
  @IsUUID() templateId!: string;
  @IsString() @MinLength(1) @MaxLength(200) @Matches(nonBlank) title!: string;
  /** Yearly is not accepted for NEW schedules until the requirement is approved. Existing yearly rows are still read and returned; nothing is deleted. */
  @IsIn(['daily', 'weekly', 'monthly']) frequency!: 'daily' | 'weekly' | 'monthly';
  @IsOptional() @AsciiInt() @IsInt() @Min(1) @Max(52) interval?: number;
  /** First local date (in `timezone`). The DB refuses a past date (schedule_start_in_past). */
  @AsciiDate() @IsRealDate() startDate!: string;
  @IsOptional() @AsciiDate() @IsRealDate() endDate?: string;
  /** IANA zone, e.g. Africa/Cairo; the DB checks it against pg_timezone_names. */
  @IsString() @MaxLength(64) timezone!: string;
  @AsciiInt() @IsInt() @Min(0) @Max(365) dueAfterDays!: number;
  @IsUUID() inspectorMembershipId!: string;
  /** Stored and returned only; not wired into review routing yet (DE). */
  @IsOptional() @IsUUID() reviewerMembershipId?: string;
}
export class CancelDto {
  @AsciiInt() @IsInt() @Min(1) expectedRevision!: number;
  @IsString() @MinLength(5) @MaxLength(2000) reason!: string;
}
/** membershipId is a MEMBERSHIP id, not a user id. */
export class ReassignDto {
  @AsciiInt() @IsInt() @Min(1) expectedRevision!: number;
  @IsUUID() membershipId!: string;
}
export class UpgradeDto {
  @AsciiInt() @IsInt() @Min(1) expectedRevision!: number;
}

const bool = ({ value }: { value: unknown }) => (value === 'true' ? true : value === 'false' ? false : value);
export class ListSchedulesQuery {
  @IsUUID() tenantId!: string;
  @IsOptional() @IsUUID() siteId?: string;
  @IsOptional() @IsIn(['active', 'cancelled']) status?: 'active' | 'cancelled';
  @IsOptional() @AsciiInt() @IsInt() @Min(1) @Max(200) limit?: number;
  @IsOptional() @AsciiInt() @IsInt() @Min(0) @Max(100000) offset?: number;
}
export class ListOccurrencesQuery {
  @IsUUID() tenantId!: string;
  @IsOptional() @IsUUID() scheduleId?: string;
  /** overdue=true keeps only overdue rows (provisional DB rule: a draft or returned inspection past its due time). */
  @IsOptional() @Transform(bool) @IsBoolean() overdue?: boolean;
  @IsOptional() @AsciiDate() @IsRealDate() dueFrom?: string;
  @IsOptional() @AsciiDate() @IsRealDate() dueTo?: string;
  @IsOptional() @AsciiInt() @IsInt() @Min(1) @Max(500) limit?: number;
  @IsOptional() @AsciiInt() @IsInt() @Min(0) @Max(100000) offset?: number;
}
