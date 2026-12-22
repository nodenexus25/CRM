import { Prisma } from '@prisma/client';
import {
  builderField,
  resolvePeriod,
  type BuilderDefinition,
  type BuilderFilter,
  type BuilderMeasure,
  type CalendarOptions,
  type PeriodKey,
} from '@talentflow/types';

import { ENTITY_SQL, type EntitySql } from './registry';

export interface CompileContext {
  tenantId: string;
  calendar: CalendarOptions;
  /** Attribution users in scope; `null` = whole workspace. */
  scopeUserIds: string[] | null;
  /** `_own` record permission only: restrict to rows the caller owns. */
  ownerId: string | null;
  /** Rows to return (one extra is fetched to detect truncation). */
  limit: number;
  now?: Date;
}

export interface CompiledQuery {
  sql: Prisma.Sql;
  /** Output column keys in SELECT order. */
  keys: string[];
}

const GRANULARITY_SQL = { day: 'day', week: 'week', month: 'month', quarter: 'quarter' } as const;

/**
 * Compiles a validated definition into one parameterised statement.
 *
 * Identifiers come only from `ENTITY_SQL`; every value goes through
 * `Prisma.sql` binding. The base table and every join carry a `tenantId`
 * predicate, soft-deleted base rows are excluded, and reporting scope is
 * applied in the WHERE clause (never post-filtered).
 */
export function compileDefinition(definition: BuilderDefinition, context: CompileContext): CompiledQuery {
  const entity = ENTITY_SQL[definition.entity];
  const joins = new Set<string>();
  const expr = (key: string): Prisma.Sql => {
    const field = entity.fields[key];
    if (!field) throw new Error(`No SQL for ${definition.entity}.${key}`);
    field.joins?.forEach((join) => addJoin(entity, join, joins));
    return field.sql;
  };

  const where: Prisma.Sql[] = [Prisma.sql`t."tenantId" = ${context.tenantId}`, Prisma.sql`t."deletedAt" IS NULL`];
  if (context.scopeUserIds) {
    where.push(
      context.scopeUserIds.length
        ? Prisma.sql`${entity.attribution} = ANY(${context.scopeUserIds}::text[])`
        : Prisma.sql`FALSE`,
    );
  }
  if (context.ownerId && entity.owner) where.push(Prisma.sql`${entity.owner} = ${context.ownerId}`);
  for (const filter of definition.filters) where.push(filterSql(definition, filter, expr(filter.field), context));

  let select: Prisma.Sql[];
  let keys: string[];
  let groupClause = Prisma.empty;
  let orderBy: Prisma.Sql;

  if (definition.groupBy) {
    const groupField = builderField(definition.entity, definition.groupBy.field)!;
    let groupExpr = expr(definition.groupBy.field);
    if (groupField.type === 'date') {
      const granularity = GRANULARITY_SQL[definition.groupBy.granularity ?? 'month'];
      groupExpr = Prisma.sql`to_char(date_trunc(${Prisma.raw(`'${granularity}'`)}, (${groupExpr} AT TIME ZONE 'UTC') AT TIME ZONE ${context.calendar.timezone}), 'YYYY-MM-DD')`;
    }
    const measures: BuilderMeasure[] = definition.measures.length ? definition.measures : [{ fn: 'count' }];
    select = [Prisma.sql`${groupExpr} AS "group"`, ...measures.map((measure, index) => Prisma.sql`${measureSql(measure, expr)} AS ${Prisma.raw(`"m${index}"`)}`)];
    keys = ['group', ...measures.map((_, index) => `measure:${index}`)];
    groupClause = Prisma.sql`GROUP BY 1`;
    orderBy = sortSql(definition, keys, true);
  } else {
    select = definition.columns.map((key, index) => Prisma.sql`${expr(key)} AS ${Prisma.raw(`"c${index}"`)}`);
    keys = [...definition.columns];
    orderBy = sortSql(definition, keys, false);
  }

  const joinSql = orderedJoins(entity, joins).map((join) => entity.joins[join]!.sql(context.tenantId));
  const sql = Prisma.sql`SELECT ${Prisma.join(select, ', ')}
    FROM ${entity.table}
    ${joinSql.length ? Prisma.join(joinSql, ' ') : Prisma.empty}
    WHERE ${Prisma.join(where, ' AND ')}
    ${groupClause}
    ORDER BY ${orderBy}
    LIMIT ${context.limit + 1}`;
  return { sql, keys };
}

function addJoin(entity: EntitySql, join: string, joins: Set<string>): void {
  if (joins.has(join)) return;
  const definition = entity.joins[join];
  if (!definition) throw new Error(`Unknown join ${join}`);
  definition.requires?.forEach((required) => addJoin(entity, required, joins));
  joins.add(join);
}

/** Joins in dependency order (a join's requirements were added before it). */
function orderedJoins(entity: EntitySql, joins: Set<string>): string[] {
  const ordered: string[] = [];
  const visit = (join: string) => {
    if (ordered.includes(join)) return;
    entity.joins[join]?.requires?.forEach(visit);
    ordered.push(join);
  };
  joins.forEach(visit);
  return ordered;
}

function measureSql(measure: BuilderMeasure, expr: (key: string) => Prisma.Sql): Prisma.Sql {
  if (measure.fn === 'count') return Prisma.sql`COUNT(*)`;
  const target = expr(measure.field!);
  switch (measure.fn) {
    case 'count_distinct':
      return Prisma.sql`COUNT(DISTINCT ${target})`;
    case 'sum':
      return Prisma.sql`SUM(${target})`;
    case 'avg':
      return Prisma.sql`AVG(${target})`;
    case 'min':
      return Prisma.sql`MIN(${target})`;
    case 'max':
      return Prisma.sql`MAX(${target})`;
  }
}

function sortSql(definition: BuilderDefinition, keys: string[], grouped: boolean): Prisma.Sql {
  const requested = definition.sort?.by;
  const direction = Prisma.raw(definition.sort?.direction === 'asc' ? 'ASC' : 'DESC');
  const index = requested ? keys.indexOf(requested) : -1;
  if (index >= 0) return Prisma.sql`${Prisma.raw(String(index + 1))} ${direction} NULLS LAST`;
  // Defaults: grouped → largest first measure; ungrouped → newest base row.
  if (grouped) return Prisma.sql`2 DESC NULLS LAST, 1 ASC`;
  return Prisma.sql`t."createdAt" DESC, t."id" ASC`;
}

function filterSql(
  definition: BuilderDefinition,
  filter: BuilderFilter,
  target: Prisma.Sql,
  context: CompileContext,
): Prisma.Sql {
  const field = builderField(definition.entity, filter.field)!;
  const value = filter.value;
  const isDate = field.type === 'date';
  const bind = (item: unknown): Prisma.Sql => (isDate ? Prisma.sql`${new Date(String(item))}` : Prisma.sql`${item}`);
  const list = (Array.isArray(value) ? value : [value]).map((item) => String(item));

  switch (filter.op) {
    case 'eq':
      return Prisma.sql`${target} = ${bind(value)}`;
    case 'neq':
      return Prisma.sql`${target} IS DISTINCT FROM ${bind(value)}`;
    case 'in':
      return Prisma.sql`${target}::text = ANY(${list}::text[])`;
    case 'not_in':
      return Prisma.sql`(${target} IS NULL OR NOT (${target}::text = ANY(${list}::text[])))`;
    case 'contains':
      return Prisma.sql`${target} ILIKE ${`%${escapeLike(String(value))}%`} ESCAPE '\\'`;
    case 'gt':
      return Prisma.sql`${target} > ${bind(value)}`;
    case 'gte':
      return Prisma.sql`${target} >= ${bind(value)}`;
    case 'lt':
      return Prisma.sql`${target} < ${bind(value)}`;
    case 'lte':
      return Prisma.sql`${target} <= ${bind(value)}`;
    case 'between': {
      const [from, to] = value as [unknown, unknown];
      if (isDate) {
        // A date range is whole calendar days: include all of `to`.
        const range = resolvePeriod('custom', {
          ...context.calendar,
          customStart: new Date(String(from)),
          customEnd: new Date(String(to)),
        });
        return Prisma.sql`${target} >= ${range.start} AND ${target} < ${range.end}`;
      }
      return Prisma.sql`${target} BETWEEN ${from} AND ${to}`;
    }
    case 'in_period': {
      const range = resolvePeriod(value as PeriodKey, { ...context.calendar, now: context.now });
      return Prisma.sql`${target} >= ${range.start} AND ${target} < ${range.end}`;
    }
    case 'is_empty':
      return field.type === 'text' ? Prisma.sql`NULLIF(${target}, '') IS NULL` : Prisma.sql`${target} IS NULL`;
    case 'not_empty':
      return field.type === 'text' ? Prisma.sql`NULLIF(${target}, '') IS NOT NULL` : Prisma.sql`${target} IS NOT NULL`;
  }
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`);
}
