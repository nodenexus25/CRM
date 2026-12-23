import { BullModule } from '@nestjs/bullmq';
import { Global, Module } from '@nestjs/common';

import { QUEUE_NAMES } from '@/infra/queue/queue.constants';

import { AnnouncementsService } from './announcements.service';
import { DeliverabilityService } from './deliverability.service';
import { EmailPreviewsController } from './email-previews.controller';
import { FeatureFlagService } from './feature-flags.service';
import { MaintenanceService } from './maintenance.service';
import { PlatformAdminController, PlatformStatusController, WorkspacePlatformController } from './platform.controller';
import { PlatformAuditService } from './platform-audit.service';
import { PlatformMetricsService } from './platform-metrics.service';
import { PlatformProcessor } from './platform.processor';
import { QueueAdminService } from './queue-admin.service';
import { TenantDirectoryService } from './tenant-directory.service';

/**
 * Super admin console (Phase 5 / Module 5). Global so `MaintenanceGuard` (an
 * app guard) and any module can read maintenance state and feature flags.
 * Registers every queue so the console can count and manage them.
 */
@Global()
@Module({
  imports: [BullModule.registerQueue(...Object.values(QUEUE_NAMES).map((name) => ({ name })))],
  controllers: [PlatformStatusController, WorkspacePlatformController, PlatformAdminController, EmailPreviewsController],
  providers: [
    PlatformMetricsService,
    TenantDirectoryService,
    FeatureFlagService,
    QueueAdminService,
    DeliverabilityService,
    MaintenanceService,
    AnnouncementsService,
    PlatformAuditService,
    PlatformProcessor,
  ],
  exports: [MaintenanceService, FeatureFlagService, PlatformMetricsService],
})
export class PlatformModule {}
