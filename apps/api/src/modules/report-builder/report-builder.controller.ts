import { Controller, Delete, Get, HttpCode, Patch, Post, Put, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  builderExportSchema,
  builderRunSchema,
  createSavedReportSchema,
  savedReportExportSchema,
  savedReportIdSchema,
  updateSavedReportSchema,
  type BuilderCatalogueEntity,
  type BuilderExportRequest,
  type BuilderResult,
  type BuilderRunRequest,
  type CreateSavedReportRequest,
  type SavedReportItem,
  type UpdateSavedReportRequest,
} from '@talentflow/types';
import type { Response } from 'express';

import { requireTenantId } from '@/common/auth/context-helpers';
import { Audit } from '@/common/decorators/audit.decorator';
import { NoEnvelope } from '@/common/decorators/no-envelope.decorator';
import { RequireAnyPermission, RequirePermissions } from '@/common/decorators/require-permissions.decorator';
import { ZodBody, ZodParam, ZodQuery } from '@/common/decorators/zod.decorator';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { loadMetricsSettings } from '@/modules/metrics/metrics-settings';
import { ReportExportService, exportFilename, type ExportTable } from '@/modules/reports/report-export.service';

import { DIRECT_EXPORT_LIMIT, ReportBuilderService } from './report-builder.service';
import { SavedReportsService } from './saved-reports.service';
import { AllowWhenReadOnly, RequiresFeature } from '@/common/decorators/entitlements.decorator';

const REPORT_READERS = ['report:view_own', 'report:view_team', 'report:view_all', 'report:build'] as const;

/** Sends an export table as a download. */
export async function sendExport(
  exporter: ReportExportService,
  response: Response,
  table: ExportTable,
  format: 'csv' | 'xlsx' | 'pdf',
): Promise<void> {
  const rendered = await exporter.render(table, format);
  response
    .status(200)
    .set({
      'Content-Type': rendered.contentType,
      'Content-Disposition': `attachment; filename="${exportFilename(table.title, rendered.extension)}"`,
      'Cache-Control': 'no-store',
    })
    .end(rendered.buffer);
}

export async function workspaceInfo(prisma: PrismaService): Promise<{ name: string; currency: string }> {
  const tenantId = requireTenantId();
  const [tenant, settings] = await Promise.all([
    prisma.client.tenant.findUnique({ where: { id: tenantId }, select: { name: true } }),
    loadMetricsSettings(prisma, tenantId),
  ]);
  return { name: tenant?.name ?? 'TalentFlow', currency: settings.currency };
}

@ApiTags('report-builder')
@Controller('report-builder')
export class ReportBuilderController {
  constructor(
    private readonly builder: ReportBuilderService,
    private readonly exporter: ReportExportService,
    private readonly prisma: PrismaService,
  ) {}

  @Get('catalogue')
  @RequireAnyPermission(...REPORT_READERS)
  @ApiOperation({ summary: 'Entities and fields the caller may build reports from' })
  catalogue(): BuilderCatalogueEntity[] {
    return this.builder.catalogue();
  }

  @Post('run')
  @AllowWhenReadOnly()
  @RequiresFeature('reportBuilder')
  @HttpCode(200)
  @RequirePermissions('report:build')
  @ApiOperation({ summary: 'Run an unsaved report definition (up to 1,000 rows)' })
  run(@ZodBody(builderRunSchema) body: BuilderRunRequest): Promise<BuilderResult> {
    return this.builder.run(body.definition);
  }

  @Get('export')
  @RequirePermissions('report:build', 'report:export')
  @NoEnvelope()
  @Audit({ action: 'EXPORT', entity: 'Report', description: 'Exported a custom report' })
  @ApiOperation({ summary: 'Download an unsaved report definition (up to 5,000 rows; background exports go to 50,000)' })
  async export(@ZodQuery(builderExportSchema) query: BuilderExportRequest, @Res() response: Response): Promise<void> {
    const workspace = await workspaceInfo(this.prisma);
    const table = await this.builder.exportTable(query.definition, query.name ?? 'Custom report', workspace.name, workspace.currency, DIRECT_EXPORT_LIMIT);
    await sendExport(this.exporter, response, table, query.format);
  }
}

@ApiTags('saved-reports')
@Controller('saved-reports')
export class SavedReportsController {
  constructor(
    private readonly saved: SavedReportsService,
    private readonly builder: ReportBuilderService,
    private readonly exporter: ReportExportService,
    private readonly prisma: PrismaService,
  ) {}

  @Get()
  @RequireAnyPermission(...REPORT_READERS)
  @ApiOperation({ summary: 'Custom reports the caller saved or that are shared with the workspace' })
  list(): Promise<SavedReportItem[]> {
    return this.saved.list();
  }

  @Post()
  @RequiresFeature('reportBuilder')
  @RequirePermissions('report:build')
  @Audit({ action: 'CREATE', entity: 'SavedReport', description: 'Saved a custom report' })
  @ApiOperation({ summary: 'Save a custom report' })
  create(@ZodBody(createSavedReportSchema) body: CreateSavedReportRequest): Promise<SavedReportItem> {
    return this.saved.create(body);
  }

  @Get(':id')
  @RequireAnyPermission(...REPORT_READERS)
  @ApiOperation({ summary: 'One saved report' })
  get(@ZodParam(savedReportIdSchema) params: { id: string }): Promise<SavedReportItem> {
    return this.saved.get(params.id);
  }

  @Patch(':id')
  @RequiresFeature('reportBuilder')
  @RequirePermissions('report:build')
  @Audit({ action: 'UPDATE', entity: 'SavedReport', description: 'Changed a custom report' })
  @ApiOperation({ summary: 'Rename, re-share or redefine a saved report (owner only)' })
  update(
    @ZodParam(savedReportIdSchema) params: { id: string },
    @ZodBody(updateSavedReportSchema) body: UpdateSavedReportRequest,
  ): Promise<SavedReportItem> {
    return this.saved.update(params.id, body);
  }

  @Delete(':id')
  @RequirePermissions('report:build')
  @Audit({ action: 'DELETE', entity: 'SavedReport', description: 'Deleted a custom report' })
  @ApiOperation({ summary: 'Delete a saved report (owner only)' })
  remove(@ZodParam(savedReportIdSchema) params: { id: string }): Promise<{ deleted: true }> {
    return this.saved.remove(params.id);
  }

  @Post(':id/duplicate')
  @RequiresFeature('reportBuilder')
  @RequirePermissions('report:build')
  @Audit({ action: 'CREATE', entity: 'SavedReport', description: 'Duplicated a custom report' })
  @ApiOperation({ summary: 'Copy a saved report into a private one you own' })
  duplicate(@ZodParam(savedReportIdSchema) params: { id: string }): Promise<SavedReportItem> {
    return this.saved.duplicate(params.id);
  }

  @Put(':id/pin')
  @RequireAnyPermission(...REPORT_READERS)
  @ApiOperation({ summary: 'Pin a saved report to the top of your library' })
  pin(@ZodParam(savedReportIdSchema) params: { id: string }): Promise<SavedReportItem> {
    return this.saved.pin(params.id, true);
  }

  @Delete(':id/pin')
  @RequireAnyPermission(...REPORT_READERS)
  @ApiOperation({ summary: 'Unpin a saved report' })
  unpin(@ZodParam(savedReportIdSchema) params: { id: string }): Promise<SavedReportItem> {
    return this.saved.pin(params.id, false);
  }

  @Get(':id/run')
  @RequireAnyPermission(...REPORT_READERS)
  @ApiOperation({ summary: 'Run a saved report in your own reporting scope' })
  async run(@ZodParam(savedReportIdSchema) params: { id: string }): Promise<BuilderResult> {
    const { definition } = await this.saved.definition(params.id);
    return this.builder.run(definition);
  }

  @Get(':id/export')
  @RequirePermissions('report:export')
  @NoEnvelope()
  @Audit({ action: 'EXPORT', entity: 'SavedReport', description: 'Exported a custom report' })
  @ApiOperation({ summary: 'Download a saved report as CSV, XLSX or PDF' })
  async export(
    @ZodParam(savedReportIdSchema) params: { id: string },
    @ZodQuery(savedReportExportSchema) query: { format: 'csv' | 'xlsx' | 'pdf' },
    @Res() response: Response,
  ): Promise<void> {
    const { name, definition } = await this.saved.definition(params.id);
    const workspace = await workspaceInfo(this.prisma);
    const table = await this.builder.exportTable(definition, name, workspace.name, workspace.currency, DIRECT_EXPORT_LIMIT);
    await sendExport(this.exporter, response, table, query.format);
  }
}
