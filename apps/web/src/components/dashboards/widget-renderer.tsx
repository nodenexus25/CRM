'use client';

import { ArrowDownRight, ArrowUpRight, Lock, Minus, Table2, TrendingUp } from 'lucide-react';
import Link from 'next/link';
import { useMemo, useState, type ReactNode } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

import {
  formatMetricValue,
  type DashboardFilters,
  type MetricCatalogueItem,
  type MetricQueryResponse,
  type MetricResult,
  type MetricUnit,
  type Widget,
} from '@talentflow/types';
import { cn } from '@talentflow/ui';

import { MyDayPanel } from '@/components/tasks/my-day-panel';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

import { ORDINAL_COLORS, SERIES_COLORS, useMetricRecords, useWidgetData } from './metrics-client';

export interface DrillRequest {
  metricId: string;
  title: string;
  dimension?: { groupBy: string; key: string; label: string };
  part?: 'numerator' | 'denominator';
  /** The period the clicked widget showed (its override, else the dashboard's). */
  period?: string;
}

interface WidgetRendererProps {
  widget: Widget;
  filters: DashboardFilters;
  catalogue: Map<string, MetricCatalogueItem>;
  onDrill: (request: DrillRequest) => void;
  /** TV mode refreshes on a timer. */
  refetchMs?: number;
  /** In edit mode the grid owns pointer events; data still loads. */
  editing?: boolean;
}

interface ChartRow {
  key: string;
  label: string;
  values: (number | null)[];
}

const AXIS_TICK = { fontSize: 11, fill: 'hsl(var(--muted-foreground))' };

export function compact(value: number, unit: MetricUnit, currency: string): string {
  if (unit === 'money') {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency, notation: 'compact', maximumFractionDigits: 1 }).format(
      value / 100,
    );
  }
  if (unit === 'percent') return `${Math.round(value * 100)}%`;
  return new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(value);
}

export function shortBucket(bucket: string, granularity: string | null): string {
  const [year, month, day] = bucket.split('-').map(Number) as [number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (granularity === 'month' || granularity === 'quarter') {
    return date.toLocaleDateString(undefined, { month: 'short', year: '2-digit', timeZone: 'UTC' });
  }
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' });
}

/** Renders one widget: loads its metrics query and draws it by type. */
export function WidgetRenderer({ widget, filters, catalogue, onDrill: drillTo, refetchMs, editing }: WidgetRendererProps) {
  const onDrill = (request: DrillRequest) => drillTo({ ...request, period: widget.period ?? filters.period });
  const definitions = widget.metrics.map((id) => catalogue.get(id));
  const locked = definitions.some((definition) => definition && !definition.available);
  const isMyDay = widget.type === 'list' && widget.listSource === 'my_day';
  const isRecordList = widget.type === 'list' && !isMyDay;

  const data = useWidgetData(widget, filters, {
    enabled: !locked && !isMyDay && !isRecordList && catalogue.size > 0,
    refetchMs,
  });

  if (isMyDay) return <MyDayPanel />;

  if (locked) {
    return (
      <WidgetFrame title={widget.title}>
        <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
          <Lock className="size-5 text-muted-foreground" aria-hidden="true" />
          <p className="text-xs text-muted-foreground">Revenue figures need revenue reporting access.</p>
        </div>
      </WidgetFrame>
    );
  }

  if (isRecordList) {
    return (
      <WidgetFrame title={widget.title}>
        <RecordList widget={widget} filters={filters} onDrill={onDrill} refetchMs={refetchMs} />
      </WidgetFrame>
    );
  }

  if (data.isPending) {
    return (
      <WidgetFrame title={widget.title}>
        <Skeleton className="h-full min-h-16 w-full" />
      </WidgetFrame>
    );
  }
  if (data.isError) {
    return (
      <WidgetFrame title={widget.title}>
        <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
          <p className="text-xs text-muted-foreground">
            {data.error instanceof Error ? data.error.message : 'Could not load this widget.'}
          </p>
          <Button variant="outline" size="sm" onClick={() => void data.refetch()}>
            Retry
          </Button>
        </div>
      </WidgetFrame>
    );
  }

  const response = data.data;
  const metric = definitions[0];
  if (!metric) return <WidgetFrame title={widget.title}>Unknown metric</WidgetFrame>;

  switch (widget.type) {
    case 'kpi':
      return <KpiWidget widget={widget} response={response} metric={metric} onDrill={onDrill} editing={editing} />;
    case 'trend':
    case 'bar':
      return <ChartWidget widget={widget} response={response} definitions={definitions} onDrill={onDrill} />;
    case 'funnel':
      return <FunnelWidget widget={widget} response={response} definitions={definitions} onDrill={onDrill} />;
    case 'leaderboard':
      return <LeaderboardWidget widget={widget} response={response} metric={metric} onDrill={onDrill} />;
    case 'donut':
      return <DonutWidget widget={widget} response={response} metric={metric} onDrill={onDrill} />;
    case 'table':
      return <TableWidget widget={widget} response={response} definitions={definitions} onDrill={onDrill} />;
    default:
      return null;
  }
}

export function WidgetFrame({
  title,
  children,
  actions,
  subtitle,
}: {
  title: string;
  children: ReactNode;
  actions?: ReactNode;
  subtitle?: string;
}) {
  return (
    <section className="flex h-full min-h-0 flex-col rounded-lg border border-border bg-card p-4 shadow-sm" aria-label={title}>
      <header className="mb-2 flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="truncate text-sm font-medium">{title}</h3>
          {subtitle ? <p className="truncate text-2xs text-muted-foreground">{subtitle}</p> : null}
        </div>
        {actions}
      </header>
      <div className="min-h-0 flex-1">{children}</div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// KPI
// ---------------------------------------------------------------------------

function KpiWidget({
  widget,
  response,
  metric,
  onDrill,
  editing,
}: {
  widget: Widget;
  response: MetricQueryResponse;
  metric: MetricCatalogueItem;
  onDrill: (request: DrillRequest) => void;
  editing?: boolean;
}) {
  const result = response.results[0];
  const value = result?.value ?? null;
  const change = result?.change ?? null;
  const good = change === null || change === 0 ? null : (change > 0) === metric.higherIsBetter;
  const Icon = change === null || change === 0 ? Minus : change > 0 ? ArrowUpRight : ArrowDownRight;

  return (
    <WidgetFrame title={widget.title} subtitle={response.range.label}>
      <button
        type="button"
        disabled={editing}
        onClick={() => onDrill({ metricId: metric.id, title: widget.title })}
        className="flex h-full w-full flex-col items-start justify-end gap-1 rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        title={`${metric.description} — ${metric.formula}. Select to see the records.`}
      >
        <span className="text-2xl font-semibold tabular-nums tracking-tight">
          {formatMetricValue(value, metric.unit, response.currency)}
        </span>
        {response.comparisonRange ? (
          <span
            className={cn(
              'inline-flex items-center gap-1 text-xs',
              good === null ? 'text-muted-foreground' : good ? 'text-success' : 'text-destructive',
            )}
          >
            <Icon className="size-3.5" aria-hidden="true" />
            {change === null ? 'No comparison' : `${change > 0 ? '+' : ''}${Math.round(change * 1000) / 10}%`}
            <span className="text-muted-foreground">
              vs {formatMetricValue(result?.comparison ?? null, metric.unit, response.currency)}
            </span>
          </span>
        ) : null}
      </button>
    </WidgetFrame>
  );
}

// ---------------------------------------------------------------------------
// Trend & bar
// ---------------------------------------------------------------------------

function TableToggle({ showTable, onToggle }: { showTable: boolean; onToggle: () => void }) {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-pressed={showTable}
      aria-label={showTable ? 'Show as chart' : 'Show as table'}
      title={showTable ? 'Show as chart' : 'Show as table'}
      onClick={onToggle}
    >
      {showTable ? <TrendingUp className="size-4" aria-hidden="true" /> : <Table2 className="size-4" aria-hidden="true" />}
    </Button>
  );
}

function rowsFromSeries(results: MetricResult[], granularity: string | null): ChartRow[] {
  const first = results[0]?.series ?? [];
  return first.map((point, index) => ({
    key: point.bucket,
    label: shortBucket(point.bucket, granularity),
    values: results.map((result) => result.series?.[index]?.value ?? null),
  }));
}

function rowsFromBreakdown(results: MetricResult[]): ChartRow[] {
  const order: string[] = [];
  const labels = new Map<string, string>();
  for (const result of results) {
    for (const row of result.breakdown ?? []) {
      if (!labels.has(row.key)) {
        order.push(row.key);
        labels.set(row.key, row.label);
      }
    }
  }
  return order.map((key) => ({
    key,
    label: labels.get(key) ?? key,
    values: results.map((result) => result.breakdown?.find((row) => row.key === key)?.value ?? null),
  }));
}

function ChartWidget({
  widget,
  response,
  definitions,
  onDrill,
}: {
  widget: Widget;
  response: MetricQueryResponse;
  definitions: (MetricCatalogueItem | undefined)[];
  onDrill: (request: DrillRequest) => void;
}) {
  const [showTable, setShowTable] = useState(false);
  const metrics = definitions.filter((definition): definition is MetricCatalogueItem => Boolean(definition));
  const unit = metrics[0]?.unit ?? 'count';
  const byDimension = Boolean(response.groupBy);
  const rows = byDimension ? rowsFromBreakdown(response.results) : rowsFromSeries(response.results, response.granularity);
  const chartData = rows.map((row) => ({
    key: row.key,
    label: row.label,
    ...Object.fromEntries(metrics.map((metric, index) => [metric.id, row.values[index]])),
  }));
  const format = (value: number) => formatMetricValue(value, unit, response.currency);

  return (
    <WidgetFrame
      title={widget.title}
      subtitle={response.range.label}
      actions={<TableToggle showTable={showTable} onToggle={() => setShowTable((value) => !value)} />}
    >
      {rows.length === 0 ? (
        <EmptyWidget />
      ) : showTable ? (
        <DataGrid rows={rows} metrics={metrics} currency={response.currency} dimensionLabel={byDimension ? 'Name' : 'Period'} />
      ) : (
        <div className="flex h-full flex-col">
          {metrics.length > 1 ? <Legend metrics={metrics} /> : null}
          <div className="min-h-0 flex-1">
            <ResponsiveContainer width="100%" height="100%">
              {widget.type === 'trend' ? (
                <LineChart data={chartData} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                  <CartesianGrid vertical={false} stroke="hsl(var(--border))" />
                  <XAxis dataKey="label" tick={AXIS_TICK} tickLine={false} axisLine={false} minTickGap={16} />
                  <YAxis
                    tick={AXIS_TICK}
                    tickLine={false}
                    axisLine={false}
                    width={48}
                    tickFormatter={(value: number) => compact(value, unit, response.currency)}
                  />
                  <Tooltip
                    formatter={(value: number, name: string) => [format(value), metrics.find((m) => m.id === name)?.label ?? name]}
                    contentStyle={{ fontSize: 12 }}
                  />
                  {metrics.map((metric, index) => (
                    <Line
                      key={metric.id}
                      type="monotone"
                      dataKey={metric.id}
                      name={metric.id}
                      stroke={SERIES_COLORS[index]}
                      strokeWidth={2}
                      dot={false}
                      activeDot={{ r: 4 }}
                      connectNulls
                    />
                  ))}
                </LineChart>
              ) : (
                <BarChart
                  data={chartData}
                  layout={byDimension ? 'vertical' : 'horizontal'}
                  margin={{ top: 8, right: 8, bottom: 0, left: 0 }}
                  barCategoryGap={byDimension ? 6 : '20%'}
                >
                  <CartesianGrid vertical={!byDimension ? false : true} horizontal={!byDimension} stroke="hsl(var(--border))" />
                  {byDimension ? (
                    <>
                      <XAxis type="number" tick={AXIS_TICK} tickLine={false} axisLine={false} tickFormatter={(value: number) => compact(value, unit, response.currency)} />
                      <YAxis type="category" dataKey="label" tick={AXIS_TICK} tickLine={false} axisLine={false} width={110} />
                    </>
                  ) : (
                    <>
                      <XAxis dataKey="label" tick={AXIS_TICK} tickLine={false} axisLine={false} minTickGap={16} />
                      <YAxis tick={AXIS_TICK} tickLine={false} axisLine={false} width={48} tickFormatter={(value: number) => compact(value, unit, response.currency)} />
                    </>
                  )}
                  <Tooltip
                    cursor={{ fill: 'hsl(var(--muted))' }}
                    formatter={(value: number, name: string) => [format(value), metrics.find((m) => m.id === name)?.label ?? name]}
                    contentStyle={{ fontSize: 12 }}
                  />
                  {metrics.map((metric, index) => (
                    <Bar
                      key={metric.id}
                      dataKey={metric.id}
                      name={metric.id}
                      fill={SERIES_COLORS[index]}
                      radius={byDimension ? [0, 4, 4, 0] : [4, 4, 0, 0]}
                      stroke="hsl(var(--card))"
                      strokeWidth={byDimension ? 0 : 1}
                      className={byDimension ? 'cursor-pointer' : undefined}
                      onClick={(entry: { key?: string; label?: string }) => {
                        if (!byDimension || !response.groupBy || !entry.key) return;
                        onDrill({
                          metricId: metric.id,
                          title: `${metric.label} · ${entry.label ?? entry.key}`,
                          dimension: { groupBy: response.groupBy, key: entry.key, label: entry.label ?? entry.key },
                        });
                      }}
                    />
                  ))}
                </BarChart>
              )}
            </ResponsiveContainer>
          </div>
        </div>
      )}
    </WidgetFrame>
  );
}

function Legend({ metrics }: { metrics: MetricCatalogueItem[] }) {
  return (
    <ul className="mb-1 flex flex-wrap gap-x-3 gap-y-1" aria-label="Legend">
      {metrics.map((metric, index) => (
        <li key={metric.id} className="inline-flex items-center gap-1.5 text-2xs text-muted-foreground">
          <span className="inline-block size-2 rounded-full" style={{ background: SERIES_COLORS[index] }} aria-hidden="true" />
          {metric.label}
        </li>
      ))}
    </ul>
  );
}

function DataGrid({
  rows,
  metrics,
  currency,
  dimensionLabel,
  onRowClick,
}: {
  rows: ChartRow[];
  metrics: MetricCatalogueItem[];
  currency: string;
  dimensionLabel: string;
  onRowClick?: (row: ChartRow, metricIndex: number) => void;
}) {
  return (
    <div className="h-full overflow-auto">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{dimensionLabel}</TableHead>
            {metrics.map((metric) => (
              <TableHead key={metric.id} className="text-right">
                {metric.label}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={row.key}>
              <TableCell className="max-w-48 truncate text-xs">{row.label}</TableCell>
              {metrics.map((metric, index) => (
                <TableCell key={metric.id} className="text-right text-xs tabular-nums">
                  {onRowClick ? (
                    <button
                      type="button"
                      className="hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      onClick={() => onRowClick(row, index)}
                    >
                      {formatMetricValue(row.values[index] ?? null, metric.unit, currency)}
                    </button>
                  ) : (
                    formatMetricValue(row.values[index] ?? null, metric.unit, currency)
                  )}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function EmptyWidget() {
  return (
    <div className="flex h-full items-center justify-center">
      <p className="text-xs text-muted-foreground">Nothing in this period yet.</p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Funnel
// ---------------------------------------------------------------------------

function FunnelWidget({
  widget,
  response,
  definitions,
  onDrill,
}: {
  widget: Widget;
  response: MetricQueryResponse;
  definitions: (MetricCatalogueItem | undefined)[];
  onDrill: (request: DrillRequest) => void;
}) {
  const steps = response.results.map((result, index) => ({ result, metric: definitions[index] }));
  const top = Math.max(1, ...steps.map((step) => step.result.value ?? 0));
  return (
    <WidgetFrame title={widget.title} subtitle={response.range.label}>
      <ol className="flex h-full flex-col justify-center gap-2">
        {steps.map(({ result, metric }, index) => {
          if (!metric) return null;
          const value = result.value ?? 0;
          const previous = index > 0 ? (steps[index - 1]!.result.value ?? 0) : null;
          const conversion = previous ? value / previous : null;
          return (
            <li key={metric.id}>
              <button
                type="button"
                onClick={() => onDrill({ metricId: metric.id, title: metric.label })}
                className="group w-full text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <div className="mb-0.5 flex items-baseline justify-between gap-2 text-xs">
                  <span className="truncate">{metric.label}</span>
                  <span className="tabular-nums">
                    {formatMetricValue(value, metric.unit, response.currency)}
                    {conversion !== null ? (
                      <span className="ml-1.5 text-2xs text-muted-foreground">{Math.round(conversion * 100)}% of previous</span>
                    ) : null}
                  </span>
                </div>
                <div className="h-3 w-full rounded-sm bg-muted">
                  <div
                    className="h-3 rounded-sm transition-[width] group-hover:opacity-90"
                    style={{ width: `${Math.max(2, (value / top) * 100)}%`, background: ORDINAL_COLORS[Math.min(index, ORDINAL_COLORS.length - 1)] }}
                  />
                </div>
              </button>
            </li>
          );
        })}
      </ol>
    </WidgetFrame>
  );
}

// ---------------------------------------------------------------------------
// Leaderboard
// ---------------------------------------------------------------------------

function LeaderboardWidget({
  widget,
  response,
  metric,
  onDrill,
}: {
  widget: Widget;
  response: MetricQueryResponse;
  metric: MetricCatalogueItem;
  onDrill: (request: DrillRequest) => void;
}) {
  const rows = response.results[0]?.breakdown ?? [];
  const top = Math.max(1, ...rows.map((row) => row.value ?? 0));
  return (
    <WidgetFrame title={widget.title} subtitle={response.range.label}>
      {rows.length === 0 ? (
        <EmptyWidget />
      ) : (
        <ol className="h-full space-y-1.5 overflow-auto pr-1">
          {rows.map((row, index) => (
            <li key={row.key}>
              <button
                type="button"
                onClick={() =>
                  onDrill({
                    metricId: metric.id,
                    title: `${metric.label} · ${row.label}`,
                    dimension: { groupBy: response.groupBy ?? 'user', key: row.key, label: row.label },
                  })
                }
                className="grid w-full grid-cols-[1.25rem_1fr_auto] items-center gap-2 rounded-sm text-left text-xs hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="tabular-nums text-muted-foreground">{index + 1}</span>
                <span className="min-w-0">
                  <span className="block truncate">{row.label}</span>
                  <span className="mt-0.5 block h-1.5 rounded-full bg-muted">
                    <span
                      className="block h-1.5 rounded-full"
                      style={{ width: `${Math.max(2, ((row.value ?? 0) / top) * 100)}%`, background: SERIES_COLORS[0] }}
                    />
                  </span>
                </span>
                <span className="tabular-nums">{formatMetricValue(row.value, metric.unit, response.currency)}</span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </WidgetFrame>
  );
}

// ---------------------------------------------------------------------------
// Donut
// ---------------------------------------------------------------------------

const MAX_SLICES = 7;

function DonutWidget({
  widget,
  response,
  metric,
  onDrill,
}: {
  widget: Widget;
  response: MetricQueryResponse;
  metric: MetricCatalogueItem;
  onDrill: (request: DrillRequest) => void;
}) {
  const [showTable, setShowTable] = useState(false);
  const result = response.results[0];
  const slices = useMemo(() => {
    const rows = (result?.breakdown ?? []).filter((row) => (row.value ?? 0) > 0);
    const shown = rows.slice(0, MAX_SLICES);
    const shownTotal = shown.reduce((sum, row) => sum + (row.value ?? 0), 0);
    const other = Math.max(0, (result?.value ?? shownTotal) - shownTotal);
    // Colour follows the entity: slots are assigned in label order, so a
    // re-ranking does not repaint a slice.
    const colourOrder = [...shown].sort((a, b) => a.label.localeCompare(b.label)).map((row) => row.key);
    const list: { key: string; label: string; value: number; color: string; drillable: boolean }[] = shown.map((row) => ({
      key: row.key,
      label: row.label,
      value: row.value ?? 0,
      color: SERIES_COLORS[colourOrder.indexOf(row.key)]!,
      drillable: true,
    }));
    if (other > 0) list.push({ key: '__other__', label: 'Other', value: other, color: 'hsl(var(--muted-foreground))', drillable: false });
    return list;
  }, [result]);
  const total = slices.reduce((sum, slice) => sum + slice.value, 0);

  const drill = (key: string, label: string) =>
    onDrill({
      metricId: metric.id,
      title: `${metric.label} · ${label}`,
      dimension: { groupBy: response.groupBy ?? 'client', key, label },
    });

  return (
    <WidgetFrame
      title={widget.title}
      subtitle={response.range.label}
      actions={<TableToggle showTable={showTable} onToggle={() => setShowTable((value) => !value)} />}
    >
      {slices.length === 0 ? (
        <EmptyWidget />
      ) : showTable ? (
        <DataGrid
          rows={slices.map((slice) => ({ key: slice.key, label: slice.label, values: [slice.value] }))}
          metrics={[metric]}
          currency={response.currency}
          dimensionLabel="Name"
        />
      ) : (
        <div className="grid h-full grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-center gap-3">
          <div className="h-full min-h-24">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={slices}
                  dataKey="value"
                  nameKey="label"
                  innerRadius="58%"
                  outerRadius="92%"
                  paddingAngle={1}
                  stroke="hsl(var(--card))"
                  strokeWidth={2}
                  onClick={(entry: { key?: string; label?: string; drillable?: boolean }) => {
                    if (entry.drillable && entry.key) drill(entry.key, entry.label ?? entry.key);
                  }}
                >
                  {slices.map((slice) => (
                    <Cell key={slice.key} fill={slice.color} className={slice.drillable ? 'cursor-pointer' : undefined} />
                  ))}
                </Pie>
                <Tooltip
                  formatter={(value: number) => formatMetricValue(value, metric.unit, response.currency)}
                  contentStyle={{ fontSize: 12 }}
                />
              </PieChart>
            </ResponsiveContainer>
          </div>
          <ul className="space-y-1 overflow-auto text-xs" aria-label="Legend">
            {slices.map((slice) => (
              <li key={slice.key} className="flex items-center justify-between gap-2">
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <span className="inline-block size-2 shrink-0 rounded-full" style={{ background: slice.color }} aria-hidden="true" />
                  <span className="truncate">{slice.label}</span>
                </span>
                <span className="tabular-nums text-muted-foreground">{total ? Math.round((slice.value / total) * 100) : 0}%</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </WidgetFrame>
  );
}

// ---------------------------------------------------------------------------
// Table
// ---------------------------------------------------------------------------

function TableWidget({
  widget,
  response,
  definitions,
  onDrill,
}: {
  widget: Widget;
  response: MetricQueryResponse;
  definitions: (MetricCatalogueItem | undefined)[];
  onDrill: (request: DrillRequest) => void;
}) {
  const metrics = definitions.filter((definition): definition is MetricCatalogueItem => Boolean(definition));
  const rows = rowsFromBreakdown(response.results);
  return (
    <WidgetFrame title={widget.title} subtitle={response.range.label}>
      {rows.length === 0 ? (
        <EmptyWidget />
      ) : (
        <DataGrid
          rows={rows}
          metrics={metrics}
          currency={response.currency}
          dimensionLabel="Name"
          onRowClick={(row, index) => {
            const metric = metrics[index];
            if (!metric || !response.groupBy) return;
            onDrill({
              metricId: metric.id,
              title: `${metric.label} · ${row.label}`,
              dimension: { groupBy: response.groupBy, key: row.key, label: row.label },
            });
          }}
        />
      )}
    </WidgetFrame>
  );
}

// ---------------------------------------------------------------------------
// Record list
// ---------------------------------------------------------------------------

function RecordList({
  widget,
  filters,
  onDrill,
  refetchMs,
}: {
  widget: Widget;
  filters: DashboardFilters;
  onDrill: (request: DrillRequest) => void;
  refetchMs?: number;
}) {
  const metricId = widget.metrics[0];
  const records = useMetricRecords(
    metricId
      ? { metricId, period: widget.period ?? filters.period, scope: filters.scope, pageSize: widget.limit ?? 8 }
      : null,
    refetchMs,
  );
  if (!metricId) return <EmptyWidget />;
  if (records.isPending) return <Skeleton className="h-full w-full" />;
  if (records.isError) return <p className="text-xs text-muted-foreground">Could not load these records.</p>;
  const items = records.data.items;
  if (items.length === 0) return <EmptyWidget />;
  return (
    <div className="flex h-full flex-col">
      <ul className="min-h-0 flex-1 divide-y divide-border overflow-auto">
        {items.map((item) => (
          <li key={`${item.entityId}-${item.occurredAt}`} className="flex items-center justify-between gap-3 py-1.5 text-xs">
            <span className="min-w-0">
              {item.href ? (
                <Link href={item.href} className="block truncate font-medium hover:text-primary hover:underline">
                  {item.label}
                </Link>
              ) : (
                <span className="block truncate font-medium">{item.label}</span>
              )}
              <span className="block truncate text-2xs text-muted-foreground">
                {[item.sublabel, item.user?.fullName].filter(Boolean).join(' · ')}
              </span>
            </span>
            <time className="shrink-0 text-2xs text-muted-foreground" dateTime={item.occurredAt}>
              {new Date(item.occurredAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}
            </time>
          </li>
        ))}
      </ul>
      {records.data.meta.total > items.length ? (
        <button
          type="button"
          className="mt-1 self-start text-2xs text-primary hover:underline"
          onClick={() => onDrill({ metricId, title: widget.title })}
        >
          View all {records.data.meta.total}
        </button>
      ) : null}
    </div>
  );
}
