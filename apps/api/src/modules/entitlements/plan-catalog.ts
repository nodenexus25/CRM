import {
  annualFromMonthly,
  type BillingCurrency,
  type LimitKey,
  type OveragePolicy,
  type PlanFeatures,
  type PlanLimits,
  type PlanPrice,
} from '@talentflow/types';

/**
 * The plan catalogue, as code (Phase 5 / Module 1).
 *
 * `PlanCatalogService.sync()` writes this to `plans` / `plan_versions` at boot
 * and from the seed. A changed definition becomes version n+1 (content-hashed),
 * so existing subscribers keep what they bought until they move.
 *
 * PRICES ARE PLACEHOLDERS. Set real prices before launch
 * (docs/LAUNCH-CHECKLIST.md §Pricing). Then create the matching Stripe prices
 * and Razorpay plans and paste their ids into `providerIds` below, or set them
 * with `PLAN_PROVIDER_IDS` (JSON) without a deploy.
 */

export interface CatalogPlan {
  code: 'STARTER' | 'GROWTH' | 'PRO' | 'ENTERPRISE';
  name: string;
  description: string;
  /** Enterprise is sold by quote; it is not self-serve. */
  isPublic: boolean;
  /** Public plans are shown in this order; it is also the upgrade order. */
  sortOrder: number;
  trialDays: number;
  /** Monthly prices; annual prices are derived (two months free). */
  monthly: Record<BillingCurrency, { baseMinor: number; seatMinor: number }>;
  includedSeats: number;
  limits: PlanLimits;
  features: PlanFeatures;
  overage: Partial<Record<LimitKey, OveragePolicy>>;
  auditRetentionDays: number;
}

const NO_FEATURES: PlanFeatures = {
  reportBuilder: false,
  customDashboards: false,
  scheduledReports: false,
  clientPortal: false,
  deals: false,
  commissions: false,
  brandedResumes: false,
  customFields: false,
  sso: false,
  prioritySupport: false,
};

export const PLAN_CATALOG: readonly CatalogPlan[] = [
  {
    code: 'STARTER',
    name: 'Starter',
    description: 'For a solo recruiter or a two-person desk getting off spreadsheets.',
    isPublic: true,
    sortOrder: 1,
    trialDays: 14,
    monthly: { INR: { baseMinor: 1_999_00, seatMinor: 799_00 }, USD: { baseMinor: 29_00, seatMinor: 12_00 } },
    includedSeats: 2,
    limits: {
      seats: 5,
      activeJobs: 10,
      candidates: 2_000,
      storageGb: 5,
      aiParsesPerMonth: 100,
      aiCreditsPerMonth: 200,
      emailsPerDay: 200,
      scheduledReports: 0,
      customDashboards: 0,
      apiCallsPerMonth: 0,
    },
    features: { ...NO_FEATURES, customFields: true, brandedResumes: true },
    overage: {},
    auditRetentionDays: 30,
  },
  {
    code: 'GROWTH',
    name: 'Growth',
    description: 'For boutique agencies running a full desk with clients and BD.',
    isPublic: true,
    sortOrder: 2,
    trialDays: 14,
    monthly: { INR: { baseMinor: 4_999_00, seatMinor: 1_299_00 }, USD: { baseMinor: 79_00, seatMinor: 25_00 } },
    includedSeats: 3,
    limits: {
      seats: 25,
      activeJobs: 50,
      candidates: 25_000,
      storageGb: 50,
      aiParsesPerMonth: 1_000,
      aiCreditsPerMonth: 2_000,
      emailsPerDay: 1_000,
      scheduledReports: 5,
      customDashboards: 5,
      apiCallsPerMonth: 10_000,
    },
    features: {
      ...NO_FEATURES,
      reportBuilder: true,
      customDashboards: true,
      scheduledReports: true,
      deals: true,
      brandedResumes: true,
      customFields: true,
    },
    overage: { aiParsesPerMonth: 'block', emailsPerDay: 'block' },
    auditRetentionDays: 180,
  },
  {
    code: 'PRO',
    name: 'Pro',
    description: 'For multi-desk agencies that live in reports, commissions and client portals.',
    isPublic: true,
    sortOrder: 3,
    trialDays: 14,
    monthly: { INR: { baseMinor: 12_999_00, seatMinor: 1_999_00 }, USD: { baseMinor: 199_00, seatMinor: 39_00 } },
    includedSeats: 5,
    limits: {
      seats: 100,
      activeJobs: null,
      candidates: 250_000,
      storageGb: 250,
      aiParsesPerMonth: 5_000,
      aiCreditsPerMonth: 10_000,
      emailsPerDay: 5_000,
      scheduledReports: 50,
      customDashboards: 50,
      apiCallsPerMonth: 100_000,
    },
    features: {
      ...NO_FEATURES,
      reportBuilder: true,
      customDashboards: true,
      scheduledReports: true,
      clientPortal: true,
      deals: true,
      commissions: true,
      brandedResumes: true,
      customFields: true,
    },
    overage: {},
    auditRetentionDays: 365,
  },
  {
    code: 'ENTERPRISE',
    name: 'Enterprise',
    description: 'Custom limits, SSO, a security review and a named success manager.',
    isPublic: false,
    sortOrder: 4,
    trialDays: 14,
    monthly: { INR: { baseMinor: 39_999_00, seatMinor: 2_499_00 }, USD: { baseMinor: 599_00, seatMinor: 49_00 } },
    includedSeats: 10,
    limits: {
      seats: null,
      activeJobs: null,
      candidates: null,
      storageGb: 1_000,
      aiParsesPerMonth: 25_000,
      aiCreditsPerMonth: 50_000,
      emailsPerDay: 20_000,
      scheduledReports: null,
      customDashboards: null,
      apiCallsPerMonth: 1_000_000,
    },
    features: {
      reportBuilder: true,
      customDashboards: true,
      scheduledReports: true,
      clientPortal: true,
      deals: true,
      commissions: true,
      brandedResumes: true,
      customFields: true,
      sso: true,
      prioritySupport: true,
    },
    overage: {},
    auditRetentionDays: 730,
  },
];

export interface CatalogAddOn {
  code: string;
  name: string;
  limitKey: LimitKey;
  quantity: number;
  prices: { currency: BillingCurrency; amountMinor: number }[];
  term: 'month' | 'recurring';
}

/** Top-ups for metered limits (placeholders, like plan prices). */
export const ADD_ON_CATALOG: readonly CatalogAddOn[] = [
  {
    code: 'AI_PARSES_500',
    name: '+500 AI résumé parses',
    limitKey: 'aiParsesPerMonth',
    quantity: 500,
    prices: [
      { currency: 'INR', amountMinor: 999_00 },
      { currency: 'USD', amountMinor: 15_00 },
    ],
    term: 'month',
  },
  {
    code: 'STORAGE_50GB',
    name: '+50 GB storage',
    limitKey: 'storageGb',
    quantity: 50,
    prices: [
      { currency: 'INR', amountMinor: 499_00 },
      { currency: 'USD', amountMinor: 8_00 },
    ],
    term: 'recurring',
  },
  {
    code: 'EMAILS_1000',
    name: '+1,000 emails a day',
    limitKey: 'emailsPerDay',
    quantity: 1_000,
    prices: [
      { currency: 'INR', amountMinor: 699_00 },
      { currency: 'USD', amountMinor: 10_00 },
    ],
    term: 'recurring',
  },
];

/** Provider ids per plan/currency/interval, from `PLAN_PROVIDER_IDS` env (JSON) when set. */
type ProviderIds = Record<string, { stripePriceId?: string; razorpayPlanId?: string }>;

function providerIdsFromEnv(): ProviderIds {
  const raw = process.env.PLAN_PROVIDER_IDS;
  if (!raw) return {};
  try {
    return JSON.parse(raw) as ProviderIds;
  } catch {
    return {};
  }
}

/** `STARTER:INR:month` etc. */
export function priceKey(code: string, currency: BillingCurrency, interval: 'month' | 'year'): string {
  return `${code}:${currency}:${interval}`;
}

/** Expands a catalogue plan's monthly prices into the four price points a version stores. */
export function pricesFor(plan: CatalogPlan, ids: ProviderIds = providerIdsFromEnv()): PlanPrice[] {
  const prices: PlanPrice[] = [];
  for (const currency of ['INR', 'USD'] as const) {
    const monthly = plan.monthly[currency];
    for (const interval of ['month', 'year'] as const) {
      const provider = ids[priceKey(plan.code, currency, interval)] ?? {};
      prices.push({
        currency,
        interval,
        baseMinor: interval === 'month' ? monthly.baseMinor : annualFromMonthly(monthly.baseMinor),
        seatMinor: interval === 'month' ? monthly.seatMinor : annualFromMonthly(monthly.seatMinor),
        includedSeats: plan.includedSeats,
        stripePriceId: provider.stripePriceId ?? null,
        razorpayPlanId: provider.razorpayPlanId ?? null,
      });
    }
  }
  return prices;
}

/** Total for a number of seats at one price point, in minor units. */
export function priceForSeats(price: Pick<PlanPrice, 'baseMinor' | 'seatMinor' | 'includedSeats'>, seats: number): number {
  return price.baseMinor + Math.max(0, seats - price.includedSeats) * price.seatMinor;
}
