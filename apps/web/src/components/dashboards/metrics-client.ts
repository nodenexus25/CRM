'use client';

import { useQuery } from '@tanstack/react-query';

import type {
  DashboardFilters,
  MetricCatalogueItem,
  MetricQueryResponse,
  MetricRecordsResponse,
  Widget,
} from '@talentflow/types';

import { api } from '@/lib/api-client';
import { queryKeys } from '@/lib/query-keys';

/** Chart series colours, in the validated order. Never cycled. */
export const SERIES_COLORS = [
  'var(--chart-1)',
  'var(--chart-2)',
  'var(--chart-3)',
  'var(--chart-4)',
  'var(--chart-5)',
  'var(--chart-6)',
  'var(--chart-7)',
  'var(--chart-8)',
] as const;

/** Ordinal ramp for funnels, darkest (first stage) first. */
export const ORDINAL_COLORS = [
  'var(--chart-seq-1)',
  'var(--chart-seq-2)',
  'var(--chart-seq-3)',
  'var(--chart-seq-4)',
  'var(--chart-seq-5)',
  'var(--chart-seq-6)',
] as const;

export function useMetricCatalogue(enabled = true) {
  return useQuery({
    queryKey: queryKeys.metrics.catalogue,
    queryFn: () => api.get<MetricCatalogueItem[]>('/metrics/catalogue'),
    enabled,
    staleTime: 10 * 60_000,
  });
}

/** The metrics query a widget sends, given the dashboard's current filters. */
export function widgetQuery(widget: Widget, filters: DashboardFilters): Record<string, string | number | undefined> {
  const series = widget.type === 'trend' || (widget.type === 'bar' && !widget.groupBy);
  return {
    metrics: widget.metrics.join(','),
    period: widget.period ?? filters.period,
    // Only KPI tiles show a comparison; charts would double their queries for nothing.
    compare: widget.type === 'kpi' ? (widget.compare ?? filters.compare) : 'none',
    scope: filters.scope,
    granularity: series ? (widget.granularity ?? undefined) : undefined,
    groupBy: series ? undefined : widget.groupBy,
    limit: widget.limit,
  };
}

export function useWidgetData(widget: Widget, filters: DashboardFilters, options: { enabled: boolean; refetchMs?: number }) {
  const query = widgetQuery(widget, filters);
  return useQuery({
    queryKey: queryKeys.metrics.query(query),
    queryFn: () => api.get<MetricQueryResponse>('/metrics/query', { query }),
    enabled: options.enabled && widget.metrics.length > 0,
    staleTime: 60_000,
    refetchInterval: options.refetchMs,
  });
}

export interface RecordsRequest {
  metricId: string;
  period: string;
  scope?: string;
  part?: 'numerator' | 'denominator';
  page?: number;
  pageSize?: number;
  /** Narrow to one breakdown row (e.g. a bar that was clicked). */
  dimension?: { groupBy: string; key: string };
}

const FILTER_PARAM: Record<string, string> = {
  user: 'userIds',
  team: 'teamIds',
  client: 'clientIds',
  job: 'jobIds',
  source: 'sources',
  job_type: 'jobTypes',
};

export function recordsQuery(request: RecordsRequest): Record<string, string | number | undefined> {
  const filter = request.dimension ? FILTER_PARAM[request.dimension.groupBy] : undefined;
  return {
    period: request.period,
    scope: request.scope,
    part: request.part,
    page: request.page ?? 1,
    pageSize: request.pageSize ?? 25,
    ...(filter && request.dimension && request.dimension.key !== '' ? { [filter]: request.dimension.key } : {}),
  };
}

export function useMetricRecords(request: RecordsRequest | null, refetchMs?: number) {
  const query = request ? recordsQuery(request) : {};
  return useQuery({
    queryKey: queryKeys.metrics.records(request?.metricId ?? '', query),
    queryFn: () => api.get<MetricRecordsResponse>(`/metrics/${request!.metricId}/records`, { query }),
    enabled: request !== null,
    staleTime: 60_000,
    refetchInterval: refetchMs,
  });
}

/** Where "Open in list" goes for each drill-down entity. */
export const ENTITY_LIST_PAGE: Record<string, { href: string; label: string }> = {
  activity: { href: '/tasks', label: 'activity' },
  application: { href: '/submissions', label: 'submissions' },
  candidate: { href: '/candidates', label: 'candidates' },
  deal: { href: '/deals', label: 'deals' },
  email: { href: '/candidates', label: 'candidates' },
  interview: { href: '/interviews', label: 'interviews' },
  job: { href: '/jobs', label: 'jobs' },
  offer: { href: '/placements', label: 'placements' },
  opt_out: { href: '/settings/email-opt-outs', label: 'email suppressions' },
  placement: { href: '/placements', label: 'placements' },
  stage_change: { href: '/submissions', label: 'submissions' },
  task: { href: '/tasks', label: 'tasks' },
};
