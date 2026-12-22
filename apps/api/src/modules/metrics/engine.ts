import { Prisma } from '@prisma/client';
import type { Granularity, MetricDefinition, MetricDimension, MetricFilters } from '@talentflow/types';

import { ts, type FactBuilder, type FactContext } from './facts';

/**
 * SQL assembly for the three read paths over a fact source:
 *
 *  - **live**   aggregate the fact statement over `[start, end)`
 *  - **rollup** aggregate `metric_daily` over whole tenant-local days
 *  - **snapshot / distinct** live only (not additive across days)
 *
 * Scope and filters are applied *inside* the statement — never by
 * post-filtering rows in JS — so an aggregate can never include a record the
 * caller may not see.
 */

export interface Calendar {
  timezone: string;
  weekStartsOn: 0 | 1;
  fiscalYearStartMonth: number;
}

export interface EngineScope {
  /** `null` = every user in the tenant (tenant scope). */
  userIds: string[] | null;
}

export interface AggregateRow {
  bucket: string | null;
  dim: string | null;
  v: number;
  c: number;
}

export interface AggregateRequest {
  tenantId: string;
  metric: MetricDefinition;
  fact: FactBuilder;
  context: FactContext;
  calendar: Calendar;
  scope: EngineScope;
  filters: MetricFilters;
  granularity: Granularity | null;
  groupBy: MetricDimension | null;
}

type Columns = {
  user: Prisma.Sql;
  client: Prisma.Sql;
  job: Prisma.Sql;
  source: Prisma.Sql;
  jobType: Prisma.Sql;
};

const FACT_COLUMNS: Columns = {
  user: Prisma.sql`f.user_id`,
  client: Prisma.sql`f.client_id`,
  job: Prisma.sql`f.job_id`,
  source: Prisma.sql`f.source`,
  jobType: Prisma.sql`f.job_type`,
};

const ROLLUP_COLUMNS: Columns = {
  user: Prisma.sql`NULLIF(md."userId", '')`,
  client: Prisma.sql`NULLIF(md."clientId", '')`,
  job: Prisma.sql`NULLIF(md."jobId", '')`,
  source: Prisma.sql`NULLIF(md."source", '')`,
  jobType: Prisma.sql`NULLIF(md."jobType", '')`,
};

/** Scope + filter predicates. Always returns a valid boolean expression. */
function predicates(tenantId: string, columns: Columns, scope: EngineScope, filters: MetricFilters): Prisma.Sql {
  const parts: Prisma.Sql[] = [Prisma.sql`TRUE`];
  if (scope.userIds !== null) {
    parts.push(
      scope.userIds.length === 0 ? Prisma.sql`FALSE` : Prisma.sql`${columns.user} = ANY(${scope.userIds}::text[])`,
    );
  }
  if (filters.userIds?.length) parts.push(Prisma.sql`${columns.user} = ANY(${filters.userIds}::text[])`);
  if (filters.teamIds?.length) {
    parts.push(Prisma.sql`${columns.user} IN (SELECT tmf."userId" FROM "team_members" tmf
      WHERE tmf."tenantId" = ${tenantId} AND tmf."teamId" = ANY(${filters.teamIds}::text[]))`);
  }
  if (filters.clientIds?.length) parts.push(Prisma.sql`${columns.client} = ANY(${filters.clientIds}::text[])`);
  if (filters.jobIds?.length) parts.push(Prisma.sql`${columns.job} = ANY(${filters.jobIds}::text[])`);
  if (filters.sources?.length) parts.push(Prisma.sql`${columns.source} = ANY(${filters.sources}::text[])`);
  if (filters.jobTypes?.length) parts.push(Prisma.sql`${columns.jobType} = ANY(${filters.jobTypes}::text[])`);
  return Prisma.join(parts, ' AND ');
}

function dimension(groupBy: MetricDimension | null, columns: Columns): Prisma.Sql {
  switch (groupBy) {
    case 'user':
      return columns.user;
    case 'team':
      return Prisma.sql`tm."teamId"`;
    case 'client':
      return columns.client;
    case 'job':
      return columns.job;
    case 'source':
      return columns.source;
    case 'job_type':
      return columns.jobType;
    default:
      return Prisma.sql`NULL::text`;
  }
}

/** Team breakdowns count a fact once per team its user belongs to. */
function teamJoin(tenantId: string, groupBy: MetricDimension | null, columns: Columns): Prisma.Sql {
  if (groupBy !== 'team') return Prisma.empty;
  return Prisma.sql`JOIN "team_members" tm ON tm."userId" = ${columns.user} AND tm."tenantId" = ${tenantId}`;
}

/**
 * Bucket key (`YYYY-MM-DD` of the bucket start) for a *local* timestamp
 * expression. Mirrors `bucketStart` in `packages/types/src/time.ts`.
 */
export function bucketSql(local: Prisma.Sql, granularity: Granularity | null, calendar: Calendar): Prisma.Sql {
  let start: Prisma.Sql;
  switch (granularity) {
    case null:
      return Prisma.sql`NULL::text`;
    case 'day':
      start = Prisma.sql`date_trunc('day', ${local})`;
      break;
    case 'week':
      start =
        calendar.weekStartsOn === 1
          ? Prisma.sql`date_trunc('week', ${local})`
          : Prisma.sql`(date_trunc('week', ${local} + interval '1 day') - interval '1 day')`;
      break;
    case 'month':
      start = Prisma.sql`date_trunc('month', ${local})`;
      break;
    case 'quarter': {
      const shift = (calendar.fiscalYearStartMonth - 1) % 3;
      start = Prisma.sql`(date_trunc('quarter', ${local} - make_interval(months => ${shift}::int)) + make_interval(months => ${shift}::int))`;
      break;
    }
  }
  return Prisma.sql`to_char(${start}, 'YYYY-MM-DD')`;
}

function localOf(expr: Prisma.Sql, timezone: string): Prisma.Sql {
  return Prisma.sql`((${expr} AT TIME ZONE 'UTC') AT TIME ZONE ${timezone})`;
}

/** Additive aggregate over the live fact source for `[context.start, context.end)`. */
export function liveAggregateSql(request: AggregateRequest): Prisma.Sql {
  const { tenantId, context, calendar, scope, filters, granularity, groupBy } = request;
  const bucket = bucketSql(localOf(Prisma.sql`f.occurred_at`, calendar.timezone), granularity, calendar);
  return Prisma.sql`SELECT ${bucket} AS bucket, ${dimension(groupBy, FACT_COLUMNS)} AS dim,
      COALESCE(SUM(f.value), 0)::float8 AS v, COALESCE(SUM(f.cnt), 0)::float8 AS c
    FROM (${request.fact(context)}) f
    ${teamJoin(tenantId, groupBy, FACT_COLUMNS)}
    WHERE f.occurred_at >= ${ts(context.start)} AND f.occurred_at < ${ts(context.end)}
      AND ${predicates(tenantId, FACT_COLUMNS, scope, filters)}
    GROUP BY 1, 2`;
}

/** Distinct entities over the live fact source (not additive across buckets). */
export function distinctAggregateSql(request: AggregateRequest): Prisma.Sql {
  const { tenantId, context, calendar, scope, filters, granularity, groupBy } = request;
  const bucket = bucketSql(localOf(Prisma.sql`f.occurred_at`, calendar.timezone), granularity, calendar);
  return Prisma.sql`SELECT ${bucket} AS bucket, ${dimension(groupBy, FACT_COLUMNS)} AS dim,
      COUNT(DISTINCT f.entity_id)::float8 AS v, COUNT(DISTINCT f.entity_id)::float8 AS c
    FROM (${request.fact(context)}) f
    ${teamJoin(tenantId, groupBy, FACT_COLUMNS)}
    WHERE f.occurred_at >= ${ts(context.start)} AND f.occurred_at < ${ts(context.end)}
      AND ${predicates(tenantId, FACT_COLUMNS, scope, filters)}
    GROUP BY 1, 2`;
}

/** State at `context.asOf` (snapshot facts carry no range of their own). */
export function snapshotAggregateSql(request: AggregateRequest): Prisma.Sql {
  const { tenantId, context, scope, filters, groupBy } = request;
  return Prisma.sql`SELECT NULL::text AS bucket, ${dimension(groupBy, FACT_COLUMNS)} AS dim,
      COALESCE(SUM(f.value), 0)::float8 AS v, COALESCE(SUM(f.cnt), 0)::float8 AS c
    FROM (${request.fact(context)}) f
    ${teamJoin(tenantId, groupBy, FACT_COLUMNS)}
    WHERE ${predicates(tenantId, FACT_COLUMNS, scope, filters)}
    GROUP BY 1, 2`;
}

/** Additive aggregate over `metric_daily` for whole local days `[fromDay, toDay)`. */
export function rollupAggregateSql(
  request: Omit<AggregateRequest, 'fact' | 'context'>,
  fromDay: string,
  toDay: string,
): Prisma.Sql {
  const { tenantId, metric, calendar, scope, filters, granularity, groupBy } = request;
  const bucket = bucketSql(Prisma.sql`md."day"::timestamp`, granularity, calendar);
  return Prisma.sql`SELECT ${bucket} AS bucket, ${dimension(groupBy, ROLLUP_COLUMNS)} AS dim,
      COALESCE(SUM(md."valueSum"), 0)::float8 AS v, COALESCE(SUM(md."countSum"), 0)::float8 AS c
    FROM "metric_daily" md
    ${teamJoin(tenantId, groupBy, ROLLUP_COLUMNS)}
    WHERE md."tenantId" = ${tenantId} AND md."metricId" = ${metric.id}
      AND md."day" >= ${fromDay}::date AND md."day" < ${toDay}::date
      AND ${predicates(tenantId, ROLLUP_COLUMNS, scope, filters)}
    GROUP BY 1, 2`;
}

/** Writes one metric's facts for `[context.start, context.end)` into `metric_daily`. */
export function rollupInsertSql(tenantId: string, metricId: string, fact: FactBuilder, context: FactContext): Prisma.Sql {
  const day = Prisma.sql`(${localOf(Prisma.sql`f.occurred_at`, context.timezone)})::date`;
  return Prisma.sql`INSERT INTO "metric_daily"
      ("tenantId", "metricId", "day", "userId", "clientId", "jobId", "source", "jobType", "valueSum", "countSum")
    SELECT ${tenantId}, ${metricId}, ${day},
      COALESCE(f.user_id, ''), COALESCE(f.client_id, ''), COALESCE(f.job_id, ''),
      COALESCE(f.source, ''), COALESCE(f.job_type, ''),
      COALESCE(SUM(f.value), 0), COALESCE(SUM(f.cnt), 0)
    FROM (${fact(context)}) f
    WHERE f.occurred_at >= ${ts(context.start)} AND f.occurred_at < ${ts(context.end)}
    GROUP BY 3, 4, 5, 6, 7, 8`;
}

export interface RecordsRequest extends AggregateRequest {
  snapshot: boolean;
  limit: number;
  offset: number;
}

export interface RecordRow {
  entity_id: string;
  occurred_at: Date;
  user_id: string | null;
  client_id: string | null;
  job_id: string | null;
  v: number;
  c: number;
  orig: number | null;
  cur: string | null;
  missing: boolean | null;
}

function recordsWhere(request: RecordsRequest): Prisma.Sql {
  const range = request.snapshot
    ? Prisma.sql`TRUE`
    : Prisma.sql`f.occurred_at >= ${ts(request.context.start)} AND f.occurred_at < ${ts(request.context.end)}`;
  return Prisma.sql`${range} AND ${predicates(request.tenantId, FACT_COLUMNS, request.scope, request.filters)}`;
}

/** One row per entity (contract days collapse onto their placement). */
export function recordsPageSql(request: RecordsRequest): Prisma.Sql {
  return Prisma.sql`SELECT f.entity_id, MIN(f.occurred_at) AS occurred_at,
      MAX(f.user_id) AS user_id, MAX(f.client_id) AS client_id, MAX(f.job_id) AS job_id,
      COALESCE(SUM(f.value), 0)::float8 AS v, COALESCE(SUM(f.cnt), 0)::float8 AS c,
      SUM(f.orig_value)::float8 AS orig, MAX(f.orig_currency) AS cur, BOOL_OR(f.missing_rate) AS missing
    FROM (${request.fact(request.context)}) f
    WHERE ${recordsWhere(request)}
    GROUP BY f.entity_id
    ORDER BY MIN(f.occurred_at) DESC, f.entity_id
    LIMIT ${request.limit} OFFSET ${request.offset}`;
}

export function recordsTotalSql(request: RecordsRequest): Prisma.Sql {
  return Prisma.sql`SELECT COUNT(DISTINCT f.entity_id)::float8 AS n,
      COALESCE(SUM(f.value), 0)::float8 AS v, COALESCE(SUM(f.cnt), 0)::float8 AS c
    FROM (${request.fact(request.context)}) f
    WHERE ${recordsWhere(request)}`;
}

/** Folds rows from several read paths (rollup + live tails) into one set. */
export function mergeRows(...sets: AggregateRow[][]): AggregateRow[] {
  const merged = new Map<string, AggregateRow>();
  for (const rows of sets) {
    for (const row of rows) {
      const key = `${row.bucket ?? ''}\u0000${row.dim ?? ''}`;
      const current = merged.get(key);
      if (current) {
        current.v += Number(row.v);
        current.c += Number(row.c);
      } else {
        merged.set(key, { bucket: row.bucket, dim: row.dim, v: Number(row.v), c: Number(row.c) });
      }
    }
  }
  return [...merged.values()];
}

/** The scalar a metric reports from an aggregated (v, c) pair. */
export function valueOf(metric: MetricDefinition, v: number, c: number): number | null {
  switch (metric.kind) {
    case 'count':
      return c;
    case 'sum':
      return round(v);
    case 'average':
      return c > 0 ? round(v / c, 2) : null;
    case 'distinct':
      return v;
    case 'snapshot':
      return metric.unit === 'money' ? round(v) : c;
    case 'ratio':
      return null;
  }
}

export function round(value: number, places = 0): number {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}
