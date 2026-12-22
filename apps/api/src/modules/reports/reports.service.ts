import { Injectable } from '@nestjs/common';
import {
  STANDARD_REPORTS,
  comparisonRange,
  defaultGranularity,
  getMetric,
  getStandardReport,
  type MetricDefinition,
  type MetricResult,
  type ReportColumn,
  type ReportResult,
  type ReportRow,
  type ReportRunQuery,
  type StandardReportDefinition,
  type StandardReportSummary,
} from '@talentflow/types';

import { callerHas, requireTenantId } from '@/common/auth/context-helpers';
import { ForbiddenError, NotFoundError, ValidationError } from '@/common/errors/domain-errors';
import { MetricsScopeService } from '@/modules/metrics/metrics-scope.service';
import { MetricsService, describeRange, pickFilters, type Evaluation } from '@/modules/metrics/metrics.service';

/** Breakdown rows fetched per metric before merging (reports show ≤ 500). */
const BREAKDOWN_LIMIT = 1000;
/** Bars on a report chart. */
const CHART_ROWS = 12;

/**
 * Runs standard reports. A report is evaluated as three metrics queries —
 * the breakdown (table rows), the totals (with comparison) and the chart —
 * all through `MetricsService.evaluate`, so scope, currency and revenue rules
 * are the metrics layer's, not re-implemented here.
 */
@Injectable()
export class ReportsService {
  constructor(
    private readonly metrics: MetricsService,
    private readonly scopes: MetricsScopeService,
  ) {}

  list(): StandardReportSummary[] {
    const revenue = callerHas('report:revenue');
    return STANDARD_REPORTS.map((report) => {
      const sensitive = report.columns.filter((id) => getMetric(id)?.sensitive);
      return {
        key: report.key,
        name: report.name,
        description: report.description,
        category: report.category,
        available: revenue || sensitive.length < report.columns.length,
        partial: !revenue && sensitive.length > 0 && sensitive.length < report.columns.length,
      };
    });
  }

  async run(key: string, query: ReportRunQuery): Promise<ReportResult> {
    const report = requireReport(key);
    const tenantId = requireTenantId();
    const groupBy = query.groupBy ?? report.groupBy;
    if (!report.allowedGroupBy.includes(groupBy)) {
      throw new ValidationError(`${report.name} cannot be grouped by ${groupBy}.`, {
        fieldErrors: { groupBy: [`Pick one of: ${report.allowedGroupBy.join(', ')}`] },
      });
    }

    const { visible, hidden } = visibleColumns(report, query.clientSafe);
    if (visible.length === 0) {
      throw new ForbiddenError('This report shows revenue figures, which need revenue reporting access.');
    }

    const scope = await this.scopes.resolve(query.scope);
    this.scopes.assertUsersInScope(scope, query.userIds);
    const { calendar, settings } = await this.metrics.calendarFor(tenantId, scope.level, query.clock);
    const range = this.metrics.range(query.period, calendar, query.start, query.end);
    const comparison = comparisonRange(range, query.compare, calendar.timezone);

    const base: Evaluation = {
      tenantId,
      metricIds: [],
      range,
      comparison: null,
      calendar,
      settings,
      scope: { userIds: scope.userIds },
      filters: pickFilters(query),
      granularity: null,
      groupBy: null,
      limit: BREAKDOWN_LIMIT,
    };

    // Rows: only columns that support the chosen breakdown are broken down;
    // the rest show "—" per row but still total.
    const groupable = visible.filter((metric) => metric.dimensions.includes(groupBy));
    const [breakdown, totals] = await Promise.all([
      groupable.length
        ? this.metrics.evaluate({ ...base, metricIds: groupable.map((metric) => metric.id), groupBy })
        : Promise.resolve({ results: [] as MetricResult[], source: 'live' as const }),
      this.metrics.evaluate({ ...base, metricIds: visible.map((metric) => metric.id), comparison }),
    ]);

    const rows = mergeRows(visible, groupable, breakdown.results).slice(0, query.limit);

    // Chart.
    const chartMetrics = report.chart.metrics.filter((id) => visible.some((metric) => metric.id === id));
    let chart: ReportResult['chart'] = { type: report.chart.type, granularity: null, metrics: chartMetrics, points: [] };
    if (chartMetrics.length > 0) {
      if (report.chart.type === 'trend') {
        const granularity = query.granularity ?? report.chart.granularity ?? defaultGranularity(range);
        const series = await this.metrics.evaluate({ ...base, metricIds: chartMetrics, granularity });
        const first = series.results[0]?.series ?? [];
        chart = {
          ...chart,
          granularity,
          points: first.map((point, index) => ({
            key: point.bucket,
            label: point.bucket,
            values: series.results.map((result) => result.series?.[index]?.value ?? null),
          })),
        };
      } else if (report.chart.type === 'bar') {
        const indexes = chartMetrics.map((id) => visible.findIndex((metric) => metric.id === id));
        chart = {
          ...chart,
          points: rows.slice(0, CHART_ROWS).map((row) => ({
            key: row.key,
            label: row.label,
            values: indexes.map((index) => row.values[index] ?? null),
          })),
        };
      } else {
        chart = {
          ...chart,
          points: chartMetrics.map((id) => {
            const index = visible.findIndex((metric) => metric.id === id);
            return { key: id, label: getMetric(id)?.label ?? id, values: [totals.results[index]?.value ?? null] };
          }),
        };
      }
    }

    return {
      key: report.key,
      name: report.name,
      description: report.description,
      range: describeRange(range, query.period, calendar.timezone),
      comparisonRange: comparison ? describeRange(comparison, 'custom', calendar.timezone, query.compare) : null,
      timezone: calendar.timezone,
      currency: settings.currency,
      scope: scope.level,
      groupBy,
      columns: visible.map(toColumn),
      rows,
      totals: totals.results.map((result) => result.value),
      comparisonTotals: comparison ? totals.results.map((result) => result.comparison) : null,
      chart,
      hiddenColumns: hidden,
      generatedAt: new Date().toISOString(),
    };
  }
}

export function requireReport(key: string): StandardReportDefinition {
  const report = getStandardReport(key);
  if (!report) throw new NotFoundError('Report', key);
  return report;
}

function visibleColumns(
  report: StandardReportDefinition,
  clientSafe: boolean,
): { visible: MetricDefinition[]; hidden: string[] } {
  const revenue = callerHas('report:revenue');
  const visible: MetricDefinition[] = [];
  const hidden: string[] = [];
  for (const id of report.columns) {
    const metric = getMetric(id);
    if (!metric) continue;
    if (clientSafe && report.clientSafeExcludes?.includes(id)) continue;
    if (metric.sensitive && !revenue) {
      hidden.push(id);
      continue;
    }
    visible.push(metric);
  }
  return { visible, hidden };
}

function toColumn(metric: MetricDefinition): ReportColumn {
  return {
    metricId: metric.id,
    label: metric.label,
    unit: metric.unit,
    higherIsBetter: metric.higherIsBetter,
    formula: metric.formula,
  };
}

/** One row per breakdown key across every groupable column, largest first by the first column. */
function mergeRows(visible: MetricDefinition[], groupable: MetricDefinition[], results: MetricResult[]): ReportRow[] {
  const labels = new Map<string, string>();
  const values = new Map<string, Map<string, number | null>>();
  results.forEach((result, index) => {
    const metric = groupable[index];
    if (!metric) return;
    for (const row of result.breakdown ?? []) {
      if (!labels.has(row.key)) labels.set(row.key, row.label);
      const byMetric = values.get(row.key) ?? new Map<string, number | null>();
      byMetric.set(metric.id, row.value);
      values.set(row.key, byMetric);
    }
  });
  const groupableIds = new Set(groupable.map((metric) => metric.id));
  const rows: ReportRow[] = [...labels.entries()].map(([key, label]) => ({
    key,
    label,
    values: visible.map((metric) => {
      if (!groupableIds.has(metric.id)) return null;
      const value = values.get(key)?.get(metric.id);
      // A key missing from an additive column's breakdown had no facts: zero.
      if (value === undefined) return metric.kind === 'count' || metric.kind === 'sum' ? 0 : null;
      return value;
    }),
  }));
  const sortIndex = visible.findIndex((metric) => groupableIds.has(metric.id));
  return rows.sort((a, b) => {
    const left = a.values[sortIndex] ?? -Infinity;
    const right = b.values[sortIndex] ?? -Infinity;
    return right - left || a.label.localeCompare(b.label);
  });
}
