import { Injectable, Logger } from '@nestjs/common';
import {
  addZonedDays,
  isAdditive,
  METRICS,
  zonedDayKey,
  zonedDayStartFromKey,
} from '@talentflow/types';

import { requestContext } from '@/common/request-context';
import { PrismaService } from '@/infra/prisma/prisma.service';

import { rollupInsertSql } from './engine';
import { FACTS, type FactContext } from './facts';
import { loadMetricsSettings, rollupFingerprint, type MetricsSettings } from './metrics-settings';
import { MetricsCacheService } from './metrics-cache.service';

/** Days recomputed by the nightly job. */
export const NIGHTLY_WINDOW_DAYS = 90;
/** Days a refresh transaction covers at most. */
const CHUNK_DAYS = 31;

export interface RollupCoverage {
  coveredFrom: string | null;
  coveredTo: string | null;
  fingerprint: string;
}

const ROLLED_UP = METRICS.filter(isAdditive).map((metric) => metric.id);

/**
 * Writes `metric_daily` from the fact sources and tracks what it covers.
 *
 * A refresh deletes and re-inserts whole tenant-local days inside one
 * transaction per chunk, so a reader sees either the old or the new day, never
 * a half-written one. Coverage only grows contiguously: a refreshed range that
 * does not touch the covered window replaces it only when it is more recent.
 */
@Injectable()
export class MetricsRollupService {
  private readonly logger = new Logger(MetricsRollupService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: MetricsCacheService,
  ) {}

  async coverage(tenantId: string): Promise<RollupCoverage | null> {
    const row = await requestContext.runInTenant(tenantId, () =>
      this.prisma.client.metricRollupState.findUnique({ where: { tenantId } }),
    );
    if (!row) return null;
    return {
      coveredFrom: row.coveredFrom ? row.coveredFrom.toISOString().slice(0, 10) : null,
      coveredTo: row.coveredTo ? row.coveredTo.toISOString().slice(0, 10) : null,
      fingerprint: row.fingerprint,
    };
  }

  /** Recomputes `[fromDay, toDay)` (tenant-local, `toDay` clamped to today). */
  async refresh(tenantId: string, fromDay: string, toDay: string): Promise<{ days: number }> {
    const settings = await loadMetricsSettings(this.prisma, tenantId);
    const today = zonedDayKey(new Date(), settings.timezone);
    const to = toDay > today ? today : toDay;
    if (fromDay >= to) return { days: 0 };

    const fingerprint = rollupFingerprint(settings);
    const current = await this.coverage(tenantId);
    const stale = current !== null && current.fingerprint !== fingerprint;

    await requestContext.runInTenant(tenantId, async () => {
      if (stale) {
        await this.prisma.client.metricDaily.deleteMany({ where: { tenantId } });
      }
      let cursor = fromDay;
      while (cursor < to) {
        const next = minKey(addDaysKey(cursor, CHUNK_DAYS, settings.timezone), to);
        await this.refreshChunk(tenantId, cursor, next, settings);
        cursor = next;
      }
      await this.recordCoverage(tenantId, fromDay, to, fingerprint, stale ? null : current);
    });

    await this.cache.bump(tenantId);
    return { days: daysBetween(fromDay, to, settings.timezone) };
  }

  /** The trailing window for every live tenant. */
  async nightly(): Promise<{ tenants: number }> {
    const tenants = await this.prisma.asSystem(() =>
      this.prisma.client.tenant.findMany({
        where: { deletedAt: null, status: { in: ['ACTIVE', 'TRIAL', 'PAST_DUE'] } },
        select: { id: true },
      }),
    );
    for (const tenant of tenants) {
      try {
        const settings = await loadMetricsSettings(this.prisma, tenant.id);
        const today = zonedDayKey(new Date(), settings.timezone);
        await this.refresh(tenant.id, addDaysKey(today, -NIGHTLY_WINDOW_DAYS, settings.timezone), today);
        await requestContext.runInTenant(tenant.id, () =>
          this.prisma.client.metricRollupState.update({
            where: { tenantId: tenant.id },
            data: { lastFullRefreshAt: new Date() },
          }),
        );
      } catch (error) {
        this.logger.error(
          `Nightly rollup failed for tenant ${tenant.id}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return { tenants: tenants.length };
  }

  /** Default backfill: the last 400 days. */
  async defaultBackfillRange(tenantId: string): Promise<{ from: string; to: string }> {
    const settings = await loadMetricsSettings(this.prisma, tenantId);
    const today = zonedDayKey(new Date(), settings.timezone);
    return { from: addDaysKey(today, -400, settings.timezone), to: today };
  }

  private async refreshChunk(tenantId: string, from: string, to: string, settings: MetricsSettings): Promise<void> {
    const start = zonedDayStartFromKey(from, settings.timezone);
    const end = zonedDayStartFromKey(to, settings.timezone);
    const context: FactContext = {
      tenantId,
      start,
      end,
      asOf: end,
      timezone: settings.timezone,
      currency: settings.currency,
      hoursPerWeek: settings.hoursPerWeek,
      defaultBurdenPercent: settings.defaultBurdenPercent,
      capEnd: end,
    };

    await this.prisma.client.$transaction(
      async (tx) => {
        await tx.$executeRaw`DELETE FROM "metric_daily"
          WHERE "tenantId" = ${tenantId} AND "day" >= ${from}::date AND "day" < ${to}::date`;
        for (const metricId of ROLLED_UP) {
          const fact = FACTS[metricId];
          if (!fact) continue;
          await tx.$executeRaw(rollupInsertSql(tenantId, metricId, fact, context));
        }
      },
      { timeout: 300_000, maxWait: 30_000 },
    );
  }

  private async recordCoverage(
    tenantId: string,
    from: string,
    to: string,
    fingerprint: string,
    current: RollupCoverage | null,
  ): Promise<void> {
    let coveredFrom = from;
    let coveredTo = to;
    if (current?.coveredFrom && current.coveredTo) {
      const touches = from <= current.coveredTo && to >= current.coveredFrom;
      if (touches) {
        coveredFrom = minKey(from, current.coveredFrom);
        coveredTo = maxKey(to, current.coveredTo);
      } else if (current.coveredTo > to) {
        // An older, disjoint refresh leaves the (more recent) window alone.
        coveredFrom = current.coveredFrom;
        coveredTo = current.coveredTo;
      }
    }
    await this.prisma.client.metricRollupState.upsert({
      where: { tenantId },
      create: {
        tenantId,
        coveredFrom: new Date(`${coveredFrom}T00:00:00Z`),
        coveredTo: new Date(`${coveredTo}T00:00:00Z`),
        fingerprint,
      },
      update: {
        coveredFrom: new Date(`${coveredFrom}T00:00:00Z`),
        coveredTo: new Date(`${coveredTo}T00:00:00Z`),
        fingerprint,
      },
    });
  }
}

export function addDaysKey(key: string, days: number, timezone: string): string {
  return zonedDayKey(addZonedDays(zonedDayStartFromKey(key, timezone), days, timezone), timezone);
}

function daysBetween(from: string, to: string, timezone: string): number {
  let count = 0;
  let cursor = from;
  while (cursor < to && count < 100_000) {
    cursor = addDaysKey(cursor, 1, timezone);
    count += 1;
  }
  return count;
}

const minKey = (a: string, b: string) => (a < b ? a : b);
const maxKey = (a: string, b: string) => (a > b ? a : b);
