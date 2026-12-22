import { Controller, Delete, Get, HttpCode, Patch, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  createExportSchema,
  createReportScheduleSchema,
  exportIdSchema,
  reportScheduleIdSchema,
  updateReportScheduleSchema,
  type CreateExportRequest,
  type CreateReportScheduleRequest,
  type ExportJobItem,
  type ReportDeliveryItem,
  type ReportScheduleItem,
  type UpdateReportScheduleRequest,
} from '@talentflow/types';

import { Audit } from '@/common/decorators/audit.decorator';
import { RequireAnyPermission, RequirePermissions } from '@/common/decorators/require-permissions.decorator';
import { ZodBody, ZodParam } from '@/common/decorators/zod.decorator';

import { ExportsService } from './exports.service';
import { ReportSchedulesService } from './report-schedules.service';
import { AllowWhenReadOnly, AllowWhenSuspended, RequiresFeature } from '@/common/decorators/entitlements.decorator';

@ApiTags('exports')
// A suspended workspace can still take its data out.
@AllowWhenSuspended()
@Controller('exports')
export class ExportsController {
  constructor(private readonly exports: ExportsService) {}

  @Get()
  @RequirePermissions('report:export')
  @ApiOperation({ summary: 'My background exports (newest first, last 50)' })
  list(): Promise<ExportJobItem[]> {
    return this.exports.list();
  }

  @Post()
  @AllowWhenReadOnly()
  @HttpCode(202)
  // The report's own view permissions are checked before the job is queued.
  @RequirePermissions('report:export')
  @ApiOperation({ summary: 'Export a standard, saved or unsaved custom report in the background (up to 50,000 rows)' })
  create(@ZodBody(createExportSchema) body: CreateExportRequest): Promise<ExportJobItem> {
    return this.exports.create(body);
  }

  @Get(':id')
  @RequirePermissions('report:export')
  @ApiOperation({ summary: 'One of my exports, with progress' })
  get(@ZodParam(exportIdSchema) params: { id: string }): Promise<ExportJobItem> {
    return this.exports.get(params.id);
  }

  @Get(':id/download')
  @RequirePermissions('report:export')
  @ApiOperation({ summary: 'A short-lived download link for a finished export' })
  download(@ZodParam(exportIdSchema) params: { id: string }): Promise<{ url: string; fileName: string }> {
    return this.exports.download(params.id);
  }

  @Delete(':id')
  @AllowWhenReadOnly()
  @HttpCode(204)
  @RequirePermissions('report:export')
  @ApiOperation({ summary: 'Delete an export and its file' })
  async remove(@ZodParam(exportIdSchema) params: { id: string }): Promise<void> {
    await this.exports.remove(params.id);
  }
}

@ApiTags('report-schedules')
@Controller('report-schedules')
export class ReportSchedulesController {
  constructor(private readonly schedules: ReportSchedulesService) {}

  @Get()
  @RequireAnyPermission('report:schedule', 'report:view_all')
  @ApiOperation({ summary: 'My report schedules (every schedule with company-wide reporting)' })
  list(): Promise<ReportScheduleItem[]> {
    return this.schedules.list();
  }

  @Post()
  @RequiresFeature('scheduledReports')
  @RequirePermissions('report:schedule')
  @Audit({ action: 'CREATE', entity: 'ReportSchedule', description: 'Scheduled a report' })
  @ApiOperation({ summary: 'Email a standard or saved report on a schedule' })
  create(@ZodBody(createReportScheduleSchema) body: CreateReportScheduleRequest): Promise<ReportScheduleItem> {
    return this.schedules.create(body);
  }

  @Get(':id')
  @RequireAnyPermission('report:schedule', 'report:view_all')
  @ApiOperation({ summary: 'One report schedule' })
  get(@ZodParam(reportScheduleIdSchema) params: { id: string }): Promise<ReportScheduleItem> {
    return this.schedules.get(params.id);
  }

  @Patch(':id')
  @RequiresFeature('scheduledReports')
  @RequirePermissions('report:schedule')
  @Audit({ action: 'UPDATE', entity: 'ReportSchedule', description: 'Changed a report schedule' })
  @ApiOperation({ summary: 'Change a schedule (owner only)' })
  update(
    @ZodParam(reportScheduleIdSchema) params: { id: string },
    @ZodBody(updateReportScheduleSchema) body: UpdateReportScheduleRequest,
  ): Promise<ReportScheduleItem> {
    return this.schedules.update(params.id, body);
  }

  @Post(':id/pause')
  @AllowWhenReadOnly()
  @HttpCode(200)
  @RequireAnyPermission('report:schedule', 'report:view_all')
  @Audit({ action: 'UPDATE', entity: 'ReportSchedule', description: 'Paused a report schedule' })
  @ApiOperation({ summary: 'Pause a schedule' })
  pause(@ZodParam(reportScheduleIdSchema) params: { id: string }): Promise<ReportScheduleItem> {
    return this.schedules.setStatus(params.id, 'paused');
  }

  @Post(':id/resume')
  @RequiresFeature('scheduledReports')
  @HttpCode(200)
  @RequirePermissions('report:schedule')
  @Audit({ action: 'UPDATE', entity: 'ReportSchedule', description: 'Resumed a report schedule' })
  @ApiOperation({ summary: 'Resume a schedule (owner only)' })
  resume(@ZodParam(reportScheduleIdSchema) params: { id: string }): Promise<ReportScheduleItem> {
    return this.schedules.setStatus(params.id, 'active');
  }

  @Post(':id/run')
  @RequiresFeature('scheduledReports')
  @HttpCode(200)
  @RequirePermissions('report:schedule')
  @Audit({ action: 'EXPORT', entity: 'ReportSchedule', description: 'Sent a scheduled report now' })
  @ApiOperation({ summary: 'Send the report now (owner only); the schedule does not move' })
  run(@ZodParam(reportScheduleIdSchema) params: { id: string }): Promise<ReportDeliveryItem> {
    return this.schedules.runNow(params.id);
  }

  @Get(':id/deliveries')
  @RequireAnyPermission('report:schedule', 'report:view_all')
  @ApiOperation({ summary: 'Recent deliveries of a schedule' })
  deliveries(@ZodParam(reportScheduleIdSchema) params: { id: string }): Promise<ReportDeliveryItem[]> {
    return this.schedules.history(params.id);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequireAnyPermission('report:schedule', 'report:view_all')
  @Audit({ action: 'DELETE', entity: 'ReportSchedule', description: 'Deleted a report schedule' })
  @ApiOperation({ summary: 'Delete a schedule' })
  async remove(@ZodParam(reportScheduleIdSchema) params: { id: string }): Promise<void> {
    await this.schedules.remove(params.id);
  }
}
