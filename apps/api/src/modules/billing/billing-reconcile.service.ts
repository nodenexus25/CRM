import { Injectable, Logger } from '@nestjs/common';
import type { BillingDriftItem } from '@talentflow/types';
import type { Prisma, SubscriptionStatus } from '@prisma/client';

import { requestContext } from '@/common/request-context';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { EntitlementService } from '@/modules/entitlements/entitlement.service';

import type { ProviderSubscription } from './providers/payment-provider';
import { PaymentProviderRegistry, providerIdOf } from './providers/provider-registry';

const STATUS: Record<ProviderSubscription['status'], SubscriptionStatus | null> = {
  trialing: 'ACTIVE',
  active: 'ACTIVE',
  past_due: 'PAST_DUE',
  unpaid: 'UNPAID',
  paused: 'PAUSED',
  canceled: 'CANCELED',
  incomplete: null,
};

/** Period ends within this many ms are the same (providers round differently). */
const PERIOD_TOLERANCE_MS = 5 * 60_000;

/**
 * Nightly reconciliation (docs/PHASE-5-PLAN.md §3.2): fetch every paid
 * subscription from its provider and compare. The provider is the source of
 * truth for status, period end and the cancel flag, so those are fixed and
 * recorded (`BillingDrift`, `fixed = true`); a seat mismatch is recorded for a
 * person to look at, because either side may be the one that is wrong.
 */
@Injectable()
export class BillingReconcileService {
  private readonly logger = new Logger(BillingReconcileService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly providers: PaymentProviderRegistry,
    private readonly entitlements: EntitlementService,
  ) {}

  async run(): Promise<{ checked: number; drift: number; errors: number }> {
    const subs = await this.prisma.asSystem(() =>
      this.prisma.client.subscription.findMany({
        where: { provider: { in: ['STRIPE', 'RAZORPAY', 'FAKE'] }, providerSubscriptionId: { not: null } },
        select: {
          id: true,
          tenantId: true,
          provider: true,
          providerSubscriptionId: true,
          status: true,
          seats: true,
          currentPeriodEnd: true,
          cancelAtPeriodEnd: true,
        },
      }),
    );
    let drift = 0;
    let errors = 0;
    for (const sub of subs) {
      const providerId = providerIdOf(sub.provider);
      if (!providerId) continue;
      const provider = this.providers.get(providerId);
      if (!provider.isEnabled()) continue;
      let theirs: ProviderSubscription | null;
      try {
        theirs = await provider.fetchSubscription(sub.providerSubscriptionId as string);
      } catch (error) {
        errors += 1;
        this.logger.warn(`Reconcile: could not fetch ${providerId} ${sub.providerSubscriptionId}: ${error instanceof Error ? error.message : String(error)}`);
        continue;
      }
      if (!theirs) continue;

      const found: { field: string; ours: string | null; theirs: string | null; fix?: Prisma.SubscriptionUncheckedUpdateInput }[] = [];
      const status = STATUS[theirs.status];
      if (status && status !== sub.status) found.push({ field: 'status', ours: sub.status, theirs: status, fix: { status } });
      if (
        theirs.currentPeriodEnd &&
        (!sub.currentPeriodEnd || Math.abs(theirs.currentPeriodEnd.getTime() - sub.currentPeriodEnd.getTime()) > PERIOD_TOLERANCE_MS)
      ) {
        found.push({
          field: 'currentPeriodEnd',
          ours: sub.currentPeriodEnd?.toISOString() ?? null,
          theirs: theirs.currentPeriodEnd.toISOString(),
          fix: { currentPeriodEnd: theirs.currentPeriodEnd, currentPeriodStart: theirs.currentPeriodStart ?? undefined },
        });
      }
      if (provider.cancelMode === 'provider' && theirs.cancelAtPeriodEnd !== sub.cancelAtPeriodEnd) {
        found.push({
          field: 'cancelAtPeriodEnd',
          ours: String(sub.cancelAtPeriodEnd),
          theirs: String(theirs.cancelAtPeriodEnd),
          fix: { cancelAtPeriodEnd: theirs.cancelAtPeriodEnd },
        });
      }
      if (providerId !== 'razorpay' && theirs.seats !== sub.seats) {
        found.push({ field: 'seats', ours: String(sub.seats), theirs: String(theirs.seats) });
      }
      if (found.length === 0) continue;

      drift += found.length;
      const fix = Object.assign({}, ...found.map((item) => item.fix ?? {})) as Prisma.SubscriptionUncheckedUpdateInput;
      await requestContext.runInTenant(sub.tenantId, async () => {
        if (Object.keys(fix).length > 0) await this.prisma.client.subscription.update({ where: { id: sub.id }, data: fix });
      });
      await this.prisma.asSystem(() =>
        this.prisma.client.billingDrift.createMany({
          data: found.map((item) => ({
            tenantId: sub.tenantId,
            subscriptionId: sub.id,
            field: item.field,
            ours: item.ours,
            theirs: item.theirs,
            fixed: Boolean(item.fix),
            resolvedAt: item.fix ? new Date() : null,
          })),
        }),
      );
      await this.entitlements.invalidate(sub.tenantId);
    }
    if (drift || errors) this.logger.log(`Billing reconcile: ${subs.length} checked, ${drift} drift, ${errors} errors`);
    return { checked: subs.length, drift, errors };
  }

  async list(openOnly: boolean): Promise<BillingDriftItem[]> {
    const rows = await this.prisma.asSystem(() =>
      this.prisma.client.billingDrift.findMany({
        where: openOnly ? { resolvedAt: null } : {},
        orderBy: { detectedAt: 'desc' },
        take: 200,
      }),
    );
    return rows.map((row) => ({
      ...row,
      detectedAt: row.detectedAt.toISOString(),
      resolvedAt: row.resolvedAt?.toISOString() ?? null,
    }));
  }
}
