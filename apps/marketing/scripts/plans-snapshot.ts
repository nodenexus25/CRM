/**
 * Writes content/plans.snapshot.json, the pricing the site falls back to when
 * the plan API cannot be reached at build time.
 *
 *   pnpm --filter @talentflow/marketing plans:snapshot            # from the catalogue code
 *   pnpm --filter @talentflow/marketing plans:snapshot --api URL  # from a running API
 *
 * The default reads the same `PLAN_CATALOG` the API syncs to the database, so
 * the snapshot matches what a fresh API would serve. Run it after changing
 * plan prices and commit the result.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { PlanCatalogResponse } from '@talentflow/types';

import { ADD_ON_CATALOG, PLAN_CATALOG, pricesFor } from '../../api/src/modules/entitlements/plan-catalog';

const OUT = join(__dirname, '..', 'content', 'plans.snapshot.json');

async function fromApi(base: string): Promise<PlanCatalogResponse> {
  const response = await fetch(`${base.replace(/\/+$/, '')}/api/v1/plans`);
  if (!response.ok) throw new Error(`GET /plans → HTTP ${response.status}`);
  return ((await response.json()) as { data: PlanCatalogResponse }).data;
}

function fromCode(): PlanCatalogResponse {
  return {
    plans: PLAN_CATALOG.filter((plan) => plan.isPublic)
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((plan) => ({
        code: plan.code,
        name: plan.name,
        description: plan.description,
        sortOrder: plan.sortOrder,
        version: 1,
        trialDays: plan.trialDays,
        prices: pricesFor(plan, {}).map(({ stripePriceId: _s, razorpayPlanId: _r, ...price }) => price),
        limits: plan.limits,
        features: plan.features,
        auditRetentionDays: plan.auditRetentionDays,
      })),
    addOns: ADD_ON_CATALOG.map((pack) => ({ code: pack.code, name: pack.name, limitKey: pack.limitKey, quantity: pack.quantity, term: pack.term, prices: pack.prices })),
    annualDiscount: 1 / 6,
  };
}

async function main() {
  const apiIndex = process.argv.indexOf('--api');
  const catalog = apiIndex > -1 && process.argv[apiIndex + 1] ? await fromApi(process.argv[apiIndex + 1]!) : fromCode();
  writeFileSync(OUT, `${JSON.stringify(catalog, null, 2)}\n`);
  process.stdout.write(`Wrote ${catalog.plans.length} plans and ${catalog.addOns.length} add-ons to ${OUT}\n`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
