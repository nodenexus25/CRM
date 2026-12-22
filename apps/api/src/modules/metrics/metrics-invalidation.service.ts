import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { zonedDayKey } from '@talentflow/types';

import { PrismaService } from '@/infra/prisma/prisma.service';
import { onTenantWrite } from '@/infra/prisma/tenancy.extension';
import { QUEUE_NAMES, type MetricsJob } from '@/infra/queue/queue.constants';

import { MetricsCacheService } from './metrics-cache.service';
import { addDaysKey, MetricsRollupService } from './metrics-rollup.service';
import { loadMetricsSettings } from './metrics-settings';

/** Models whose rows feed at least one fact source. */
const FACT_MODELS = new Set([
  'Activity',
  'Application',
  'Candidate',
  'CommissionSplit',
  'Deal',
  'EmailMessage',
  'EmailOptOut',
  'ExchangeRate',
  'Interview',
  'Job',
  'Offer',
  'Placement',
  'StageHistory',
  'Task',
  'TeamMember',
  'User',
]);

/** Incremental refreshes wait this long so a burst of edits becomes one job. */
const REFRESH_DELAY_MS = 30_000;

/**
 * Keeps cached and rolled-up metrics in step with writes.
 *
 *  - **Every** successful write to a fact-bearing model bumps the tenant's
 *    cache version (via the tenancy extension's write hook), so a cached answer
 *    never outlives the data it was computed from.
 *  - Writes that move facts into **past** days (a back-dated activity, an
 *    edited placement, a new exchange rate) call `touch` / `touchRange`, which
 *    enqueues a debounced refresh of exactly the covered days affected. Today
 *    is always read live, so writes about "now" need nothing more.
 */
@Injectable()
export class MetricsInvalidationService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MetricsInvalidationService.name);
  private unsubscribe: (() => void) | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: MetricsCacheService,
    private readonly rollups: MetricsRollupService,
    @InjectQueue(QUEUE_NAMES.metrics) private readonly queue: Queue<MetricsJob>,
  ) {}

  onModuleInit(): void {
    this.unsubscribe = onTenantWrite((model, tenantId) => {
      if (FACT_MODELS.has(model)) this.cache.bumpSoon(tenantId);
    });
  }

  onModuleDestroy(): void {
    this.unsubscribe?.();
  }

  /** Refreshes the tenant-local days containing each instant. */
  async touch(tenantId: string, instants: (Date | null | undefined)[]): Promise<void> {
    const dates = instants.filter((value): value is Date => value instanceof Date);
    if (dates.length === 0) {
      await this.cache.bump(tenantId);
      return;
    }
    const min = new Date(Math.min(...dates.map((date) => date.getTime())));
    const max = new Date(Math.max(...dates.map((date) => date.getTime())));
    await this.touchRange(tenantId, min, max);
  }

  /** Refreshes every covered day from `from` to `to` (inclusive; `null` = until today). */
  async touchRange(tenantId: string, from: Date, to: Date | null): Promise<void> {
    await this.cache.bump(tenantId);
    try {
      const coverage = await this.rollups.coverage(tenantId);
      if (!coverage?.coveredFrom || !coverage.coveredTo) return;

      const settings = await loadMetricsSettings(this.prisma, tenantId);
      const today = zonedDayKey(new Date(), settings.timezone);
      const fromKey = zonedDayKey(from, settings.timezone);
      const toKey = to ? addDaysKey(zonedDayKey(to, settings.timezone), 1, settings.timezone) : today;

      const start = fromKey > coverage.coveredFrom ? fromKey : coverage.coveredFrom;
      const endCandidates = [toKey, coverage.coveredTo, today].sort();
      const end = endCandidates[0] ?? today;
      if (start >= end) return;

      await this.enqueueRefresh(tenantId, start, end);
    } catch (error) {
      // The nightly rebuild repairs anything a failed enqueue missed.
      this.logger.warn(`Could not schedule a rollup refresh: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private async enqueueRefresh(tenantId: string, from: string, to: string): Promise<void> {
    // Suites drive refreshes explicitly; a background worker racing a
    // truncate would make them order-dependent.
    if (process.env.NODE_ENV === 'test') return;
    await this.queue.add(
      'refresh',
      { kind: 'refresh', tenantId, from, to },
      {
        delay: REFRESH_DELAY_MS,
        deduplication: { id: `refresh-${tenantId}-${from}-${to}`, ttl: REFRESH_DELAY_MS },
        removeOnComplete: 200,
        removeOnFail: 500,
        attempts: 3,
        backoff: { type: 'exponential', delay: 10_000 },
      },
    );
  }
}
