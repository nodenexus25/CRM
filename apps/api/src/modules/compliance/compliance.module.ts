import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';

import { QUEUE_NAMES } from '@/infra/queue/queue.constants';

import { AuditExportService } from './audit-export.service';
import { ComplianceController, DeletionCertificateController } from './compliance.controller';
import { ComplianceProcessor } from './compliance.processor';
import { DataExportService } from './data-export.service';
import { ErasureService } from './erasure.service';
import { RetentionService } from './retention.service';
import { WorkspaceDeletionService } from './workspace-deletion.service';

/** Data rights (Phase 5 / Module 4): exports, erasure, retention, audit CSV, workspace deletion. */
@Module({
  imports: [BullModule.registerQueue({ name: QUEUE_NAMES.compliance })],
  controllers: [ComplianceController, DeletionCertificateController],
  providers: [DataExportService, ErasureService, RetentionService, AuditExportService, WorkspaceDeletionService, ComplianceProcessor],
  exports: [DataExportService, ErasureService, RetentionService, WorkspaceDeletionService],
})
export class ComplianceModule {}
