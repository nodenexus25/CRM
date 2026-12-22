import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import {
  type BillingCurrency,
  type LimitKey,
  type PlanCatalogResponse,
  type PlanFeatures,
  type PlanLimits,
  type PlanPrice,
  type PublicPlan,
} from '@talentflow/types';

import { PrismaService } from '@/infra/prisma/prisma.service';

import { syncPlanCatalog, type Db } from './plan-catalog-sync';

@Injectable()
export class PlanCatalogService implements OnApplicationBootstrap {
  private readonly logger = new Logger(PlanCatalogService.name);

  constructor(private readonly prisma: PrismaService) {}

  async onApplicationBootstrap(): Promise<void> {
    if (process.env.PLAN_CATALOG_SYNC === 'false') return;
    try {
      // Platform tables only; no tenant context needed.
      await syncPlanCatalog(this.prisma.client as unknown as Db, this.logger);
    } catch (error) {
      this.logger.error(`Plan catalogue sync failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** Public catalogue for the pricing page, signup and billing settings. */
  async catalog(currency?: BillingCurrency): Promise<PlanCatalogResponse> {
    const [plans, packs] = await Promise.all([
      this.prisma.client.plan.findMany({
        where: { isPublic: true },
        orderBy: { sortOrder: 'asc' },
        include: { versions: { where: { status: 'active' }, orderBy: { version: 'desc' }, take: 1 } },
      }),
      this.prisma.client.addOnPack.findMany({ where: { isActive: true }, orderBy: { code: 'asc' } }),
    ]);
    return {
      plans: plans.flatMap((plan): PublicPlan[] => {
        const version = plan.versions[0];
        if (!version) return [];
        const prices = (version.prices as unknown as PlanPrice[])
          .filter((price) => !currency || price.currency === currency)
          .map(({ stripePriceId: _s, razorpayPlanId: _r, ...price }) => price);
        return [
          {
            code: plan.code,
            name: plan.name,
            description: plan.description,
            sortOrder: plan.sortOrder,
            version: version.version,
            trialDays: version.trialDays,
            prices,
            limits: version.limits as PlanLimits,
            features: version.features as PlanFeatures,
            auditRetentionDays: version.auditRetentionDays,
          },
        ];
      }),
      addOns: packs.map((pack) => ({
        code: pack.code,
        name: pack.name,
        limitKey: pack.limitKey as LimitKey,
        quantity: pack.quantity,
        term: pack.term === 'recurring' ? 'recurring' : 'month',
        prices: (pack.prices as { currency: BillingCurrency; amountMinor: number }[]).filter(
          (price) => !currency || price.currency === currency,
        ),
      })),
      annualDiscount: 1 / 6,
    };
  }
}
