import { z } from 'zod';

/**
 * Plans, entitlements and usage (Phase 5, Module 1).
 *
 * One catalogue of every limit and feature a plan can carry. The API's
 * `EntitlementService`, the web's `useEntitlements()`, the pricing page and the
 * super admin plan editor all read these keys, so a new entitlement is added in
 * exactly one place.
 */

// -----------------------------------------------------------------------------
// Limits
// -----------------------------------------------------------------------------

export const LIMIT_KEYS = [
  'seats',
  'activeJobs',
  'candidates',
  'storageGb',
  'aiParsesPerMonth',
  'aiCreditsPerMonth',
  'emailsPerDay',
  'scheduledReports',
  'customDashboards',
  'apiCallsPerMonth',
] as const;
export type LimitKey = (typeof LIMIT_KEYS)[number];

/** How a limit is counted. `period` limits reset; `level` limits are a current count. */
export type LimitWindow = 'level' | 'day' | 'month';

export interface LimitDefinition {
  label: string;
  /** Shown next to the number in meters, e.g. "jobs". */
  unit: string;
  window: LimitWindow;
  /** Usage key the meter reads (`UsageEvent.key` for period limits). */
  description: string;
  /** Phase 6 features are listed but not metered yet. */
  phase?: number;
}

export const LIMITS: Record<LimitKey, LimitDefinition> = {
  seats: { label: 'Seats', unit: 'users', window: 'level', description: 'Active users in the workspace.' },
  activeJobs: { label: 'Active jobs', unit: 'jobs', window: 'level', description: 'Jobs that are open or on hold.' },
  candidates: { label: 'Candidates', unit: 'candidates', window: 'level', description: 'Candidate profiles stored.' },
  storageGb: { label: 'Storage', unit: 'GB', window: 'level', description: 'Résumés, documents and exports, recomputed nightly.' },
  aiParsesPerMonth: { label: 'AI résumé parses', unit: 'parses / month', window: 'month', description: 'Résumés parsed with the AI parser.' },
  aiCreditsPerMonth: { label: 'AI credits', unit: 'credits / month', window: 'month', description: 'Matching, summaries, JD generation and semantic search.' },
  emailsPerDay: { label: 'Emails', unit: 'emails / day', window: 'day', description: 'Emails sent from the app.' },
  scheduledReports: { label: 'Scheduled reports', unit: 'schedules', window: 'level', description: 'Active report schedules.' },
  customDashboards: { label: 'Custom dashboards', unit: 'dashboards', window: 'level', description: 'Dashboards built by the workspace.' },
  apiCallsPerMonth: { label: 'API calls', unit: 'calls / month', window: 'month', description: 'Public API requests.', phase: 6 },
};

// -----------------------------------------------------------------------------
// Features
// -----------------------------------------------------------------------------

export const FEATURE_KEYS = [
  'reportBuilder',
  'customDashboards',
  'scheduledReports',
  'clientPortal',
  'deals',
  'commissions',
  'brandedResumes',
  'customFields',
  'sso',
  'prioritySupport',
] as const;
export type FeatureKey = (typeof FEATURE_KEYS)[number];

export const FEATURES: Record<FeatureKey, { label: string; description: string; phase?: number }> = {
  reportBuilder: { label: 'Custom report builder', description: 'Build, save and share your own reports.' },
  customDashboards: { label: 'Custom dashboards', description: 'Design dashboards and publish them to roles and teams.' },
  scheduledReports: { label: 'Scheduled reports', description: 'Email any report on a schedule.' },
  clientPortal: { label: 'Client portal', description: 'Let clients review submissions online.', phase: 6 },
  deals: { label: 'BD pipeline', description: 'Track deals with prospective clients.' },
  commissions: { label: 'Commission tracking', description: 'Split placement revenue between recruiters.' },
  brandedResumes: { label: 'Branded résumés', description: 'Send résumés on your letterhead, with contact details hidden.' },
  customFields: { label: 'Custom fields', description: 'Add your own fields to candidates, jobs and clients.' },
  sso: { label: 'Single sign-on', description: 'SAML / OIDC sign-in with your identity provider.' },
  prioritySupport: { label: 'Priority support', description: 'Faster response times from our team.' },
};

// -----------------------------------------------------------------------------
// Plan versions
// -----------------------------------------------------------------------------

export const CURRENCIES = ['INR', 'USD'] as const;
export type BillingCurrency = (typeof CURRENCIES)[number];
export const billingCurrencySchema = z.enum(CURRENCIES);

export const BILLING_INTERVALS = ['month', 'year'] as const;
export type BillingIntervalKey = (typeof BILLING_INTERVALS)[number];
export const planIntervalSchema = z.enum(BILLING_INTERVALS);

/** `null` means unlimited. */
const limitValueSchema = z.number().int().min(0).nullable();

export const planLimitsSchema = z.object(
  Object.fromEntries(LIMIT_KEYS.map((key) => [key, limitValueSchema])) as Record<LimitKey, typeof limitValueSchema>,
);
export type PlanLimits = z.infer<typeof planLimitsSchema>;

export const planFeaturesSchema = z.object(
  Object.fromEntries(FEATURE_KEYS.map((key) => [key, z.boolean()])) as Record<FeatureKey, z.ZodBoolean>,
);
export type PlanFeatures = z.infer<typeof planFeaturesSchema>;

export const OVERAGE_POLICIES = ['block', 'allow'] as const;
export type OveragePolicy = (typeof OVERAGE_POLICIES)[number];

export const planPriceSchema = z.object({
  currency: billingCurrencySchema,
  interval: planIntervalSchema,
  /** Base price per interval, in minor units (paise / cents). */
  baseMinor: z.number().int().min(0),
  /** Price of each seat above `includedSeats`, per interval, in minor units. */
  seatMinor: z.number().int().min(0),
  includedSeats: z.number().int().min(1),
  /** Provider price / plan ids, filled once created in the provider dashboards. */
  stripePriceId: z.string().trim().max(120).nullish(),
  razorpayPlanId: z.string().trim().max(120).nullish(),
});
export type PlanPrice = z.infer<typeof planPriceSchema>;

export const planVersionInputSchema = z.object({
  trialDays: z.number().int().min(0).max(90).default(14),
  prices: z.array(planPriceSchema).min(1).max(8),
  limits: planLimitsSchema,
  features: planFeaturesSchema,
  /** Per-limit behaviour at 100 %: refuse the write, or allow and meter the overage. */
  overage: z.record(z.enum(LIMIT_KEYS), z.enum(OVERAGE_POLICIES)).default({}),
  auditRetentionDays: z.number().int().min(7).max(3650).default(90),
});
export type PlanVersionInput = z.infer<typeof planVersionInputSchema>;

/** Annual price for 12 months at a discount (~17 % ≈ two months free), rounded to a whole unit. */
export function annualFromMonthly(monthlyMinor: number, discount = 1 / 6): number {
  return Math.round((monthlyMinor * 12 * (1 - discount)) / 100) * 100;
}

// -----------------------------------------------------------------------------
// Entitlements as the client sees them
// -----------------------------------------------------------------------------

export const ACCESS_STATES = ['full', 'read_only', 'suspended'] as const;
export type AccessState = (typeof ACCESS_STATES)[number];

export interface LimitStatus {
  key: LimitKey;
  /** `null` = unlimited. */
  limit: number | null;
  usage: number;
  /** 0–100+, `null` when unlimited. */
  percent: number | null;
  overage: OveragePolicy;
}

export interface EntitlementsView {
  /** `false` for internal / legacy workspaces without a subscription: everything allowed. */
  managed: boolean;
  planCode: string;
  planName: string;
  planVersion: number;
  status: string;
  access: AccessState;
  /** Why the workspace is not `full`, in plain English. */
  accessReason: string | null;
  trialEndsAt: string | null;
  currentPeriodEnd: string | null;
  features: Record<FeatureKey, boolean>;
  limits: Record<LimitKey, LimitStatus>;
}

/** Body of a 402 when a write would exceed a limit or needs a feature. */
export interface UpgradeRequiredDetails {
  reason: 'limit' | 'feature' | 'read_only';
  key: LimitKey | FeatureKey | null;
  limit?: number | null;
  usage?: number;
  /** Cheapest public plan that would allow it, when there is one. */
  upgradeTo?: { code: string; name: string } | null;
}

// -----------------------------------------------------------------------------
// Overrides & add-ons (super admin)
// -----------------------------------------------------------------------------

export const entitlementOverrideSchema = z
  .object({
    kind: z.enum(['limit', 'feature', 'trial']),
    key: z.string().trim().min(1).max(64),
    /** Limits: the new limit (null = unlimited). Features: 1 = on, 0 = off. Trial: extra days. */
    value: z.number().int().min(0).nullable(),
    expiresAt: z.coerce.date().nullable(),
    reason: z.string().trim().min(3).max(500),
  })
  .superRefine((value, context) => {
    if (value.kind === 'limit' && !(LIMIT_KEYS as readonly string[]).includes(value.key)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['key'], message: 'Unknown limit' });
    }
    if (value.kind === 'feature' && !(FEATURE_KEYS as readonly string[]).includes(value.key)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['key'], message: 'Unknown feature' });
    }
    if (value.kind === 'trial' && (value.value === null || value.value < 1 || value.value > 90)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['value'], message: 'Extend by 1–90 days' });
    }
  });
export type EntitlementOverrideInput = z.infer<typeof entitlementOverrideSchema>;

export interface EntitlementOverrideItem {
  id: string;
  kind: 'limit' | 'feature' | 'trial';
  key: string;
  value: number | null;
  expiresAt: string | null;
  reason: string;
  grantedBy: { id: string; fullName: string } | null;
  createdAt: string;
  active: boolean;
}

/** Usage thresholds that trigger a warning to tenant admins. */
export const USAGE_WARNING_THRESHOLDS = [80, 100] as const;

// -----------------------------------------------------------------------------
// Public catalogue (pricing page, signup, billing settings)
// -----------------------------------------------------------------------------

export type PublicPlanPrice = Omit<PlanPrice, 'stripePriceId' | 'razorpayPlanId'>;

export interface PublicPlan {
  code: string;
  name: string;
  description: string | null;
  sortOrder: number;
  version: number;
  trialDays: number;
  prices: PublicPlanPrice[];
  limits: PlanLimits;
  features: PlanFeatures;
  auditRetentionDays: number;
}

export interface PublicAddOn {
  code: string;
  name: string;
  limitKey: LimitKey;
  quantity: number;
  term: 'month' | 'recurring';
  prices: { currency: BillingCurrency; amountMinor: number }[];
}

export interface PlanCatalogResponse {
  plans: PublicPlan[];
  addOns: PublicAddOn[];
  /** Annual billing discount, as a fraction (≈ 0.17). */
  annualDiscount: number;
}

export const planCatalogQuerySchema = z.object({
  currency: billingCurrencySchema.optional(),
});
export type PlanCatalogQuery = z.infer<typeof planCatalogQuerySchema>;

export const tenantIdParamSchema = z.object({ tenantId: z.string().trim().min(1).max(64) });
export const overrideIdParamSchema = z.object({
  tenantId: z.string().trim().min(1).max(64),
  overrideId: z.string().trim().min(1).max(64),
});

export interface UsageHistoryPoint {
  period: string;
  quantity: number;
}

export interface UsageHistoryResponse {
  key: LimitKey;
  points: UsageHistoryPoint[];
}

export const usageHistoryQuerySchema = z.object({
  key: z.enum(LIMIT_KEYS),
  months: z.coerce.number().int().min(1).max(24).default(6),
});
export type UsageHistoryQuery = z.infer<typeof usageHistoryQuerySchema>;
