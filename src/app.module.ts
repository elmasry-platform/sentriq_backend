import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { TenantStatusGuard } from './common/tenant-status.guard';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { throttlerOptions } from './throttle';
import { ConfigModule } from './config/config.module';
import { IdentityService } from './identity/identity.service';
import { SupabaseAuthGuard } from './identity/supabase-auth.guard';
import { PostgrestService } from './supabase/postgrest.service';
import { HealthController } from './health/health.controller';
import { CapabilitiesService } from './capabilities/capabilities.service';
import { CapabilitiesController } from './capabilities/capabilities.controller';
import { FormsService } from './forms/forms.service';
import { FormsController } from './forms/forms.controller';
import { InspectionSyncService } from './inspections/sync.service';
import { InspectionReadService } from './inspections/read.service';
import { InspectionsController } from './inspections/inspections.controller';
import { StorageService } from './supabase/storage.service';
import { EvidenceService } from './evidence/evidence.service';
import { EvidenceController } from './evidence/evidence.controller';
import { SchedulesService } from './schedules/schedules.service';
import { SchedulesController } from './schedules/schedules.controller';
import { ReviewsService } from './reviews/reviews.service';
import { ReviewsController } from './reviews/reviews.controller';
import { FindingsService } from './findings/findings.service';
import { FindingsController } from './findings/findings.controller';
import { ActionsService } from './actions/actions.service';
import { ActionsController } from './actions/actions.controller';
import { DashboardService } from './reports/dashboard.service';
import { ReportsService } from './reports/reports.service';
import { DashboardController, ReportsController } from './reports/reports.controller';
import { SitesService } from './sites/sites.service';
import { MeService } from './identity/me.service';
import { MeController } from './identity/me.controller';
import { CapabilityGuard } from './common/capability.guard';
import { PlatformCompaniesController } from './platform/companies.controller';
import { PlatformCompaniesService } from './platform/companies.service';
import { PlatformOperatorsController } from './platform/operators.controller';
import { PlatformOperatorsService } from './platform/operators.service';
import { PlatformAuditController } from './platform/audit.controller';
import { PlatformAuditService } from './platform/audit.service';
import { OrgUnitsController, PeopleController } from './structure/structure.controller';
import { EngagementsController } from './structure/engagements.controller';
import { OrgUnitsService } from './structure/org-units.service';
import { PeopleService } from './structure/people.service';
import { EngagementsService } from './structure/engagements.service';
import { AccessController } from './access/access.controller';
import { AccessService } from './access/access.service';
import { LibraryController } from './library/library.controller';
import { LibraryService } from './library/library.service';
import { FormJourneyController } from './forms/journey.controller';
import { FormJourneyService } from './forms/journey.service';
import { InspectionJourneyController } from './inspections/journey.controller';
import { InspectionJourneyService } from './inspections/journey.service';
import { JourneyDashboardController, JourneyReportsController } from './reports/journey.controller';
import { JourneyReportsService } from './reports/journey.service';
import { SitesController } from './sites/sites.controller';

@Module({
  imports: [ConfigModule, ThrottlerModule.forRoot(throttlerOptions())],
  controllers: [
    HealthController,
    MeController,
    PlatformCompaniesController,
    PlatformOperatorsController,
    PlatformAuditController,
    OrgUnitsController,
    PeopleController,
    EngagementsController,
    AccessController,
    LibraryController,
    FormJourneyController,
    InspectionJourneyController,
    JourneyDashboardController,
    JourneyReportsController,
    CapabilitiesController,
    FormsController,
    InspectionsController,
    EvidenceController,
    SchedulesController,
    ReviewsController,
    SitesController,
    FindingsController,
    ActionsController,
    DashboardController,
    ReportsController,
  ],
  providers: [
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    // A suspended company answers company_suspended on every company-scoped route, not empty lists.
    { provide: APP_GUARD, useClass: TenantStatusGuard },
    IdentityService,
    SupabaseAuthGuard,
    PostgrestService,
    CapabilitiesService,
    FormsService,
    InspectionSyncService,
    InspectionReadService,
    StorageService,
    EvidenceService,
    SchedulesService,
    ReviewsService,
    SitesService,
    MeService,
    CapabilityGuard,
    PlatformCompaniesService,
    PlatformOperatorsService,
    PlatformAuditService,
    OrgUnitsService,
    PeopleService,
    EngagementsService,
    AccessService,
    LibraryService,
    FormJourneyService,
    InspectionJourneyService,
    JourneyReportsService,
    FindingsService,
    ActionsService,
    DashboardService,
    ReportsService,
  ],
})
export class AppModule {}
