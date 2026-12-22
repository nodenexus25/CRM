import { Controller, Get, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  METRIC_DIMENSION_LABELS,
  reportExportSchema,
  reportKeySchema,
  reportRunSchema,
  type ReportExportQuery,
  type ReportResult,
  type ReportRunQuery,
  type StandardReportSummary,
} from '@talentflow/types';
import type { Response } from 'express';

import { Audit } from '@/common/decorators/audit.decorator';
import { NoEnvelope } from '@/common/decorators/no-envelope.decorator';
import { RequireAnyPermission, RequirePermissions } from '@/common/decorators/require-permissions.decorator';
import { ZodParam, ZodQuery } from '@/common/decorators/zod.decorator';
import { requestContext } from '@/common/request-context';
import { PrismaService } from '@/infra/prisma/prisma.service';

import { ReportExportService, exportFilename, type ExportTable } from './report-export.service';
import { ReportsService } from './reports.service';

const REPORT_VIEW = ['report:view_own', 'report:view_team', 'report:view_all'] as const;

@ApiTags('reports')
@Controller('reports')
export class ReportsController {
  constructor(
    private readonly reports: ReportsService,
    private readonly exporter: ReportExportService,
    private readonly prisma: PrismaService,
  ) {}

  @Get()
  @RequireAnyPermission(...REPORT_VIEW)
  @ApiOperation({ summary: 'The standard report library, with availability for the caller' })
  list(): StandardReportSummary[] {
    return this.reports.list();
  }

  @Get(':key')
  @RequireAnyPermission(...REPORT_VIEW)
  @ApiOperation({ summary: 'Run a standard report: rows, totals, comparison and chart' })
  run(@ZodParam(reportKeySchema) params: { key: string }, @ZodQuery(reportRunSchema) query: ReportRunQuery): Promise<ReportResult> {
    return this.reports.run(params.key, query);
  }

  @Get(':key/export')
  // One permission decorator per route (they share a metadata key); the view
  // scope is still enforced by the run itself, which 403s without one.
  @RequirePermissions('report:export')
  @NoEnvelope()
  @Audit({ action: 'EXPORT', entity: 'Report', description: 'Exported a report' })
  @ApiOperation({ summary: 'Download a standard report as CSV, XLSX or PDF' })
  async export(
    @ZodParam(reportKeySchema) params: { key: string },
    @ZodQuery(reportExportSchema) query: ReportExportQuery,
    @Res() response: Response,
  ): Promise<void> {
    const result = await this.reports.run(params.key, { ...query, limit: 500 });
    const workspace = await this.workspaceName();
    const rendered = await this.exporter.render(toExportTable(result, workspace, query.clientSafe), query.format);
    response
      .status(200)
      .set({
        'Content-Type': rendered.contentType,
        'Content-Disposition': `attachment; filename="${exportFilename(result.name, rendered.extension)}"`,
        'Cache-Control': 'no-store',
      })
      .end(rendered.buffer);
  }

  private async workspaceName(): Promise<string> {
    const tenantId = requestContext.tenantId;
    if (!tenantId) return 'TalentFlow';
    const tenant = await this.prisma.client.tenant.findUnique({ where: { id: tenantId }, select: { name: true } });
    return tenant?.name ?? 'TalentFlow';
  }
}

export function toExportTable(result: ReportResult, workspace: string, clientSafe = false): ExportTable {
  const notes: string[] = [];
  if (result.hiddenColumns.length > 0) notes.push('Revenue columns are omitted: they need revenue reporting access.');
  if (clientSafe) notes.push('Prepared for the client: internal rates and margin are not included.');
  return {
    title: result.name,
    subtitle: `${workspace} · ${result.range.label} · ${scopeLabel(result.scope)} · ${result.currency} · ${result.timezone}`,
    workspace,
    currency: result.currency,
    dimensionLabel: METRIC_DIMENSION_LABELS[result.groupBy],
    columns: result.columns.map((column) => ({ label: column.label, unit: column.unit })),
    rows: result.rows.map((row) => ({ label: row.label, values: row.values })),
    totals: result.totals,
    notes,
  };
}

function scopeLabel(scope: string): string {
  return scope === 'tenant' ? 'Whole workspace' : scope === 'team' ? 'My teams' : 'My numbers';
}
