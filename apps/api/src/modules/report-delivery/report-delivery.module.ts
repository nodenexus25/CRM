import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';

import { QUEUE_NAMES } from '@/infra/queue/queue.constants';
import { RbacModule } from '@/modules/rbac/rbac.module';
import { ReportBuilderModule } from '@/modules/report-builder/report-builder.module';
import { ReportsModule } from '@/modules/reports/reports.module';

import { ActAsService } from './act-as.service';
import { ExportsService } from './exports.service';
import { ExportsController, ReportSchedulesController } from './report-delivery.controller';
import { ExportsProcessor, ReportsProcessor } from './report-delivery.processors';
import { ReportDeliveryService } from './report-delivery.service';
import { ReportSchedulesService } from './report-schedules.service';
import { ReportTableService } from './report-table.service';

/** Background exports and scheduled report emails (Phase 4, Module 6). */
@Module({
  imports: [
    RbacModule,
    ReportsModule,
    ReportBuilderModule,
    BullModule.registerQueue({ name: QUEUE_NAMES.exports }, { name: QUEUE_NAMES.reports }),
  ],
  controllers: [ExportsController, ReportSchedulesController],
  providers: [
    ActAsService,
    ReportTableService,
    ExportsService,
    ReportSchedulesService,
    ReportDeliveryService,
    ExportsProcessor,
    ReportsProcessor,
  ],
  exports: [ExportsService, ReportSchedulesService, ReportDeliveryService],
})
export class ReportDeliveryModule {}
