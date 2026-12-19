import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  BUILDER_AGGREGATE_LABELS,
  BUILDER_CATALOGUE,
  BUILDER_ENTITIES,
  BUILDER_EXPORT_LIMIT,
  builderBucketLabel,
  builderField,
  type BuilderCatalogueEntity,
  type BuilderColumn,
  type BuilderDefinition,
  type BuilderField,
  type BuilderResult,
  type MetricScope,
} from '@talentflow/types';

import { callerHas, requireTenantId, requireUserId } from '@/common/auth/context-helpers';
import { ForbiddenError, ValidationError } from '@/common/errors/domain-errors';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { loadMetricsSettings } from '@/modules/metrics/metrics-settings';
import { MetricsScopeService } from '@/modules/metrics/metrics-scope.service';
import type { ExportTable } from '@/modules/reports/report-export.service';

import { compileDefinition } from './compile';
import { ENTITY_SQL } from './registry';

/** Rows a download served straight from a request may carry; larger ones go to a background export. */
export const DIRECT_EXPORT_LIMIT = 5_000;

/** Screen queries are cut off after this; exports get longer. */
const SCREEN_TIMEOUT_MS = 15_000;
const EXPORT_TIMEOUT_MS = 60_000;

type Cell = string | number | boolean | null;

/**
 * Runs custom report definitions. Access is checked before any SQL is built:
 *
 * - the entity needs its record-read permission (`_all`, or `_own`, which
 *   limits rows to those the caller owns);
 * - `revenue` fields need `report:revenue`, `pii` fields `candidate:view_pii`;
 * - reporting scope (`report:view_own` / `_team` / `_all`) limits rows to the
 *   users the caller may report on, by the entity's attribution user.
 *
 * Each query runs in its own transaction with `statement_timeout` and
 * `app.tenant_id` set locally, on top of the tenant predicates the compiler
 * writes into every table reference.
 */
@Injectable()
export class ReportBuilderService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scopes: MetricsScopeService,
  ) {}

  catalogue(): BuilderCatalogueEntity[] {
    return BUILDER_ENTITIES.map((key) => {
      const entity = BUILDER_CATALOGUE[key];
      return {
        ...entity,
        available: this.entityAccess(key) !== null,
        fields: entity.fields.filter((field) => canSee(field)),
      };
    });
  }

  async run(definition: BuilderDefinition): Promise<BuilderResult> {
    return this.execute(definition, definition.limit, SCREEN_TIMEOUT_MS);
  }

  /** Up to `limit` rows (50k by default) in the shape every exporter renders. */
  async exportTable(
    definition: BuilderDefinition,
    title: string,
    workspace: string,
    currency: string,
    limit = BUILDER_EXPORT_LIMIT,
  ): Promise<ExportTable & { rowCount: number }> {
    const result = await this.execute(definition, limit, EXPORT_TIMEOUT_MS);
    const [first, ...rest] = result.columns;
    const unit = (column: BuilderColumn) =>
      column.type === 'money' ? 'money' : column.type === 'number' ? 'count' : column.type === 'date' ? 'date' : 'text';
    const notes = [`${result.rows.length.toLocaleString('en-US')} row(s)`];
    if (result.truncated) {
      notes.push(
        limit < BUILDER_EXPORT_LIMIT
          ? `Limited to the first ${limit.toLocaleString('en-US')} rows. Use a background export for up to ${BUILDER_EXPORT_LIMIT.toLocaleString('en-US')}.`
          : `Limited to the first ${limit.toLocaleString('en-US')} rows.`,
      );
    }
    if (definition.entity === 'placements' || definition.entity === 'deals') {
      notes.push('Amounts are in each record’s own currency.');
    }
    return {
      title,
      subtitle: `${workspace} · ${BUILDER_CATALOGUE[definition.entity].label} · ${scopeLabel(result.scope)} · ${result.timezone}`,
      workspace,
      currency,
      dimensionLabel: first?.label ?? '',
      columns: rest.map((column) => ({ label: column.label, unit: unit(column) })),
      rows: result.rows.map((row) => ({
        label: row[0] === null || row[0] === undefined ? '—' : String(row[0]),
        values: row.slice(1).map((cell) => (typeof cell === 'boolean' ? (cell ? 'Yes' : 'No') : cell)),
      })),
      totals: null,
      notes,
      rowCount: result.rows.length,
    };
  }

  /**
   * Throws the same 403 a run would, without running anything: background
   * exports call it before queueing so a request that can never succeed is
   * refused straight away.
   */
  assertAccess(definition: BuilderDefinition): 'all' | 'own' {
    const access = this.entityAccess(definition.entity);
    if (!access) {
      throw new ForbiddenError(`You cannot report on ${BUILDER_CATALOGUE[definition.entity].label.toLowerCase()}.`);
    }
    const hidden = referencedFields(definition).filter((field) => !canSee(field));
    if (hidden.length) {
      throw new ForbiddenError(`You do not have access to: ${hidden.map((field) => field.label).join(', ')}.`, {
        fields: hidden.map((field) => field.key),
      });
    }
    return access;
  }

  private async execute(definition: BuilderDefinition, limit: number, timeoutMs: number): Promise<BuilderResult> {
    const tenantId = requireTenantId();
    const userId = requireUserId();
    const access = this.assertAccess(definition);

    const scope = await this.scopes.resolve();
    const settings = await loadMetricsSettings(this.prisma, tenantId);
    const calendar = {
      timezone: settings.timezone,
      weekStartsOn: settings.weekStartsOn,
      fiscalYearStartMonth: settings.fiscalYearStartMonth,
    };

    let compiled;
    try {
      compiled = compileDefinition(definition, {
        tenantId,
        calendar,
        scopeUserIds: scope.userIds,
        ownerId: access === 'own' ? userId : null,
        limit,
      });
    } catch (error) {
      throw new ValidationError(error instanceof Error ? error.message : 'This report definition cannot be run.');
    }

    let raw: Record<string, unknown>[];
    try {
      raw = await this.prisma.client.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT set_config('statement_timeout', ${String(timeoutMs)}, true)`;
          await tx.$queryRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
          return tx.$queryRaw<Record<string, unknown>[]>(compiled.sql);
        },
        { timeout: timeoutMs + 5_000, maxWait: 10_000 },
      );
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && /57014|statement timeout|canceling statement/i.test(error.message)) {
        throw new ValidationError('This report took too long to run. Add filters or a shorter period and try again.');
      }
      throw error;
    }

    const truncated = raw.length > limit;
    const rows = raw.slice(0, limit);
    const columns = this.columns(definition);
    const aliases = definition.groupBy ? ['group', ...columns.slice(1).map((_, index) => `m${index}`)] : columns.map((_, index) => `c${index}`);
    const granularity = definition.groupBy?.granularity ?? 'month';
    const groupIsDate = definition.groupBy ? builderField(definition.entity, definition.groupBy.field)?.type === 'date' : false;

    return {
      columns,
      rows: rows.map((row) =>
        aliases.map((alias, index) => {
          const cell = toCell(row[alias], columns[index]!.type);
          if (index === 0 && groupIsDate && typeof cell === 'string') return builderBucketLabel(cell, granularity);
          return cell;
        }),
      ),
      truncated,
      scope: scope.level as MetricScope,
      timezone: settings.timezone,
      generatedAt: new Date().toISOString(),
    };
  }

  private columns(definition: BuilderDefinition): BuilderColumn[] {
    if (!definition.groupBy) {
      return definition.columns.map((key) => {
        const field = builderField(definition.entity, key)!;
        return { key, label: field.label, type: field.type };
      });
    }
    const group = builderField(definition.entity, definition.groupBy.field)!;
    const measures = definition.measures.length ? definition.measures : [{ fn: 'count' as const }];
    return [
      {
        key: 'group',
        label: group.type === 'date' ? `${group.label} (${definition.groupBy.granularity ?? 'month'})` : group.label,
        type: group.type === 'date' ? 'text' : group.type,
      },
      ...measures.map((measure, index) => {
        if (measure.fn === 'count') return { key: `measure:${index}`, label: 'Count', type: 'number' as const };
        const field = builderField(definition.entity, measure.field!)!;
        const type: BuilderField['type'] =
          measure.fn === 'count_distinct' ? 'number' : field.type === 'money' ? 'money' : field.type === 'date' ? 'date' : 'number';
        return { key: `measure:${index}`, label: `${BUILDER_AGGREGATE_LABELS[measure.fn]} of ${field.label.toLowerCase()}`, type };
      }),
    ];
  }

  /** `all`, `own` (rows the caller owns), or `null` when the entity is off-limits. */
  private entityAccess(entity: BuilderDefinition['entity']): 'all' | 'own' | null {
    const sql = ENTITY_SQL[entity];
    if (sql.readAll.some((permission) => callerHas(permission))) return 'all';
    if (sql.owner && sql.readOwn.some((permission) => callerHas(permission))) return 'own';
    return null;
  }
}

function canSee(field: BuilderField): boolean {
  if (field.sensitive === 'revenue') return callerHas('report:revenue');
  if (field.sensitive === 'pii') return callerHas('candidate:view_pii');
  return true;
}

function referencedFields(definition: BuilderDefinition): BuilderField[] {
  const keys = new Set<string>([
    ...definition.columns,
    ...definition.filters.map((filter) => filter.field),
    ...(definition.groupBy ? [definition.groupBy.field] : []),
    ...definition.measures.flatMap((measure) => (measure.field ? [measure.field] : [])),
  ]);
  return [...keys].map((key) => builderField(definition.entity, key)).filter((field): field is BuilderField => Boolean(field));
}

function toCell(value: unknown, type: BuilderColumn['type']): Cell {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'object' && value !== null && 'toNumber' in value && typeof (value as { toNumber: unknown }).toNumber === 'function') {
    return (value as { toNumber: () => number }).toNumber();
  }
  if ((type === 'number' || type === 'money') && typeof value === 'string' && value.trim() !== '' && !Number.isNaN(Number(value))) {
    return Number(value);
  }
  if (typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean') {
    return typeof value === 'number' && !Number.isInteger(value) ? Math.round(value * 100) / 100 : value;
  }
  return String(value);
}

function scopeLabel(scope: string): string {
  return scope === 'tenant' ? 'Whole workspace' : scope === 'team' ? 'My teams' : 'My records';
}
