import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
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
import { SitesController } from './sites/sites.controller';

@Module({
  imports: [ConfigModule, ThrottlerModule.forRoot(throttlerOptions())],
  controllers: [
    HealthController,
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
    FindingsService,
    ActionsService,
    DashboardService,
    ReportsService,
  ],
})
export class AppModule {}
