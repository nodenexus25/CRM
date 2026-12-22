import type { BillingCurrency, BillingIntervalKey, PaymentProviderId } from '@talentflow/types';

/**
 * The seam between TalentFlow and a payment provider (Phase 5 / Module 2).
 *
 * Every implementation uses the provider's hosted pages only: we create a
 * checkout session, subscription link or portal session and redirect the
 * browser there. No card number, CVV or UPI PIN ever reaches our servers
 * (PCI DSS SAQ-A). Implementations call the providers' REST APIs with `fetch`
 * (no SDKs), so the same code runs in the API and the worker.
 */

export interface ProviderPrice {
  /** Stripe price id or Razorpay plan id for this plan/currency/interval. */
  providerPriceId: string | null;
  currency: BillingCurrency;
  interval: BillingIntervalKey;
  baseMinor: number;
  seatMinor: number;
  includedSeats: number;
}

export interface CheckoutInput {
  tenantId: string;
  tenantName: string;
  customerId: string | null;
  email: string;
  planCode: string;
  planName: string;
  price: ProviderPrice;
  seats: number;
  /** Provider-side coupon / offer id, when the coupon maps to one. */
  providerCouponId: string | null;
  /** Our coupon code, echoed back in the event metadata so the redemption is recorded. */
  couponCode: string | null;
  /** Discount the fake provider applies itself (real providers apply their own coupon). */
  discountMinor?: number;
  successUrl: string;
  cancelUrl: string;
}

export interface ProviderSubscription {
  subscriptionId: string;
  customerId: string | null;
  status: 'trialing' | 'active' | 'past_due' | 'unpaid' | 'paused' | 'canceled' | 'incomplete';
  providerPriceId: string | null;
  seats: number;
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
}

export interface ChangeInput {
  subscriptionId: string;
  price: ProviderPrice;
  seats: number;
  /** `now` prorates immediately (upgrade); `period_end` schedules (downgrade). */
  when: 'now' | 'period_end';
}

/** What the rest of billing understands, whatever the provider said. */
export type NormalizedEventKind =
  | 'checkout_completed'
  | 'subscription_activated'
  | 'subscription_updated'
  | 'payment_succeeded'
  | 'payment_failed'
  | 'subscription_canceled'
  /** A one-time add-on purchase was paid. */
  | 'addon_paid'
  | 'ignored';

export interface NormalizedEvent {
  provider: PaymentProviderId;
  eventId: string;
  type: string;
  kind: NormalizedEventKind;
  occurredAt: Date;
  /** Our tenant id, from the metadata/notes we attached when creating the session. */
  tenantId: string | null;
  subscriptionId: string | null;
  customerId: string | null;
  /** Present on payment events. */
  payment?: {
    paymentId: string;
    invoiceId: string | null;
    amountMinor: number;
    currency: string;
    periodStart: Date | null;
    periodEnd: Date | null;
  };
  /** Present when the event carries the subscription's new state. */
  subscription?: Partial<ProviderSubscription>;
  /** Plan code / interval / seats / coupon / add-on we attached, when present. */
  meta?: { planCode?: string; interval?: BillingIntervalKey; seats?: number; coupon?: string; addOnId?: string };
}

export interface OneTimeChargeInput {
  tenantId: string;
  customerId: string | null;
  email: string;
  description: string;
  amountMinor: number;
  currency: BillingCurrency;
  /** Our `TenantAddOn` id, echoed back on the paid event. */
  addOnId: string;
  successUrl: string;
  cancelUrl: string;
}

export class WebhookSignatureError extends Error {
  constructor(message = 'Webhook signature verification failed') {
    super(message);
    this.name = 'WebhookSignatureError';
  }
}

export interface PaymentProvider {
  readonly id: PaymentProviderId;
  /**
   * `provider`: cancel-at-period-end is set on the provider and can be undone.
   * `deferred`: the provider cannot undo a scheduled cancellation (Razorpay),
   * so we keep the flag ourselves and cancel on the provider in the last day
   * of the period (`BillingLifecycleService`).
   */
  readonly cancelMode: 'provider' | 'deferred';
  isEnabled(): boolean;
  /** Can it charge in this currency? */
  supports(currency: BillingCurrency): boolean;
  ensureCustomer(input: { tenantId: string; name: string; email: string; existingId: string | null }): Promise<string | null>;
  createCheckout(input: CheckoutInput): Promise<{ url: string; sessionId: string }>;
  changeSubscription(input: ChangeInput): Promise<ProviderSubscription | null>;
  cancel(subscriptionId: string): Promise<ProviderSubscription | null>;
  reactivate(subscriptionId: string): Promise<ProviderSubscription | null>;
  /** Hosted page for a one-time payment (add-on packs). */
  chargeOneTime(input: OneTimeChargeInput): Promise<{ url: string; sessionId: string }>;
  /** Hosted page to update the payment method; `null` when the provider has none. */
  portalUrl(customerId: string, returnUrl: string): Promise<string | null>;
  /** Throws `WebhookSignatureError`; never trusts an unverified body. */
  verifyWebhook(rawBody: Buffer, headers: Record<string, string | string[] | undefined>): unknown;
  normalize(event: unknown): NormalizedEvent;
  fetchSubscription(subscriptionId: string): Promise<ProviderSubscription | null>;
}

/** Strips card, bank and personal fields before a payload is stored for replay. */
export function sanitizePayload(value: unknown, depth = 0): unknown {
  if (depth > 8) return '[truncated]';
  if (Array.isArray(value)) return value.slice(0, 50).map((entry) => sanitizePayload(entry, depth + 1));
  if (!value || typeof value !== 'object') return value;
  const SENSITIVE = /^(card|bank_account|vpa|upi|email|contact|phone|name|address|billing_details|customer_details|shipping|ip|fingerprint|last4|exp_month|exp_year|account_number|ifsc)$/i;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    out[key] = SENSITIVE.test(key) ? '[redacted]' : sanitizePayload(entry, depth + 1);
  }
  return out;
}
