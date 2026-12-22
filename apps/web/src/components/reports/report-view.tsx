'use client';

import { useMutation, useQuery } from '@tanstack/react-query';
import { ArrowDownRight, ArrowUpRight, CalendarClock, Download, EyeOff, Lock, Minus } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';

import {
  comparisonKeySchema,
  formatMetricValue,
  getStandardReport,
  METRIC_DIMENSION_LABELS,
  metricDimensionSchema,
  metricScopeSchema,
  PERIOD_LABELS,
  periodKeySchema,
  type ComparisonKey,
  type DashboardFilters,
  type MetricDimension,
  type MetricScope,
  type PeriodKey,
  type ReportColumn,
  type ReportExportFormat,
  type ReportResult,
  type SavedViewItem,
} from '@talentflow/types';
import { cn } from '@talentflow/ui';

import {
  COMPARISON_LABELS,
  PERIOD_OPTIONS,
  SCOPE_LABELS,
  useAllowedScopes,
} from '@/components/dashboards/dashboard-view';
import { DrilldownSheet } from '@/components/dashboards/drilldown-sheet';
import { useMetricCatalogue } from '@/components/dashboards/metrics-client';
import type { DrillRequest } from '@/components/dashboards/widget-renderer';
import { SavedViewsBar } from '@/components/saved-views/saved-views-bar';
import { PageHeader } from '@/components/shell/page-header';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { EmptyState } from '@/components/ui/empty-state';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { apiDownload, api } from '@/lib/api-client';
import { ApiError } from '@/lib/api-error';
import { describeApiError } from '@/lib/api-error';
import { queryKeys } from '@/lib/query-keys';
import { useSession } from '@/providers/session-provider';

import { useBackgroundExport } from './background-export';
import { ReportChart } from './report-chart';
import { ScheduleDialog } from './schedule-dialog';

const EXPORT_LABELS: Record<ReportExportFormat, string> = {
  csv: 'CSV (spreadsheet-safe)',
  xlsx: 'Excel workbook',
  pdf: 'PDF',
};

interface ReportFilters {
  period: PeriodKey;
  compare: ComparisonKey;
  scope?: MetricScope;
  groupBy?: MetricDimension;
}

/** Reads the report's filters from the URL so every view is linkable. */
function useReportFilters(defaultPeriod: PeriodKey): [ReportFilters, (next: ReportFilters) => void] {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();

  const filters: ReportFilters = {
    period: periodKeySchema.safeParse(params.get('period')).data ?? defaultPeriod,
    compare: comparisonKeySchema.safeParse(params.get('compare')).data ?? 'previous_period',
    scope: metricScopeSchema.safeParse(params.get('scope')).data,
    groupBy: metricDimensionSchema.safeParse(params.get('groupBy')).data,
  };
  if (filters.period === 'custom') filters.period = defaultPeriod;

  const setFilters = (next: ReportFilters) => {
    const search = new URLSearchParams();
    search.set('period', next.period);
    search.set('compare', next.compare);
    if (next.scope) search.set('scope', next.scope);
    if (next.groupBy) search.set('groupBy', next.groupBy);
    router.replace(`${pathname}?${search.toString()}`, { scroll: false });
  };
  return [filters, setFilters];
}

export function ReportView({ reportKey }: { reportKey: string }) {
  const definition = getStandardReport(reportKey);
  if (!definition) {
    return (
      <EmptyState
        title="No such report"
        description="This report does not exist. Pick one from the report library."
        action={
          <Button asChild variant="outline">
            <Link href="/reports">Back to reports</Link>
          </Button>
        }
      />
    );
  }
  return <ReportScreen reportKey={reportKey} defaultPeriod={definition.defaultPeriod} />;
}

function ReportScreen({ reportKey, defaultPeriod }: { reportKey: string; defaultPeriod: PeriodKey }) {
  const definition = getStandardReport(reportKey)!;
  const [filters, setFilters] = useReportFilters(defaultPeriod);
  const allowedScopes = useAllowedScopes();
  const scope = filters.scope && allowedScopes.includes(filters.scope) ? filters.scope : allowedScopes[0];
  const groupBy = filters.groupBy && definition.allowedGroupBy.includes(filters.groupBy) ? filters.groupBy : definition.groupBy;
  const [clientSafe, setClientSafe] = useState(Boolean(definition.clientSafeExcludes?.length));
  const [activeViewId, setActiveViewId] = useState<string | null>(null);
  const [drill, setDrill] = useState<DrillRequest | null>(null);
  const { has } = useSession();
  const canExport = has('report:export');
  const canSchedule = has('report:schedule');
  const [scheduling, setScheduling] = useState(false);
  const background = useBackgroundExport();
  const catalogue = useMetricCatalogue();
  const catalogueMap = useMemo(() => new Map((catalogue.data ?? []).map((metric) => [metric.id, metric])), [catalogue.data]);

  const query = { period: filters.period, compare: filters.compare, scope, groupBy };
  const report = useQuery({
    queryKey: queryKeys.reports.run(reportKey, query),
    queryFn: () => api.get<ReportResult>(`/reports/${reportKey}`, { query }),
    staleTime: 60_000,
    retry: (count, error) => !(error instanceof ApiError && error.status < 500) && count < 2,
  });

  const download = useMutation({
    mutationFn: (format: ReportExportFormat) =>
      apiDownload(`/reports/${reportKey}/export`, {
        query: { ...query, format, clientSafe: definition.clientSafeExcludes?.length ? clientSafe : undefined },
        fallbackName: `${reportKey}.${format}`,
      }),
    onSuccess: (name) => toast.success(`Downloaded ${name}`),
    onError: (error) => toast.error(describeApiError(error, 'Could not export this report')),
  });

  const drillFilters: DashboardFilters = { period: filters.period as DashboardFilters['period'], compare: filters.compare, scope };

  const applyView = (view: SavedViewItem) => {
    const saved = view.filters;
    setActiveViewId(view.id);
    setFilters({
      period: periodKeySchema.safeParse(saved.period).data ?? defaultPeriod,
      compare: comparisonKeySchema.safeParse(saved.compare).data ?? 'previous_period',
      scope: metricScopeSchema.safeParse(saved.scope).data,
      groupBy: metricDimensionSchema.safeParse(saved.groupBy).data,
    });
  };

  const result = report.data;
  const forbidden = report.error instanceof ApiError && report.error.status === 403;

  return (
    <div className="space-y-5">
      <PageHeader
        title={definition.name}
        description={definition.description}
        breadcrumbs={[{ label: 'Reports', href: '/reports' }, { label: definition.name }]}
        actions={
          canExport || canSchedule ? (
            <div className="flex flex-wrap gap-2">
              {canSchedule ? (
                <Button variant="outline" onClick={() => setScheduling(true)}>
                  <CalendarClock className="size-4" aria-hidden="true" />
                  Schedule
                </Button>
              ) : null}
              {canExport ? (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="outline" disabled={!result || download.isPending}>
                      <Download className="size-4" aria-hidden="true" />
                      {download.isPending ? 'Preparing…' : 'Export'}
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    {(Object.keys(EXPORT_LABELS) as ReportExportFormat[]).map((format) => (
                      <DropdownMenuItem key={format} onSelect={() => download.mutate(format)}>
                        {EXPORT_LABELS[format]}
                      </DropdownMenuItem>
                    ))}
                    {filters.period !== 'custom' ? (
                      <>
                        <DropdownMenuSeparator />
                        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Export in the background</DropdownMenuLabel>
                        {(Object.keys(EXPORT_LABELS) as ReportExportFormat[]).map((format) => (
                          <DropdownMenuItem
                            key={`background-${format}`}
                            disabled={background.isPending}
                            onSelect={() =>
                              background.mutate({
                                source: 'standard',
                                reportKey,
                                params: {
                                  period: filters.period as Exclude<PeriodKey, 'custom'>,
                                  compare: filters.compare,
                                  scope,
                                  groupBy,
                                  clientSafe: Boolean(definition.clientSafeExcludes?.length) && clientSafe,
                                },
                                format,
                              })
                            }
                          >
                            {EXPORT_LABELS[format]}
                          </DropdownMenuItem>
                        ))}
                      </>
                    ) : null}
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : null}
            </div>
          ) : undefined
        }
      />

      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Report filters">
        <Select
          value={filters.period}
          onValueChange={(value) => {
            setActiveViewId(null);
            setFilters({ ...filters, period: value as PeriodKey });
          }}
        >
          <SelectTrigger className="w-44" aria-label="Period">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {PERIOD_OPTIONS.map((key) => (
              <SelectItem key={key} value={key}>
                {PERIOD_LABELS[key]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={filters.compare}
          onValueChange={(value) => {
            setActiveViewId(null);
            setFilters({ ...filters, compare: value as ComparisonKey });
          }}
        >
          <SelectTrigger className="w-52" aria-label="Comparison">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {(Object.keys(COMPARISON_LABELS) as ComparisonKey[]).map((key) => (
              <SelectItem key={key} value={key}>
                {COMPARISON_LABELS[key]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {allowedScopes.length > 1 ? (
          <Select
            value={scope}
            onValueChange={(value) => {
              setActiveViewId(null);
              setFilters({ ...filters, scope: value as MetricScope });
            }}
          >
            <SelectTrigger className="w-36" aria-label="Whose numbers">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {allowedScopes.map((option) => (
                <SelectItem key={option} value={option}>
                  {SCOPE_LABELS[option]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}
        {definition.allowedGroupBy.length > 1 ? (
          <Select
            value={groupBy}
            onValueChange={(value) => {
              setActiveViewId(null);
              setFilters({ ...filters, groupBy: value as MetricDimension });
            }}
          >
            <SelectTrigger className="w-40" aria-label="Rows by">
              <span className="text-muted-foreground">By</span>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {definition.allowedGroupBy.map((dimension) => (
                <SelectItem key={dimension} value={dimension}>
                  {METRIC_DIMENSION_LABELS[dimension]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}
        {definition.clientSafeExcludes?.length ? (
          <div className="ml-1 flex items-center gap-2">
            <Switch id="client-safe" checked={clientSafe} onCheckedChange={setClientSafe} />
            <Label htmlFor="client-safe" className="text-sm font-normal">
              Client-safe export
            </Label>
          </div>
        ) : null}
      </div>

      <SavedViewsBar
        entity={`REPORT:${reportKey}`}
        filters={{ period: filters.period, compare: filters.compare, scope, groupBy }}
        activeViewId={activeViewId}
        onApply={applyView}
        onClear={() => {
          setActiveViewId(null);
          setFilters({ period: defaultPeriod, compare: 'previous_period' });
        }}
      />

      {forbidden ? (
        <EmptyState
          icon={Lock}
          title="Revenue access needed"
          description="Every column in this report is a revenue figure. Ask a workspace admin for revenue reporting access."
        />
      ) : report.isError ? (
        <Alert variant="destructive">
          <AlertDescription>{describeApiError(report.error, 'This report could not be run.')}</AlertDescription>
        </Alert>
      ) : !result ? (
        <div className="space-y-3">
          <Skeleton className="h-64 w-full" />
          <Skeleton className="h-48 w-full" />
        </div>
      ) : (
        <ReportBody
          result={result}
          onDrill={(request) => setDrill({ ...request, period: filters.period })}
        />
      )}

      <DrilldownSheet request={drill} filters={drillFilters} catalogue={catalogueMap} onClose={() => setDrill(null)} />
      {scheduling ? (
        <ScheduleDialog
          source={{ source: 'standard', reportKey, period: filters.period === 'custom' ? 'last_week' : filters.period }}
          defaultName={definition.name}
          onClose={() => setScheduling(false)}
        />
      ) : null}
    </div>
  );
}

function ReportBody({ result, onDrill }: { result: ReportResult; onDrill: (request: DrillRequest) => void }) {
  const dimensionLabel = METRIC_DIMENSION_LABELS[result.groupBy];
  const comparison = result.comparisonTotals;

  const drillCell = (column: ReportColumn, row?: { key: string; label: string }) =>
    onDrill({
      metricId: column.metricId,
      title: row ? `${column.label} · ${row.label}` : column.label,
      dimension: row ? { groupBy: result.groupBy, key: row.key, label: row.label } : undefined,
    });

  return (
    <div className="space-y-5">
      <p className="text-xs text-muted-foreground">
        {result.range.label}
        {result.comparisonRange ? ` · compared with ${result.comparisonRange.label}` : ''} · {SCOPE_LABELS[result.scope]} ·{' '}
        {result.currency} · {result.timezone}
      </p>

      {result.hiddenColumns.length > 0 ? (
        <Alert>
          <EyeOff className="size-4" aria-hidden="true" />
          <AlertDescription>
            {result.hiddenColumns.length === 1 ? 'One revenue column is' : `${result.hiddenColumns.length} revenue columns are`} hidden:
            they need revenue reporting access.
          </AlertDescription>
        </Alert>
      ) : null}

      <section aria-label="Chart" className="rounded-lg border bg-card p-4">
        <ReportChart
          result={result}
          onBarClick={(metricId, key, label) => {
            const column = result.columns.find((entry) => entry.metricId === metricId);
            if (column && key !== '') drillCell(column, { key, label });
          }}
        />
      </section>

      <section aria-label="Report table" className="rounded-lg border bg-card">
        {result.rows.length === 0 ? (
          <p className="p-6 text-center text-sm text-muted-foreground">Nothing in this period yet.</p>
        ) : null}
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{dimensionLabel}</TableHead>
              {result.columns.map((column) => (
                <TableHead key={column.metricId} className="text-right" title={column.formula}>
                  {column.label}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {result.rows.map((row) => (
              <TableRow key={row.key || row.label}>
                <TableCell className="max-w-64 truncate font-medium">{row.label}</TableCell>
                {result.columns.map((column, index) => {
                  const value = row.values[index] ?? null;
                  return (
                    <TableCell key={column.metricId} className="text-right tabular-nums">
                      {value === null || row.key === '' ? (
                        formatMetricValue(value, column.unit, result.currency)
                      ) : (
                        <button
                          type="button"
                          className="rounded-sm hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          onClick={() => drillCell(column, row)}
                          aria-label={`${column.label} for ${row.label}: ${formatMetricValue(value, column.unit, result.currency)}. Show records`}
                        >
                          {formatMetricValue(value, column.unit, result.currency)}
                        </button>
                      )}
                    </TableCell>
                  );
                })}
              </TableRow>
            ))}
          </TableBody>
          <TableFooter>
            <TableRow>
              <TableCell className="font-semibold">Total</TableCell>
              {result.columns.map((column, index) => (
                <TableCell key={column.metricId} className="text-right font-semibold tabular-nums">
                  <button
                    type="button"
                    className="rounded-sm hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() => drillCell(column)}
                  >
                    {formatMetricValue(result.totals[index] ?? null, column.unit, result.currency)}
                  </button>
                </TableCell>
              ))}
            </TableRow>
            {comparison ? (
              <TableRow>
                <TableCell className="text-xs font-normal text-muted-foreground">{result.comparisonRange?.label ?? 'Comparison'}</TableCell>
                {result.columns.map((column, index) => (
                  <TableCell key={column.metricId} className="text-right text-xs font-normal">
                    <Change
                      current={result.totals[index] ?? null}
                      previous={comparison[index] ?? null}
                      column={column}
                      currency={result.currency}
                    />
                  </TableCell>
                ))}
              </TableRow>
            ) : null}
          </TableFooter>
        </Table>
      </section>
    </div>
  );
}

/** Previous value plus the direction of change, never colour alone. */
function Change({
  current,
  previous,
  column,
  currency,
}: {
  current: number | null;
  previous: number | null;
  column: ReportColumn;
  currency: string;
}) {
  const formatted = formatMetricValue(previous, column.unit, currency);
  if (current === null || previous === null || current === previous) {
    return (
      <span className="inline-flex items-center gap-1 text-muted-foreground">
        <Minus className="size-3" aria-hidden="true" />
        {formatted}
      </span>
    );
  }
  const up = current > previous;
  const good = up === column.higherIsBetter;
  const Icon = up ? ArrowUpRight : ArrowDownRight;
  return (
    <span
      className={cn('inline-flex items-center gap-1', good ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400')}
      title={`${up ? 'Up' : 'Down'} from ${formatted}`}
    >
      <Icon className="size-3" aria-hidden="true" />
      <span className="sr-only">{up ? 'Up from' : 'Down from'}</span>
      {formatted}
    </span>
  );
}
