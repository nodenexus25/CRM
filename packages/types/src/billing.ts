import { z } from 'zod';

import { billingCurrencySchema, planIntervalSchema, type BillingCurrency, type BillingIntervalKey } from './entitlements';

/**
 * Billing (Phase 5, Module 2): checkout, plan changes, cancellation, invoices.
 *
 * TalentFlow never sees card data. Payment happens on the provider's hosted
 * pages (Razorpay Checkout / Subscriptions, Stripe Checkout / Billing Portal);
 * the API only stores ids, amounts and states (PCI DSS SAQ-A).
 */

export const PAYMENT_PROVIDER_IDS = ['razorpay', 'stripe', 'fake'] as const;
export type PaymentProviderId = (typeof PAYMENT_PROVIDER_IDS)[number];

/** India GST state codes (first two digits of a GSTIN). */
export const GST_STATE_CODES: Record<string, string> = {
  '01': 'Jammu and Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand',
  '06': 'Haryana', '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh', '10': 'Bihar', '11': 'Sikkim',
  '12': 'Arunachal Pradesh', '13': 'Nagaland', '14': 'Manipur', '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya',
  '18': 'Assam', '19': 'West Bengal', '20': 'Jharkhand', '21': 'Odisha', '22': 'Chhattisgarh', '23': 'Madhya Pradesh',
  '24': 'Gujarat', '26': 'Dadra and Nagar Haveli and Daman and Diu', '27': 'Maharashtra', '29': 'Karnataka', '30': 'Goa',
  '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu', '34': 'Puducherry', '35': 'Andaman and Nicobar Islands',
  '36': 'Telangana', '37': 'Andhra Pradesh', '38': 'Ladakh', '97': 'Other Territory',
};

/** 15-character GSTIN: 2-digit state, 10-character PAN, entity, 'Z', checksum. */
export const GSTIN_PATTERN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

export const billingDetailsSchema = z
  .object({
    legalName: z.string().trim().min(2).max(160),
    email: z.string().trim().email().max(200),
    addressLine1: z.string().trim().max(200).nullish(),
    addressLine2: z.string().trim().max(200).nullish(),
    city: z.string().trim().max(100).nullish(),
    stateCode: z.string().trim().regex(/^\d{2}$/, 'Pick a state').nullish(),
    postalCode: z.string().trim().max(20).nullish(),
    country: z.string().trim().length(2).transform((value) => value.toUpperCase()),
    gstin: z
      .string()
      .trim()
      .transform((value) => value.toUpperCase())
      .refine((value) => value === '' || GSTIN_PATTERN.test(value), 'Enter a valid 15-character GSTIN')
      .nullish(),
  })
  .superRefine((value, context) => {
    if (value.country === 'IN' && !value.stateCode) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['stateCode'], message: 'Indian invoices need the state (place of supply)' });
    }
    if (value.gstin && value.stateCode && value.gstin.slice(0, 2) !== value.stateCode) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['gstin'], message: 'The GSTIN belongs to a different state' });
    }
  });
export type BillingDetailsInput = z.infer<typeof billingDetailsSchema>;

export interface BillingDetailsView {
  legalName: string;
  email: string;
  addressLine1: string | null;
  addressLine2: string | null;
  city: string | null;
  state: string | null;
  stateCode: string | null;
  postalCode: string | null;
  country: string;
  gstin: string | null;
}

export const checkoutSchema = z.object({
  planCode: z.enum(['STARTER', 'GROWTH', 'PRO']),
  interval: planIntervalSchema,
  seats: z.number().int().min(1).max(1000),
  currency: billingCurrencySchema.optional(),
  coupon: z.string().trim().max(40).optional(),
});
export type CheckoutRequest = z.infer<typeof checkoutSchema>;

export interface CheckoutResponse {
  provider: PaymentProviderId;
  /** The provider's hosted page; the browser is redirected there. */
  url: string;
  sessionId: string;
}

export const planChangeSchema = z.object({
  planCode: z.enum(['STARTER', 'GROWTH', 'PRO']).optional(),
  interval: planIntervalSchema.optional(),
  seats: z.number().int().min(1).max(1000).optional(),
});
export type PlanChangeRequest = z.infer<typeof planChangeSchema>;

export interface OverLimitItem {
  key: string;
  label: string;
  usage: number;
  newLimit: number;
}

export interface PlanChangePreview {
  kind: 'upgrade' | 'downgrade' | 'no_change';
  /** Upgrades apply now (prorated); downgrades at the end of the period. */
  effectiveAt: string;
  currency: BillingCurrency;
  currentAmountMinor: number;
  newAmountMinor: number;
  /** Estimated prorated charge today for an upgrade (the provider computes the exact figure). */
  dueNowMinor: number;
  /** A downgrade is refused while any of these exceed the new plan's limits. */
  overLimits: OverLimitItem[];
}

export const CANCELLATION_REASONS = [
  'too_expensive',
  'missing_features',
  'switched_tool',
  'not_hiring',
  'too_complex',
  'temporary',
  'other',
] as const;
export type CancellationReason = (typeof CANCELLATION_REASONS)[number];

export const CANCELLATION_REASON_LABELS: Record<CancellationReason, string> = {
  too_expensive: 'Too expensive',
  missing_features: 'Missing features we need',
  switched_tool: 'Switched to another tool',
  not_hiring: 'Not hiring right now',
  too_complex: 'Too hard to use',
  temporary: 'Only needed it for a while',
  other: 'Something else',
};

export const cancelSchema = z.object({
  reason: z.enum(CANCELLATION_REASONS),
  comment: z.string().trim().max(2000).optional(),
});
export type CancelRequest = z.infer<typeof cancelSchema>;

export const couponCheckSchema = z.object({
  code: z.string().trim().min(1).max(40),
  planCode: z.enum(['STARTER', 'GROWTH', 'PRO']),
});

export interface CouponView {
  code: string;
  description: string | null;
  percentOff: number | null;
  amountOffMinor: number | null;
  currency: string | null;
  duration: 'once' | 'repeating' | 'forever';
  durationMonths: number | null;
}

export interface InvoiceItem {
  id: string;
  number: string;
  status: string;
  currency: string;
  subtotalMinor: number;
  taxMinor: number;
  totalMinor: number;
  taxType: 'CGST_SGST' | 'IGST' | 'EXPORT_LUT' | 'NONE';
  issuedAt: string;
  paidAt: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  hasPdf: boolean;
}

export interface BillingSummary {
  provider: PaymentProviderId | 'manual' | null;
  status: string | null;
  planCode: string | null;
  planName: string | null;
  interval: BillingIntervalKey | null;
  currency: BillingCurrency;
  seats: number;
  amountMinor: number | null;
  trialEndsAt: string | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  pastDueSince: string | null;
  pending: { planCode: string | null; seats: number | null; interval: BillingIntervalKey | null; at: string | null } | null;
  coupon: string | null;
  details: BillingDetailsView | null;
  /** Providers enabled for this workspace's currency, in preference order. */
  providers: PaymentProviderId[];
  /** Whether the provider offers a hosted page to update the payment method. */
  hasPortal: boolean;
  /** Add-on packs bought (active and pending). */
  addOns: AddOnItem[];
}

export interface WebhookEventItem {
  id: string;
  provider: string;
  eventId: string;
  type: string;
  status: string;
  attempts: number;
  error: string | null;
  tenantId: string | null;
  occurredAt: string;
  receivedAt: string;
  processedAt: string | null;
}

export const webhookEventQuerySchema = z.object({
  status: z.enum(['received', 'processed', 'ignored', 'failed']).optional(),
  provider: z.enum(PAYMENT_PROVIDER_IDS).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
export type WebhookEventQuery = z.infer<typeof webhookEventQuerySchema>;

export const fakeCheckoutCompleteSchema = z.object({
  outcome: z.enum(['success', 'failure']).default('success'),
});
export type FakeCheckoutCompleteRequest = z.infer<typeof fakeCheckoutCompleteSchema>;

export const addOnPurchaseSchema = z.object({
  packCode: z.string().trim().min(1).max(40),
  /** Number of packs. */
  quantity: z.number().int().min(1).max(20).default(1),
});
export type AddOnPurchaseRequest = z.infer<typeof addOnPurchaseSchema>;

export interface AddOnItem {
  id: string;
  packCode: string;
  name: string;
  limitKey: string;
  quantity: number;
  status: 'pending' | 'active' | 'cancelled' | 'expired';
  startsAt: string;
  endsAt: string | null;
}

export interface FakeCheckoutSession {
  sessionId: string;
  kind: 'subscription' | 'addon';
  amountMinor: number;
  currency: BillingCurrency;
  planCode: string | null;
  interval: BillingIntervalKey | null;
  seats: number | null;
}

export interface FakeCheckoutResult {
  redirectUrl: string;
}

export interface BillingDriftItem {
  id: string;
  tenantId: string;
  subscriptionId: string;
  field: string;
  ours: string | null;
  theirs: string | null;
  fixed: boolean;
  detectedAt: string;
  resolvedAt: string | null;
}

export const fakeCheckoutParamSchema = z.object({ sessionId: z.string().trim().min(1).max(120) });
export const invoiceIdParamSchema = z.object({ id: z.string().trim().min(1).max(64) });
export const webhookProviderParamSchema = z.object({ provider: z.string().trim().min(1).max(20) });
export const webhookEventIdParamSchema = z.object({ id: z.string().trim().min(1).max(64) });
