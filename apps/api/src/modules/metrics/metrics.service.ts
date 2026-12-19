import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import {
  comparisonRange,
  enumerateBuckets,
  formatZonedDate,
  getMetric,
  isAdditive,
  METRICS,
  PERIOD_LABELS,
  resolvePeriod,
  startOfZonedDay,
  addZonedDays,
  zonedDayKey,
  zonedDayStartFromKey,
  type ComparisonKey,
  type DateRange,
  type Granularity,
  type MetricBreakdownRow,
  type MetricCatalogueItem,
  type MetricDefinition,
  type MetricDimension,
  type MetricFilters,
  type MetricQuery,
  type MetricQueryResponse,
  type MetricRange,
  type MetricRecordRow,
  type MetricRecordsQuery,
  type MetricRecordsResponse,
  type MetricResult,
  type MetricScope,
  type PeriodKey,
} from '@talentflow/types';

import { callerHas, requireTenantId, requireUserId } from '@/common/auth/context-helpers';
import { ForbiddenError, NotFoundError, ValidationError } from '@/common/errors/domain-errors';
import { resolveUserCalendar } from '@/common/utils/user-calendar';
import type { AppConfig } from '@/config/configuration';
import { PrismaService } from '@/infra/prisma/prisma.service';

import {
  distinctAggregateSql,
  liveAggregateSql,
  mergeRows,
  recordsPageSql,
  recordsTotalSql,
  rollupAggregateSql,
  round,
  snapshotAggregateSql,
  valueOf,
  type AggregateRequest,
  type AggregateRow,
  type Calendar,
  type EngineScope,
  type RecordRow,
} from './engine';
import { FACTS, type FactContext } from './facts';
import { MetricsCacheService } from './metrics-cache.service';
import { MetricsLabelsService } from './metrics-labels.service';
import { MetricsRollupService } from './metrics-rollup.service';
import { MetricsScopeService, type ResolvedScope } from './metrics-scope.service';
import { loadMetricsSettings, rollupFingerprint, type MetricsSettings } from './metrics-settings';

export type ReadPath = 'auto' | 'live' | 'rollup';

/** Everything `evaluate` needs; produced from an HTTP query or by a goal/report/schedule. */
export interface Evaluation {
  tenantId: string;
  metricIds: string[];
  range: DateRange;
  comparison: DateRange | null;
  calendar: Calendar;
  settings: MetricsSettings;
  scope: EngineScope;
  filters: MetricFilters;
  granularity: Granularity | null;
  groupBy: MetricDimension | null;
  limit: number;
  path?: ReadPath;
  now?: Date;
}

interface PathRows {
  rows: AggregateRow[];
  paths: Set<'live' | 'rollup'>;
}

const APPLICATION_COUNT_TTL_MS = 10 * 60_000;

/**
 * The metrics layer's read side. Every number on every surface — widgets,
 * reports, goals, exports, scheduled emails — comes through `evaluate`.
 */
@Injectable()
export class MetricsService {
  private readonly liveRowThreshold: number;
  private readonly applicationCounts = new Map<string, { count: number; at: number }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly scopes: MetricsScopeService,
    private readonly cache: MetricsCacheService,
    private readonly rollups: MetricsRollupService,
    private readonly labels: MetricsLabelsService,
    config: ConfigService<AppConfig, true>,
  ) {
    this.liveRowThreshold = config.get('metrics', { infer: true }).liveRowThreshold;
  }

  // ---------------------------------------------------------------------------
  // HTTP entry points
  // ---------------------------------------------------------------------------

  catalogue(): MetricCatalogueItem[] {
    const revenue = callerHas('report:revenue');
    return METRICS.map((metric) => ({ ...metric, available: !metric.sensitive || revenue }));
  }

  async query(query: MetricQuery): Promise<MetricQueryResponse> {
    const tenantId = requireTenantId();
    const metricIds = [...new Set(query.metrics ?? [])];
    const definitions = metricIds.map((id) => requireMetric(id));
    assertRevenueAccess(definitions);

    const scope = await this.scopes.resolve(query.scope);
    this.scopes.assertUsersInScope(scope, query.userIds);
    const { calendar, settings } = await this.calendarFor(tenantId, scope.level, query.clock);
    const range = this.range(query.period, calendar, query.start, query.end);
    const comparison = comparisonRange(range, query.compare, calendar.timezone);

    const evaluation: Evaluation = {
      tenantId,
      metricIds,
      range,
      comparison,
      calendar,
      settings,
      scope: { userIds: scope.userIds },
      filters: pickFilters(query),
      granularity: query.granularity ?? null,
      groupBy: query.groupBy ?? null,
      limit: query.limit,
    };

    const version = await this.cache.version(tenantId);
    const cacheKey = this.cache.key(tenantId, version, {
      ...evaluation,
      settings: rollupFingerprint(settings),
      // Today's facts move, so a cached answer is keyed to the current minute.
      minute: Math.floor(Date.now() / 60_000),
    });
    const cached = await this.cache.get<MetricQueryResponse>(cacheKey);
    if (cached) return { ...cached, cached: true };

    const { results, source } = await this.evaluate(evaluation);
    const response: MetricQueryResponse = {
      range: describeRange(range, query.period, calendar.timezone),
      comparisonRange: comparison ? describeRange(comparison, 'custom', calendar.timezone, query.compare) : null,
      timezone: calendar.timezone,
      currency: settings.currency,
      scope: scope.level,
      granularity: evaluation.granularity,
      groupBy: evaluation.groupBy,
      results,
      source,
      cached: false,
      generatedAt: new Date().toISOString(),
    };
    await this.cache.set(cacheKey, response);
    return response;
  }

  async records(metricId: string, query: MetricRecordsQuery): Promise<MetricRecordsResponse> {
    const tenantId = requireTenantId();
    const metric = requireMetric(metricId);
    assertRevenueAccess([metric]);

    const target =
      metric.kind === 'ratio'
        ? requireMetric((query.part === 'denominator' ? metric.denominator : metric.numerator) ?? '')
        : metric;

    const scope = await this.scopes.resolve(query.scope);
    this.scopes.assertUsersInScope(scope, query.userIds);
    const { calendar, settings } = await this.calendarFor(tenantId, scope.level, query.clock);
    const range = this.range(query.period, calendar, query.start, query.end);

    const page = await this.drill(tenantId, target, range, calendar, settings, { userIds: scope.userIds }, pickFilters(query), query.page, query.pageSize);
    return {
      metricId,
      range: describeRange(range, query.period, calendar.timezone),
      currency: settings.currency,
      ...page,
    };
  }

  // ---------------------------------------------------------------------------
  // Shared evaluation (also used by goals, reports, exports and schedules)
  // ---------------------------------------------------------------------------

  async evaluate(input: Evaluation): Promise<{ results: MetricResult[]; source: 'live' | 'rollup' | 'mixed' }> {
    const paths = new Set<'live' | 'rollup'>();
    const results: MetricResult[] = [];
    for (const metricId of input.metricIds) {
      const metric = requireMetric(metricId);
      results.push(await this.evaluateMetric(metric, input, paths));
    }
    const source = paths.size === 2 ? 'mixed' : paths.has('rollup') ? 'rollup' : 'live';
    return { results, source };
  }

  /** Resolves the caller's scope for internal callers that act on a user's behalf. */
  async resolveScope(requested?: MetricScope): Promise<ResolvedScope> {
    return this.scopes.resolve(requested);
  }

  async settings(tenantId: string): Promise<MetricsSettings> {
    return loadMetricsSettings(this.prisma, tenantId);
  }

  private async evaluateMetric(metric: MetricDefinition, input: Evaluation, paths: Set<'live' | 'rollup'>): Promise<MetricResult> {
    const total = await this.scalar(metric, input, input.range, paths);
    const comparison = input.comparison ? await this.scalar(metric, input, input.comparison, paths) : null;

    const result: MetricResult = {
      metricId: metric.id,
      value: total.value,
      comparison: comparison?.value ?? null,
      change: relativeChange(total.value, comparison?.value ?? null),
    };
    if (metric.kind === 'ratio' || metric.kind === 'average') {
      result.numerator = total.numerator;
      result.denominator = total.denominator;
    }
    if (input.granularity) result.series = await this.series(metric, input, paths);
    if (input.groupBy) result.breakdown = await this.breakdown(metric, input, paths);
    return result;
  }

  private async scalar(
    metric: MetricDefinition,
    input: Evaluation,
    range: DateRange,
    paths: Set<'live' | 'rollup'>,
  ): Promise<{ value: number | null; numerator: number | null; denominator: number | null }> {
    const local = { ...input, range, granularity: null, groupBy: null };
    if (metric.kind === 'ratio') {
      const num = await this.rows(requireMetric(metric.numerator ?? ''), local, paths);
      const den = await this.rows(requireMetric(metric.denominator ?? ''), local, paths);
      const n = partValue(requireMetric(metric.numerator ?? ''), num.rows[0]);
      const d = partValue(requireMetric(metric.denominator ?? ''), den.rows[0]);
      return { value: d && n !== null ? round(n / d, 4) : null, numerator: n, denominator: d };
    }
    const { rows } = await this.rows(metric, local, paths);
    const row = rows[0] ?? { v: 0, c: 0 };
    return {
      value: valueOf(metric, row.v, row.c),
      numerator: round(row.v, 2),
      denominator: row.c,
    };
  }

  private async series(metric: MetricDefinition, input: Evaluation, paths: Set<'live' | 'rollup'>) {
    const granularity = input.granularity as Granularity;
    const buckets = enumerateBuckets(input.range, granularity, input.calendar, 400);
    const now = input.now ?? new Date();

    if (metric.kind === 'snapshot') {
      const points = [];
      for (const bucket of buckets) {
        if (bucket.start.getTime() > now.getTime()) {
          points.push({ bucket: bucket.key, value: null });
          continue;
        }
        const end = new Date(Math.min(bucket.end.getTime(), input.range.end.getTime()));
        const { value } = await this.scalar(metric, input, { start: bucket.start, end }, paths);
        points.push({ bucket: bucket.key, value });
      }
      return points;
    }

    const local = { ...input, groupBy: null };
    if (metric.kind === 'ratio') {
      const numerator = requireMetric(metric.numerator ?? '');
      const denominator = requireMetric(metric.denominator ?? '');
      const num = byKey((await this.rows(numerator, local, paths)).rows, 'bucket');
      const den = byKey((await this.rows(denominator, local, paths)).rows, 'bucket');
      return buckets.map((bucket) => {
        const n = partValue(numerator, num.get(bucket.key));
        const d = partValue(denominator, den.get(bucket.key));
        return { bucket: bucket.key, value: d && n !== null ? round(n / d, 4) : null };
      });
    }

    const rows = byKey((await this.rows(metric, local, paths)).rows, 'bucket');
    return buckets.map((bucket) => {
      const row = rows.get(bucket.key);
      return { bucket: bucket.key, value: row ? valueOf(metric, row.v, row.c) : metric.kind === 'average' ? null : 0 };
    });
  }

  private async breakdown(
    metric: MetricDefinition,
    input: Evaluation,
    paths: Set<'live' | 'rollup'>,
  ): Promise<MetricBreakdownRow[]> {
    const groupBy = input.groupBy as MetricDimension;
    const local = { ...input, granularity: null };
    let entries: { key: string; value: number | null; weight: number }[];

    if (metric.kind === 'ratio') {
      const numerator = requireMetric(metric.numerator ?? '');
      const denominator = requireMetric(metric.denominator ?? '');
      const num = byKey((await this.rows(numerator, local, paths)).rows, 'dim');
      const den = byKey((await this.rows(denominator, local, paths)).rows, 'dim');
      const keys = new Set([...num.keys(), ...den.keys()]);
      entries = [...keys].map((key) => {
        const n = partValue(numerator, num.get(key)) ?? 0;
        const d = partValue(denominator, den.get(key));
        return { key, value: d ? round(n / d, 4) : null, weight: d ?? 0 };
      });
    } else {
      const { rows } = await this.rows(metric, local, paths);
      entries = rows.map((row) => {
        const value = valueOf(metric, row.v, row.c);
        return { key: row.dim ?? '', value, weight: value ?? 0 };
      });
    }

    entries.sort((a, b) => (b.value ?? -Infinity) - (a.value ?? -Infinity) || b.weight - a.weight);
    const top = entries.slice(0, input.limit);
    const names = await this.labels.dimensionLabels(groupBy, top.map((entry) => entry.key));
    return top.map((entry) => ({
      key: entry.key,
      label: entry.key === '' ? 'Unassigned' : names.get(entry.key) ?? 'Unknown',
      value: entry.value,
    }));
  }

  /** Aggregated rows for one non-ratio metric, through the best read path. */
  private async rows(metric: MetricDefinition, input: Evaluation, paths: Set<'live' | 'rollup'>): Promise<PathRows> {
    const fact = FACTS[metric.id];
    if (!fact) throw new NotFoundError('Metric fact source', metric.id);
    const now = input.now ?? new Date();
    const base = {
      tenantId: input.tenantId,
      metric,
      fact,
      calendar: input.calendar,
      scope: input.scope,
      filters: input.filters,
      granularity: input.granularity,
      groupBy: input.groupBy,
    };

    if (metric.kind === 'snapshot') {
      const asOf = new Date(Math.min(input.range.end.getTime(), now.getTime()));
      const context = this.context(input, input.range, asOf, now);
      paths.add('live');
      return { rows: await this.run(snapshotAggregateSql({ ...base, context })), paths };
    }
    if (metric.kind === 'distinct') {
      paths.add('live');
      const context = this.context(input, input.range, input.range.end, now);
      return { rows: await this.run(distinctAggregateSql({ ...base, context })), paths };
    }

    const plan = await this.plan(metric, input, now);
    const sets: AggregateRow[][] = [];
    if (plan.rollup) {
      paths.add('rollup');
      sets.push(await this.run(rollupAggregateSql(base, plan.rollup.from, plan.rollup.to)));
    }
    for (const part of plan.live) {
      paths.add('live');
      const request: AggregateRequest = { ...base, context: this.context(input, part, part.end, now) };
      sets.push(await this.run(liveAggregateSql(request)));
    }
    return { rows: mergeRows(...sets), paths };
  }

  /**
   * Splits the range into whole covered past days (read from `metric_daily`)
   * and live tails. Rollups are only used on the workspace clock, under the
   * settings they were built with, for tenants big enough to need them.
   */
  private async plan(
    metric: MetricDefinition,
    input: Evaluation,
    now: Date,
  ): Promise<{ rollup: { from: string; to: string } | null; live: DateRange[] }> {
    const allLive = { rollup: null, live: [input.range] };
    const path = input.path ?? 'auto';
    if (path === 'live' || !isAdditive(metric)) return allLive;
    const tz = input.settings.timezone;
    if (input.calendar.timezone !== tz) return allLive;
    if (path === 'auto' && (await this.applicationCount(input.tenantId)) < this.liveRowThreshold) return allLive;

    const coverage = await this.rollups.coverage(input.tenantId);
    if (!coverage?.coveredFrom || !coverage.coveredTo) return allLive;
    if (coverage.fingerprint !== rollupFingerprint(input.settings)) return allLive;

    const startKey = zonedDayKey(input.range.start, tz);
    const endKey = zonedDayKey(input.range.end, tz);
    const aligned =
      zonedDayStartFromKey(startKey, tz).getTime() === input.range.start.getTime() &&
      zonedDayStartFromKey(endKey, tz).getTime() === input.range.end.getTime();
    if (!aligned) return allLive;

    const today = zonedDayKey(now, tz);
    const from = [startKey, coverage.coveredFrom].sort()[1] as string;
    const to = [endKey, coverage.coveredTo, today].sort()[0] as string;
    if (from >= to) return allLive;

    const live: DateRange[] = [];
    const rollupStart = zonedDayStartFromKey(from, tz);
    const rollupEnd = zonedDayStartFromKey(to, tz);
    if (input.range.start < rollupStart) live.push({ start: input.range.start, end: rollupStart });
    if (rollupEnd < input.range.end) live.push({ start: rollupEnd, end: input.range.end });
    return { rollup: { from, to }, live };
  }

  private async drill(
    tenantId: string,
    metric: MetricDefinition,
    range: DateRange,
    calendar: Calendar,
    settings: MetricsSettings,
    scope: EngineScope,
    filters: MetricFilters,
    page: number,
    pageSize: number,
  ): Promise<Omit<MetricRecordsResponse, 'metricId' | 'range' | 'currency'>> {
    const fact = FACTS[metric.id];
    if (!fact) throw new NotFoundError('Metric fact source', metric.id);
    const now = new Date();
    const snapshot = metric.kind === 'snapshot';
    const asOf = snapshot ? new Date(Math.min(range.end.getTime(), now.getTime())) : range.end;
    const context = this.context({ tenantId, calendar, settings } as Evaluation, range, asOf, now);
    const request = {
      tenantId,
      metric,
      fact,
      context,
      calendar,
      scope,
      filters,
      granularity: null,
      groupBy: null,
      snapshot,
      limit: pageSize,
      offset: (page - 1) * pageSize,
    };

    const [rows, totals] = await Promise.all([
      this.prisma.client.$queryRaw<RecordRow[]>(recordsPageSql(request)),
      this.prisma.client.$queryRaw<{ n: number; v: number; c: number }[]>(recordsTotalSql(request)),
    ]);
    const total = Number(totals[0]?.n ?? 0);
    const totalV = Number(totals[0]?.v ?? 0);
    const totalC = Number(totals[0]?.c ?? 0);

    const [labels, users, clients, jobs] = await Promise.all([
      this.labels.entityLabels(metric.entity, rows.map((row) => row.entity_id)),
      this.labels.userNames(unique(rows.map((row) => row.user_id))),
      this.labels.clientNames(unique(rows.map((row) => row.client_id))),
      this.labels.jobTitles(unique(rows.map((row) => row.job_id))),
    ]);

    const items: MetricRecordRow[] = rows.map((row) => {
      const label = labels.get(row.entity_id);
      const v = Number(row.v);
      const c = Number(row.c);
      return {
        entity: metric.entity,
        entityId: row.entity_id,
        label: label?.label ?? row.entity_id,
        sublabel: label?.sublabel ?? null,
        href: label?.href ?? null,
        occurredAt: new Date(row.occurred_at).toISOString(),
        user: row.user_id ? { id: row.user_id, fullName: users.get(row.user_id) ?? 'Unknown' } : null,
        client: row.client_id ? { id: row.client_id, name: clients.get(row.client_id) ?? 'Unknown' } : null,
        job: row.job_id ? { id: row.job_id, title: jobs.get(row.job_id) ?? 'Unknown' } : null,
        value: recordValue(metric, v, c),
        originalAmount: row.orig === null ? null : round(Number(row.orig)),
        originalCurrency: row.cur,
        missingRate: Boolean(row.missing),
      };
    });

    return {
      items,
      meta: { total, page, pageSize, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
      totalValue:
        metric.kind === 'distinct'
          ? total
          : (valueOf(metric, totalV, totalC) ?? 0),
    };
  }

  // ---------------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------------

  private context(input: Pick<Evaluation, 'tenantId' | 'calendar' | 'settings'>, range: DateRange, asOf: Date, now: Date): FactContext {
    const tz = input.calendar.timezone;
    return {
      tenantId: input.tenantId,
      start: range.start,
      end: range.end,
      asOf,
      timezone: tz,
      currency: input.settings.currency,
      hoursPerWeek: input.settings.hoursPerWeek,
      defaultBurdenPercent: input.settings.defaultBurdenPercent,
      capEnd: addZonedDays(startOfZonedDay(now, tz), 1, tz),
    };
  }

  private async run(sql: Prisma.Sql): Promise<AggregateRow[]> {
    const rows = await this.prisma.client.$queryRaw<AggregateRow[]>(sql);
    return rows.map((row) => ({ bucket: row.bucket, dim: row.dim, v: Number(row.v), c: Number(row.c) }));
  }

  /** The clock and settings a query runs on. Personal (`own`) views use the user's clock. */
  async calendarFor(
    tenantId: string,
    level: MetricScope,
    clock?: 'user' | 'tenant',
  ): Promise<{ calendar: Calendar; settings: MetricsSettings }> {
    const settings = await loadMetricsSettings(this.prisma, tenantId);
    const useUserClock = clock === 'user' || (clock === undefined && level === 'own');
    let timezone = settings.timezone;
    if (useUserClock) {
      timezone = (await resolveUserCalendar(this.prisma, tenantId, requireUserId())).timezone;
    }
    return {
      settings,
      calendar: { timezone, weekStartsOn: settings.weekStartsOn, fiscalYearStartMonth: settings.fiscalYearStartMonth },
    };
  }

  range(period: PeriodKey, calendar: Calendar, start?: Date, end?: Date): DateRange {
    try {
      return resolvePeriod(period, {
        timezone: calendar.timezone,
        weekStartsOn: calendar.weekStartsOn,
        fiscalYearStartMonth: calendar.fiscalYearStartMonth,
        customStart: start,
        customEnd: end,
      });
    } catch (error) {
      throw new ValidationError(error instanceof Error ? error.message : 'Invalid period', {
        fieldErrors: { period: ['Give a start and an end (end after start) for a custom period'] },
      });
    }
  }

  private async applicationCount(tenantId: string): Promise<number> {
    const cached = this.applicationCounts.get(tenantId);
    if (cached && Date.now() - cached.at < APPLICATION_COUNT_TTL_MS) return cached.count;
    const count = await this.prisma.client.application.count({ where: { deletedAt: null } });
    this.applicationCounts.set(tenantId, { count, at: Date.now() });
    return count;
  }
}

// -----------------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------------

export function requireMetric(id: string): MetricDefinition {
  const metric = getMetric(id);
  if (!metric) throw new NotFoundError('Metric', id);
  return metric;
}

export function assertRevenueAccess(metrics: MetricDefinition[]): void {
  const blocked = metrics.filter((metric) => metric.sensitive);
  if (blocked.length > 0 && !callerHas('report:revenue')) {
    throw new ForbiddenError(`Revenue metrics need the "View revenue metrics" permission: ${blocked.map((m) => m.id).join(', ')}`);
  }
}

export function pickFilters(source: MetricFilters): MetricFilters {
  return {
    userIds: source.userIds,
    teamIds: source.teamIds,
    clientIds: source.clientIds,
    jobIds: source.jobIds,
    sources: source.sources,
    jobTypes: source.jobTypes,
  };
}

/** A ratio part's value from its aggregated row (counts → c, sums → v). */
function partValue(metric: MetricDefinition, row: AggregateRow | undefined): number | null {
  if (!row) return 0;
  return valueOf(metric, row.v, row.c);
}

function recordValue(metric: MetricDefinition, v: number, c: number): number {
  switch (metric.kind) {
    case 'count':
      return c;
    case 'distinct':
      return 1;
    case 'average':
      return c > 0 ? round(v / c, 2) : 0;
    case 'snapshot':
      return metric.unit === 'money' ? round(v) : c;
    default:
      return round(v);
  }
}

function byKey(rows: AggregateRow[], field: 'bucket' | 'dim'): Map<string, AggregateRow> {
  return new Map(rows.map((row) => [row[field] ?? '', row]));
}

function relativeChange(value: number | null, comparison: number | null): number | null {
  if (value === null || comparison === null || comparison === 0) return null;
  return round((value - comparison) / Math.abs(comparison), 4);
}

function unique(values: (string | null)[]): string[] {
  return [...new Set(values.filter((value): value is string => Boolean(value)))];
}

export function describeRange(
  range: DateRange,
  period: PeriodKey,
  timezone: string,
  comparison?: ComparisonKey,
): MetricRange {
  const lastDay = new Date(range.end.getTime() - 1);
  const span = `${formatZonedDate(range.start, timezone)} – ${formatZonedDate(lastDay, timezone)}`;
  let label = period === 'custom' ? span : PERIOD_LABELS[period];
  if (comparison === 'previous_period') label = `Previous period (${span})`;
  if (comparison === 'same_period_last_year') label = `Same period last year (${span})`;
  return { start: range.start.toISOString(), end: range.end.toISOString(), label };
}
