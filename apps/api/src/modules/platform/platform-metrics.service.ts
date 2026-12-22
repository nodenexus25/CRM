import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { HealthFactors, PlatformMetricsSummary } from '@talentflow/types';

import type { AppConfig } from '@/config/configuration';
import { PrismaService } from '@/infra/prisma/prisma.service';

import {
  cohortNrr,
  computeMonthMetrics,
  healthScore,
  isPaying,
  monthlyRecurringMinor,
  previousMonth,
  toUsdCents,
  type PriceLike,
  type SnapshotLike,
} from './saas-metrics';

const DAY_MS = 86_400_000;
const OPEN_TICKET_STATUSES = ['OPEN', 'IN_PROGRESS', 'WAITING_ON_CUSTOMER'] as const;

export interface TenantLiveMetrics {
  mrrMinor: number;
  mrrUsdCents: number;
  currency: string;
  planCode: string | null;
  status: string;
  seats: number;
  activeUsers: number;
  aiCredits: number;
  aiParses: number;
  aiCostUsdCents: number;
  health: { score: number; factors: HealthFactors };
  trialStartedAt: Date | null;
  convertedAt: Date | null;
}

export function monthStart(at: Date): Date {
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1));
}

/**
 * Writes the monthly snapshot of every workspace (nightly, and on demand) and
 * turns the snapshots into the console's SaaS metrics. Cross-tenant by
 * definition: every query here runs in `asSystem` with an explicit tenant
 * filter (SECURITY.md §3).
 */
@Injectable()
export class PlatformMetricsService {
  private readonly logger = new Logger(PlatformMetricsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  private get platform() {
    return this.config.get('platform', { infer: true });
  }

  /** Live numbers for one workspace (used by the rollup and the tenant detail). */
  async live(tenantId: string, now = new Date()): Promise<TenantLiveMetrics> {
    return this.prisma.asSystem(async () => {
      const db = this.prisma.client;
      const since14 = new Date(now.getTime() - 14 * DAY_MS);
      const since30 = new Date(now.getTime() - 30 * DAY_MS);
      const since7 = new Date(now.getTime() - 7 * DAY_MS);
      const period = now.toISOString().slice(0, 7);

      const [tenant, subscription, addOns, seats, active14, active30, counters, jobs, candidates, applications, placements, sampleCandidates, billingDetails, openTickets, failedJobs, firstPaid] =
        await Promise.all([
          db.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { onboardedAt: true } }),
          db.subscription.findUnique({ where: { tenantId }, include: { plan: { select: { code: true } }, planVersion: { select: { prices: true } } } }),
          db.tenantAddOn.findMany({
            where: { tenantId, status: 'active', OR: [{ endsAt: null }, { endsAt: { gt: now } }] },
            include: { pack: { select: { prices: true, quantity: true } } },
          }),
          db.user.count({ where: { tenantId, deletedAt: null, status: { in: ['ACTIVE', 'INVITED'] } } }),
          db.user.count({ where: { tenantId, deletedAt: null, lastLoginAt: { gte: since14 } } }),
          db.user.count({ where: { tenantId, deletedAt: null, lastLoginAt: { gte: since30 } } }),
          db.usageCounter.findMany({ where: { tenantId, period, key: { in: ['aiCreditsPerMonth', 'aiParsesPerMonth'] } } }),
          db.job.count({ where: { tenantId, createdAt: { gte: since30 } } }),
          db.candidate.count({ where: { tenantId, createdAt: { gte: since30 } } }),
          db.application.count({ where: { tenantId, createdAt: { gte: since30 } } }),
          db.placement.count({ where: { tenantId, createdAt: { gte: since30 } } }),
          db.sampleRecord.count({ where: { tenantId, entity: 'Candidate' } }),
          db.billingDetails.findUnique({ where: { tenantId }, select: { tenantId: true } }),
          db.supportTicket.count({ where: { tenantId, status: { in: [...OPEN_TICKET_STATUSES] } } }),
          db.deadLetterJob.count({ where: { tenantId, failedAt: { gte: since7 } } }),
          db.invoice.findFirst({ where: { tenantId, status: 'PAID', paidAt: { not: null } }, orderBy: { paidAt: 'asc' }, select: { paidAt: true } }),
        ]);
      const allCandidates = await db.candidate.count({ where: { tenantId, deletedAt: null } });

      const status = subscription?.status ?? 'NONE';
      const currency = subscription?.currency ?? 'USD';
      const mrrMinor = subscription
        ? monthlyRecurringMinor({
            status,
            currency,
            interval: subscription.interval,
            seats: subscription.seats,
            prices: (((subscription.planVersion ?? (await this.activeVersion(subscription.planId)))?.prices ?? []) as unknown as PriceLike[]),
            // `quantity` is units granted; packs bought = units ÷ units per pack.
            addOns: addOns.map((row) => ({
              quantity: Math.max(1, Math.round(row.quantity / Math.max(1, row.pack.quantity))),
              prices: (row.pack.prices ?? []) as unknown as Array<{ currency: string; amountMinor: number }>,
            })),
          })
        : 0;
      const aiCredits = counters.find((row) => row.key === 'aiCreditsPerMonth')?.quantity ?? 0;
      const aiParses = counters.find((row) => row.key === 'aiParsesPerMonth')?.quantity ?? 0;
      const aiCostUsdCents = Math.round((aiCredits * this.platform.aiCreditCostUsd + aiParses * this.platform.aiParseCostUsd) * 100);

      return {
        mrrMinor,
        mrrUsdCents: toUsdCents(mrrMinor, currency, this.platform.fxRates),
        currency,
        planCode: subscription?.plan.code ?? null,
        status,
        seats,
        activeUsers: active30,
        aiCredits,
        aiParses,
        aiCostUsdCents,
        health: healthScore({
          seats,
          activeUsers14d: active14,
          coreActions30d: jobs + candidates + applications + placements,
          subscriptionStatus: subscription?.status ?? null,
          onboarded: Boolean(tenant.onboardedAt),
          hasRealData: allCandidates > sampleCandidates,
          hasBillingDetails: Boolean(billingDetails),
          openTickets,
          failedJobs7d: failedJobs,
        }),
        trialStartedAt: subscription?.trialEndsAt ? subscription.createdAt : null,
        convertedAt: firstPaid?.paidAt ?? (subscription && isPaying(subscription.status) && !subscription.trialEndsAt ? subscription.createdAt : null),
      };
    });
  }

  /** Prices of a plan's active version, for subscriptions not pinned to one. */
  private async activeVersion(planId: string): Promise<{ prices: unknown } | null> {
    return this.prisma.client.planVersion.findFirst({
      where: { planId, status: 'active' },
      orderBy: { version: 'desc' },
      select: { prices: true },
    });
  }

  /** Upserts this month's snapshot for every customer workspace. */
  async rollup(now = new Date()): Promise<{ tenants: number; month: string }> {
    const month = monthStart(now);
    const tenants = await this.prisma.asSystem(() =>
      this.prisma.client.tenant.findMany({ where: { isPlatform: false, deletedAt: null }, select: { id: true, name: true } }),
    );
    for (const tenant of tenants) {
      try {
        const live = await this.live(tenant.id, now);
        const data = {
          tenantName: tenant.name,
          planCode: live.planCode,
          status: live.status,
          currency: live.currency,
          mrrMinor: live.mrrMinor,
          mrrUsdCents: live.mrrUsdCents,
          seats: live.seats,
          activeUsers: live.activeUsers,
          aiCredits: live.aiCredits,
          aiParses: live.aiParses,
          aiCostUsdCents: live.aiCostUsdCents,
          healthScore: live.health.score,
          trialStartedAt: live.trialStartedAt,
          convertedAt: live.convertedAt,
        };
        await this.prisma.asSystem(() =>
          this.prisma.client.platformMetricSnapshot.upsert({
            where: { month_tenantId: { month, tenantId: tenant.id } },
            update: data,
            create: { month, tenantId: tenant.id, ...data },
          }),
        );
      } catch (error) {
        this.logger.warn(`Metrics rollup skipped ${tenant.id}: ${(error as Error).message}`);
      }
    }
    return { tenants: tenants.length, month: month.toISOString().slice(0, 7) };
  }

  async summary(monthCount = 12, now = new Date()): Promise<PlatformMetricsSummary> {
    const current = monthStart(now).toISOString().slice(0, 7);
    const months: string[] = [current];
    while (months.length < monthCount) months.unshift(previousMonth(months[0]!));
    // 12 more months back for the 12-month NRR cohort and reactivation history.
    let earliest = months[0]!;
    for (let i = 0; i < 13; i += 1) earliest = previousMonth(earliest);

    const [rows, tenants] = await this.prisma.asSystem(() =>
      Promise.all([
        this.prisma.client.platformMetricSnapshot.findMany({
          where: { month: { gte: new Date(`${earliest}-01T00:00:00Z`) } },
          select: { month: true, tenantId: true, mrrUsdCents: true, trialStartedAt: true, convertedAt: true, aiCostUsdCents: true, status: true, updatedAt: true },
        }),
        this.prisma.client.tenant.groupBy({ by: ['status'], where: { isPlatform: false, deletedAt: null }, _count: { _all: true } }),
      ]),
    );
    const snapshots: SnapshotLike[] = rows.map((row) => ({
      month: row.month.toISOString().slice(0, 7),
      tenantId: row.tenantId,
      mrrUsdCents: row.mrrUsdCents,
      trialStartedAt: row.trialStartedAt,
      convertedAt: row.convertedAt,
      aiCostUsdCents: row.aiCostUsdCents,
    }));
    const metrics = computeMonthMetrics(months, snapshots);
    const latest = metrics[metrics.length - 1]!;
    const currentRows = rows.filter((row) => row.month.toISOString().slice(0, 7) === current);
    const yearAgo = (() => {
      let month = current;
      for (let i = 0; i < 12; i += 1) month = previousMonth(month);
      return month;
    })();

    const since90 = new Date(now.getTime() - 90 * DAY_MS);
    const trials90 = currentRows.filter((row) => row.trialStartedAt && row.trialStartedAt >= since90);
    const computedAt = currentRows.reduce<Date | null>((latestAt, row) => (!latestAt || row.updatedAt > latestAt ? row.updatedAt : latestAt), null);

    return {
      months: metrics,
      current: {
        mrrUsdCents: latest.mrrUsdCents,
        arrUsdCents: latest.mrrUsdCents * 12,
        payingTenants: latest.payingTenants,
        trialingTenants: currentRows.filter((row) => row.status === 'TRIALING').length,
        pastDueTenants: currentRows.filter((row) => row.status === 'PAST_DUE').length,
        totalTenants: tenants.reduce((total, row) => total + row._count._all, 0),
        nrr12: cohortNrr(yearAgo, current, snapshots),
        trialConversion90d: trials90.length ? Math.round((trials90.filter((row) => row.convertedAt).length / trials90.length) * 10_000) / 10_000 : null,
      },
      computedAt: computedAt?.toISOString() ?? null,
      fxRates: this.platform.fxRates,
    };
  }
}
