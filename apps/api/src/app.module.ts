import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { LoggerModule } from 'nestjs-pino';

import { AuditModule } from '@/common/audit/audit.module';
import { AllExceptionsFilter } from '@/common/filters/all-exceptions.filter';
import { CsrfGuard } from '@/common/guards/csrf.guard';
import { JwtAuthGuard } from '@/common/guards/jwt-auth.guard';
import { EntitlementsGuard } from '@/common/guards/entitlements.guard';
import { MaintenanceGuard } from '@/common/guards/maintenance.guard';
import { PermissionsGuard } from '@/common/guards/permissions.guard';
import { TenantGuard } from '@/common/guards/tenant.guard';
import { AuditInterceptor } from '@/common/interceptors/audit.interceptor';
import { ResponseEnvelopeInterceptor } from '@/common/interceptors/response-envelope.interceptor';
import { AppConfigModule } from '@/config/config.module';
import type { AppConfig } from '@/config/configuration';
import { MailModule } from '@/infra/mail/mail.module';
import { PrismaModule } from '@/infra/prisma/prisma.module';
import { QueueModule } from '@/infra/queue/queue.module';
import { RedisModule } from '@/infra/redis/redis.module';
import { ThrottlerRedisStorage } from '@/infra/redis/throttler-redis.storage';
import { PdfModule } from '@/infra/pdf/pdf.module';
import { StorageModule } from '@/infra/storage/storage.module';
import { ActivitiesModule } from '@/modules/activities/activities.module';
import { AdminModule } from '@/modules/admin/admin.module';
import { ApplicationsModule } from '@/modules/applications/applications.module';
import { AuthModule } from '@/modules/auth/auth.module';
import { BulkOperationsModule } from '@/modules/bulk-operations/bulk-operations.module';
import { CandidateListsModule } from '@/modules/candidate-lists/candidate-lists.module';
import { CandidatesModule } from '@/modules/candidates/candidates.module';
import { DashboardsModule } from '@/modules/dashboards/dashboards.module';
import { DealsModule } from '@/modules/deals/deals.module';
import { ReportsModule } from '@/modules/reports/reports.module';
import { GoalsModule } from '@/modules/goals/goals.module';
import { ReportBuilderModule } from '@/modules/report-builder/report-builder.module';
import { ReportDeliveryModule } from '@/modules/report-delivery/report-delivery.module';
import { ExchangeRatesModule } from '@/modules/exchange-rates/exchange-rates.module';
import { ClientsModule } from '@/modules/clients/clients.module';
import { EmailModule } from '@/modules/email/email.module';
import { BillingModule } from '@/modules/billing/billing.module';
import { OnboardingModule } from '@/modules/onboarding/onboarding.module';
import { ComplianceModule } from '@/modules/compliance/compliance.module';
import { MarketingModule } from '@/modules/marketing/marketing.module';
import { AiModule } from '@/modules/ai/ai.module';
import { AiWritingModule } from '@/modules/ai-writing/ai-writing.module';
import { CareersModule } from '@/modules/careers/careers.module';
import { OpenApiModule } from '@/modules/open-api/open-api.module';
import { WebhooksModule } from '@/modules/webhooks/webhooks.module';
import { IntegrationsModule } from '@/modules/integrations/integrations.module';
import { PortalModule } from '@/modules/portal/portal.module';
import { MatchingModule } from '@/modules/matching/matching.module';
import { PlatformModule } from '@/modules/platform/platform.module';
import { SecurityModule } from '@/modules/security/security.module';
import { EntitlementsModule } from '@/modules/entitlements/entitlements.module';
import { HealthModule } from '@/modules/health/health.module';
import { ImportsModule } from '@/modules/imports/imports.module';
import { InterviewsModule } from '@/modules/interviews/interviews.module';
import { JobsModule } from '@/modules/jobs/jobs.module';
import { MetricsModule } from '@/modules/metrics/metrics.module';
import { NotesModule } from '@/modules/notes/notes.module';
import { NotificationsModule } from '@/modules/notifications/notifications.module';
import { OffersModule } from '@/modules/offers/offers.module';
import { PipelineModule } from '@/modules/pipeline/pipeline.module';
import { PlacementsModule } from '@/modules/placements/placements.module';
import { RbacModule } from '@/modules/rbac/rbac.module';
import { ResumesModule } from '@/modules/resumes/resumes.module';
import { SavedViewsModule } from '@/modules/saved-views/saved-views.module';
import { SearchModule } from '@/modules/search/search.module';
import { SubmissionsModule } from '@/modules/submissions/submissions.module';
import { TasksModule } from '@/modules/tasks/tasks.module';
import { TeamsModule } from '@/modules/teams/teams.module';
import { TenantModule } from '@/modules/tenant/tenant.module';
import { UsersModule } from '@/modules/users/users.module';
import { pinoOptions } from '@/runtime/logging';

/**
 * Root module: infrastructure, feature modules and the global request pipeline.
 *
 * `APP_*` providers run for every route, which is what makes the security
 * posture the default rather than something each controller has to remember.
 * Their registration order is the execution order, and it is deliberate:
 * throttle first (cheap, protects everything downstream), then authenticate,
 * resolve the workspace, verify the CSRF token, and finally check permissions.
 */
@Module({
  imports: [
    AppConfigModule,

    // One JSON object per line in production (CloudWatch / Loki), credentials redacted (Phase 5 / Module 6).
    LoggerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<AppConfig, true>) => pinoOptions(config.get('runtime', { infer: true })),
    }),

    ThrottlerModule.forRootAsync({
      inject: [ConfigService, ThrottlerRedisStorage],
      useFactory: (config: ConfigService<AppConfig, true>, storage: ThrottlerRedisStorage) => {
        const throttle = config.get('throttle', { infer: true });
        return {
          throttlers: [
            { name: 'default', ttl: throttle.ttl * 1000, limit: throttle.limit },
          ],
          storage,
        };
      },
    }),

    // Global infrastructure — imported once, injectable everywhere.
    PrismaModule,
    RedisModule,
    QueueModule,
    MailModule,
    StorageModule,
    PdfModule,
    AuditModule,
    MetricsModule,

    // Feature modules.
    AuthModule,
    RbacModule,
    UsersModule,
    TeamsModule,
    TenantModule,
    NotificationsModule,
    SearchModule,
    PipelineModule,
    ClientsModule,
    JobsModule,
    ApplicationsModule,
    SubmissionsModule,
    InterviewsModule,
    OffersModule,
    PlacementsModule,
    CandidatesModule,
    CandidateListsModule,
    ResumesModule,
    ActivitiesModule,
    AdminModule,
    TasksModule,
    NotesModule,
    EmailModule,
    SavedViewsModule,
    BulkOperationsModule,
    ImportsModule,
    DealsModule,
    DashboardsModule,
    ReportsModule,
    GoalsModule,
    ReportBuilderModule,
    ReportDeliveryModule,
    ExchangeRatesModule,
    HealthModule,
    EntitlementsModule,
    BillingModule,
    OnboardingModule,
    SecurityModule,
    ComplianceModule,
    PlatformModule,
    MarketingModule,
    AiModule,
    MatchingModule,
    AiWritingModule,
    CareersModule,
    WebhooksModule,
    OpenApiModule,
    IntegrationsModule,
    PortalModule,
  ],
  providers: [
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    // Platform maintenance: needs the principal, so right after authentication (Phase 5 / Module 5).
    { provide: APP_GUARD, useClass: MaintenanceGuard },
    { provide: APP_GUARD, useClass: TenantGuard },
    { provide: APP_GUARD, useClass: CsrfGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
    // Plan enforcement: read-only workspaces and @RequiresFeature (Phase 5).
    { provide: APP_GUARD, useClass: EntitlementsGuard },

    // Interceptors wrap the handler, so they are listed outermost-first.
    { provide: APP_INTERCEPTOR, useClass: AuditInterceptor },
    { provide: APP_INTERCEPTOR, useClass: ResponseEnvelopeInterceptor },

    // Any exception that escapes a handler becomes the shared error envelope.
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
export class AppModule {}
