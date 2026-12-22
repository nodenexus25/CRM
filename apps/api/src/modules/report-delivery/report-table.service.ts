import { Injectable } from '@nestjs/common';
import { getStandardReport, reportRunSchema, type BuilderDefinition, type StoredReportParams } from '@talentflow/types';

import { requireTenantId } from '@/common/auth/context-helpers';
import { ForbiddenError } from '@/common/errors/domain-errors';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { MetricsScopeService } from '@/modules/metrics/metrics-scope.service';
import { workspaceInfo } from '@/modules/report-builder/report-builder.controller';
import { ReportBuilderService } from '@/modules/report-builder/report-builder.service';
import { SavedReportsService } from '@/modules/report-builder/saved-reports.service';
import type { ExportTable } from '@/modules/reports/report-export.service';
import { toExportTable } from '@/modules/reports/reports.controller';
import { ReportsService, requireReport } from '@/modules/reports/reports.service';

export type ReportSource =
  | { source: 'standard'; reportKey: string; params: StoredReportParams }
  | { source: 'saved'; savedReportId: string }
  | { source: 'builder'; definition: BuilderDefinition; name: string };

export interface BuiltTable {
  table: ExportTable;
  name: string;
  rowCount: number;
  /** e.g. "Last week" — used in email subjects. */
  rangeLabel: string;
  /** In-app path to the report. */
  path: string;
}

/**
 * Turns any report source into the table every exporter renders, in the
 * **current** request context (callers wrap it in `ActAsService.run`).
 */
@Injectable()
export class ReportTableService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reports: ReportsService,
    private readonly builder: ReportBuilderService,
    private readonly saved: SavedReportsService,
    private readonly scopes: MetricsScopeService,
  ) {}

  /**
   * The display name, after the checks a run would make up front (report
   * exists, caller has a reporting scope wide enough, revenue-only reports,
   * builder entity and field access). Nothing is queried for data.
   */
  async check(source: ReportSource): Promise<string> {
    if (source.source === 'standard') {
      const report = requireReport(source.reportKey);
      await this.scopes.resolve(source.params.scope);
      const summary = this.reports.list().find((entry) => entry.key === report.key);
      if (!summary?.available) {
        throw new ForbiddenError('This report shows revenue figures, which need revenue reporting access.');
      }
      return report.name;
    }
    if (source.source === 'saved') {
      const { name, definition } = await this.saved.definition(source.savedReportId);
      this.builder.assertAccess(definition);
      return name;
    }
    this.builder.assertAccess(source.definition);
    return source.name;
  }

  async build(source: ReportSource): Promise<BuiltTable> {
    requireTenantId();
    const workspace = await workspaceInfo(this.prisma);
    if (source.source === 'standard') {
      const query = reportRunSchema.parse({ ...source.params, limit: 500 });
      const result = await this.reports.run(source.reportKey, query);
      return {
        table: toExportTable(result, workspace.name, source.params.clientSafe),
        name: result.name,
        rowCount: result.rows.length,
        rangeLabel: result.range.label,
        path: `/reports/${source.reportKey}`,
      };
    }
    const { name, definition } =
      source.source === 'saved' ? await this.saved.definition(source.savedReportId) : { name: source.name, definition: source.definition };
    const table = await this.builder.exportTable(definition, name, workspace.name, workspace.currency);
    return {
      table,
      name,
      rowCount: table.rowCount,
      rangeLabel: `${table.rowCount.toLocaleString('en-US')} row(s)`,
      path: source.source === 'saved' ? `/reports/builder?id=${source.savedReportId}` : '/reports/builder',
    };
  }
}

export function reportNameFor(reportKey: string | null): string | null {
  return reportKey ? getStandardReport(reportKey)?.name ?? null : null;
}
