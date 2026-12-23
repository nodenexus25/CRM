import type { BillingCurrency, PlanCatalogResponse, PublicPlan, PublicPlanPrice } from '@talentflow/types';

import snapshot from '../../content/plans.snapshot.json';
import { site } from './site';

/**
 * Pricing comes from the public plan API (`GET /plans`), the same catalogue the
 * app bills from. The build fetches it (MARKETING_API_URL, falling back to the
 * public API URL); if the API is unreachable the committed snapshot is used and
 * the build says so. The pricing page refetches in the browser, so a price
 * change shows without a rebuild.
 */
export async function loadCatalog(): Promise<{ catalog: PlanCatalogResponse; source: 'api' | 'snapshot' }> {
  const base = process.env.MARKETING_API_URL ? `${process.env.MARKETING_API_URL.replace(/\/+$/, '')}/${process.env.NEXT_PUBLIC_API_PREFIX ?? 'api/v1'}` : site.apiUrl;
  try {
    const response = await fetch(`${base}/plans`, { signal: AbortSignal.timeout(4_000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = (await response.json()) as { data: PlanCatalogResponse };
    if (!body.data?.plans?.length) throw new Error('empty catalogue');
    return { catalog: body.data, source: 'api' };
  } catch (error) {
    console.warn(`[marketing] plan API unreachable (${error instanceof Error ? error.message : String(error)}); using content/plans.snapshot.json`);
    return { catalog: snapshot as unknown as PlanCatalogResponse, source: 'snapshot' };
  }
}

export function priceFor(plan: PublicPlan, currency: BillingCurrency, interval: 'month' | 'year'): PublicPlanPrice | undefined {
  return plan.prices.find((price) => price.currency === currency && price.interval === interval);
}

export function money(minor: number, currency: BillingCurrency): string {
  return new Intl.NumberFormat(currency === 'INR' ? 'en-IN' : 'en-US', {
    style: 'currency',
    currency,
    maximumFractionDigits: minor % 100 === 0 ? 0 : 2,
  }).format(minor / 100);
}

/** The per-month figure shown on a card: annual prices are shown as their monthly equivalent. */
export function monthly(price: PublicPlanPrice): { base: number; seat: number } {
  const divisor = price.interval === 'year' ? 12 : 1;
  return { base: Math.round(price.baseMinor / divisor), seat: Math.round(price.seatMinor / divisor) };
}
