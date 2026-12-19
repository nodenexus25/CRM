'use client';

import { useMemo } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

import { formatMetricValue, type ReportColumn, type ReportResult } from '@talentflow/types';

import { ORDINAL_COLORS, SERIES_COLORS } from '@/components/dashboards/metrics-client';
import { compact, shortBucket } from '@/components/dashboards/widget-renderer';

const AXIS_TICK = { fontSize: 11, fill: 'hsl(var(--muted-foreground))' };

interface ReportChartProps {
  result: ReportResult;
  /** Bar clicked on a breakdown chart: drill into that row. */
  onBarClick?: (metricId: string, rowKey: string, rowLabel: string) => void;
}

/**
 * The chart above a report table. Every metric on it shares one unit (the
 * catalogue check enforces that), so there is only ever one value axis.
 */
export function ReportChart({ result, onBarClick }: ReportChartProps) {
  const { chart, currency } = result;
  const metrics = useMemo(
    () =>
      chart.metrics
        .map((id) => result.columns.find((column) => column.metricId === id))
        .filter((column): column is ReportColumn => Boolean(column)),
    [chart.metrics, result.columns],
  );
  const unit = metrics[0]?.unit ?? 'count';
  const format = (value: number) => formatMetricValue(value, unit, currency);
  const labelFor = (id: string) => metrics.find((metric) => metric.metricId === id)?.label ?? id;

  if (metrics.length === 0 || chart.points.length === 0) {
    return (
      <div className="flex h-64 items-center justify-center rounded-md border border-dashed">
        <p className="text-sm text-muted-foreground">Nothing to chart in this period.</p>
      </div>
    );
  }

  if (chart.type === 'funnel') {
    const data = chart.points.map((point, index) => ({
      key: point.key,
      label: point.label,
      value: point.values[0] ?? 0,
      ofPrevious:
        index > 0 && (chart.points[index - 1]?.values[0] ?? 0) > 0
          ? (point.values[0] ?? 0) / (chart.points[index - 1]?.values[0] ?? 1)
          : null,
    }));
    return (
      <div className="h-64" role="img" aria-label={`${result.name} funnel`}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} layout="vertical" margin={{ top: 4, right: 16, bottom: 0, left: 0 }} barCategoryGap={6}>
            <CartesianGrid horizontal={false} stroke="hsl(var(--border))" />
            <XAxis type="number" tick={AXIS_TICK} tickLine={false} axisLine={false} tickFormatter={(value: number) => compact(value, 'count', currency)} />
            <YAxis type="category" dataKey="label" tick={AXIS_TICK} tickLine={false} axisLine={false} width={140} />
            <Tooltip
              cursor={{ fill: 'hsl(var(--muted))' }}
              contentStyle={{ fontSize: 12 }}
              formatter={(value: number, _name: string, item: { payload?: { ofPrevious: number | null } }) => {
                const share = item.payload?.ofPrevious;
                return [share === null || share === undefined ? format(value) : `${format(value)} (${Math.round(share * 100)}% of previous)`, 'Count'];
              }}
            />
            <Bar dataKey="value" radius={[0, 4, 4, 0]}>
              {data.map((entry, index) => (
                <Cell key={entry.key} fill={ORDINAL_COLORS[Math.min(index, ORDINAL_COLORS.length - 1)]} />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
    );
  }

  const data = chart.points.map((point) => ({
    key: point.key,
    label: chart.type === 'trend' ? shortBucket(point.label, chart.granularity) : point.label,
    ...Object.fromEntries(metrics.map((metric, index) => [metric.metricId, point.values[index] ?? null])),
  }));

  return (
    <div className="flex flex-col gap-2">
      {metrics.length > 1 ? (
        <ul className="flex flex-wrap gap-x-4 gap-y-1" aria-label="Legend">
          {metrics.map((metric, index) => (
            <li key={metric.metricId} className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
              <span className="inline-block size-2 rounded-full" style={{ background: SERIES_COLORS[index] }} aria-hidden="true" />
              {metric.label}
            </li>
          ))}
        </ul>
      ) : null}
      <div className="h-64" role="img" aria-label={`${result.name} chart`}>
        <ResponsiveContainer width="100%" height="100%">
          {chart.type === 'trend' ? (
            <LineChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
              <CartesianGrid vertical={false} stroke="hsl(var(--border))" />
              <XAxis dataKey="label" tick={AXIS_TICK} tickLine={false} axisLine={false} minTickGap={16} />
              <YAxis tick={AXIS_TICK} tickLine={false} axisLine={false} width={56} tickFormatter={(value: number) => compact(value, unit, currency)} />
              <Tooltip contentStyle={{ fontSize: 12 }} formatter={(value: number, name: string) => [format(value), labelFor(name)]} />
              {metrics.map((metric, index) => (
                <Line
                  key={metric.metricId}
                  type="monotone"
                  dataKey={metric.metricId}
                  name={metric.metricId}
                  stroke={SERIES_COLORS[index]}
                  strokeWidth={2}
                  dot={false}
                  activeDot={{ r: 4 }}
                  connectNulls
                />
              ))}
            </LineChart>
          ) : (
            <BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} barCategoryGap="20%" barGap={2}>
              <CartesianGrid vertical={false} stroke="hsl(var(--border))" />
              <XAxis dataKey="label" tick={AXIS_TICK} tickLine={false} axisLine={false} interval={0} height={40} tickFormatter={(value: string) => (value.length > 14 ? `${value.slice(0, 13)}…` : value)} />
              <YAxis tick={AXIS_TICK} tickLine={false} axisLine={false} width={56} tickFormatter={(value: number) => compact(value, unit, currency)} />
              <Tooltip cursor={{ fill: 'hsl(var(--muted))' }} contentStyle={{ fontSize: 12 }} formatter={(value: number, name: string) => [format(value), labelFor(name)]} />
              {metrics.map((metric, index) => (
                <Bar
                  key={metric.metricId}
                  dataKey={metric.metricId}
                  name={metric.metricId}
                  fill={SERIES_COLORS[index]}
                  radius={[4, 4, 0, 0]}
                  className={onBarClick ? 'cursor-pointer' : undefined}
                  onClick={(entry: { key?: string; label?: string }) => {
                    if (onBarClick && entry.key) onBarClick(metric.metricId, entry.key, entry.label ?? entry.key);
                  }}
                />
              ))}
            </BarChart>
          )}
        </ResponsiveContainer>
      </div>
    </div>
  );
}
