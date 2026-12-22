import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { BillingCurrency, BillingIntervalKey } from '@talentflow/types';

import type { AppConfig } from '@/config/configuration';
import { RedisService } from '@/infra/redis/redis.service';
import { priceForSeats } from '@/modules/entitlements/plan-catalog';

import { fromUnix, header, hmacSha256Hex, providerRequest, safeEqualHex } from './http';
import {
  WebhookSignatureError,
  type ChangeInput,
  type CheckoutInput,
  type NormalizedEvent,
  type OneTimeChargeInput,
  type PaymentProvider,
  type ProviderPrice,
  type ProviderSubscription,
} from './payment-provider';

interface RazorpaySubscription {
  id: string;
  plan_id: string;
  customer_id?: string | null;
  status: string;
  quantity?: number;
  current_start?: number | null;
  current_end?: number | null;
  short_url?: string;
  notes?: Record<string, string> | [];
}

interface RazorpayPayment {
  id: string;
  amount: number;
  currency: string;
  invoice_id?: string | null;
  notes?: Record<string, string> | [];
}

interface RazorpayEvent {
  entity: 'event';
  event: string;
  created_at: number;
  payload: {
    subscription?: { entity: RazorpaySubscription };
    payment?: { entity: RazorpayPayment };
    payment_link?: { entity: { id: string; amount: number; currency: string; notes?: Record<string, string> | [] } };
  };
  /** Set by us from the `X-Razorpay-Event-Id` header (the body has no id). */
  __eventId?: string;
}

const STATUS: Record<string, ProviderSubscription['status']> = {
  created: 'incomplete',
  authenticated: 'incomplete',
  active: 'active',
  pending: 'past_due',
  halted: 'unpaid',
  paused: 'paused',
  cancelled: 'canceled',
  completed: 'canceled',
  expired: 'canceled',
};

/** Billing cycles a subscription runs for before Razorpay asks the customer again. */
const TOTAL_COUNT: Record<BillingIntervalKey, number> = { month: 120, year: 10 };

const notesOf = (notes: Record<string, string> | [] | undefined): Record<string, string> =>
  notes && !Array.isArray(notes) ? notes : {};

/**
 * Razorpay (INR: cards, UPI AutoPay, netbanking e-mandates) via Subscriptions
 * and Payment Links. The customer pays on Razorpay's hosted page
 * (`short_url`); we never see payment details.
 *
 * Plans: Razorpay charges `plan amount × quantity`, which cannot express a
 * base price with included seats. So each (price point, seat count) maps to
 * one Razorpay plan: the catalogue's `razorpayPlanId` when the seat count is
 * the included one, otherwise a plan created on demand and remembered in
 * Redis by its amount.
 *
 * Proration: Razorpay applies `schedule_change_at=now` immediately and bills
 * the new amount from the next cycle; it does not charge the difference for
 * the rest of the current one. Upgrades therefore take effect at once and are
 * charged from the next renewal (docs/PHASE-5-PLAN.md §3.3).
 *
 * Cancellation is `deferred` (see `PaymentProvider.cancelMode`).
 */
@Injectable()
export class RazorpayProvider implements PaymentProvider {
  readonly id = 'razorpay' as const;
  readonly cancelMode = 'deferred' as const;
  private readonly config: AppConfig['billing']['razorpay'];

  constructor(
    config: ConfigService<AppConfig, true>,
    private readonly redis: RedisService,
  ) {
    this.config = config.get('billing', { infer: true }).razorpay;
  }

  isEnabled(): boolean {
    return this.config.enabled && Boolean(this.config.keyId && this.config.keySecret);
  }

  supports(currency: BillingCurrency): boolean {
    return currency === 'INR';
  }

  private call<T>(method: 'GET' | 'POST' | 'PATCH', path: string, body?: Record<string, unknown>) {
    const credentials = Buffer.from(`${this.config.keyId}:${this.config.keySecret}`).toString('base64');
    return providerRequest<T>({
      provider: 'razorpay',
      method,
      url: `${this.config.apiBase}${path}`,
      headers: { authorization: `Basic ${credentials}`, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  async ensureCustomer(input: { tenantId: string; name: string; email: string; existingId: string | null }): Promise<string> {
    if (input.existingId) return input.existingId;
    // `fail_existing: 0` returns the existing customer for the same email instead of failing.
    const customer = await this.call<{ id: string }>('POST', '/v1/customers', {
      name: input.name.slice(0, 50),
      email: input.email,
      fail_existing: '0',
      notes: { tenantId: input.tenantId },
    });
    return customer.id;
  }

  /** The Razorpay plan that bills this price point for this many seats. */
  async planFor(price: ProviderPrice, seats: number, planName: string): Promise<string> {
    if (price.providerPriceId && seats <= price.includedSeats) return price.providerPriceId;
    const amount = priceForSeats(price, seats);
    const cacheKey = `rzp:plan:${price.currency}:${price.interval}:${amount}`;
    try {
      const cached = await this.redis.client.get(cacheKey);
      if (cached) return cached;
    } catch {
      // fall through and create one
    }
    const plan = await this.call<{ id: string }>('POST', '/v1/plans', {
      period: price.interval === 'month' ? 'monthly' : 'yearly',
      interval: 1,
      item: { name: `TalentFlow ${planName} (${seats} seats)`, amount, currency: price.currency },
      notes: { seats: String(seats) },
    });
    try {
      await this.redis.client.set(cacheKey, plan.id);
    } catch {
      // a duplicate plan next time is harmless
    }
    return plan.id;
  }

  async createCheckout(input: CheckoutInput): Promise<{ url: string; sessionId: string }> {
    const planId = await this.planFor(input.price, input.seats, input.planName);
    const subscription = await this.call<RazorpaySubscription>('POST', '/v1/subscriptions', {
      plan_id: planId,
      total_count: TOTAL_COUNT[input.price.interval],
      quantity: 1,
      customer_notify: 1,
      customer_id: input.customerId ?? undefined,
      offer_id: input.providerCouponId ?? undefined,
      notes: {
        tenantId: input.tenantId,
        planCode: input.planCode,
        interval: input.price.interval,
        seats: String(input.seats),
        ...(input.couponCode ? { coupon: input.couponCode } : {}),
      },
    });
    if (!subscription.short_url) throw new Error('Razorpay did not return a checkout link');
    return { url: subscription.short_url, sessionId: subscription.id };
  }

  async changeSubscription(input: ChangeInput & { planName?: string }): Promise<ProviderSubscription> {
    const planId = await this.planFor(input.price, input.seats, input.planName ?? 'plan');
    const updated = await this.call<RazorpaySubscription>('PATCH', `/v1/subscriptions/${input.subscriptionId}`, {
      plan_id: planId,
      quantity: 1,
      schedule_change_at: input.when === 'now' ? 'now' : 'cycle_end',
      customer_notify: 1,
    });
    return this.toSubscription(updated, input.seats);
  }

  async cancel(subscriptionId: string): Promise<ProviderSubscription> {
    return this.toSubscription(
      await this.call<RazorpaySubscription>('POST', `/v1/subscriptions/${subscriptionId}/cancel`, { cancel_at_cycle_end: 1 }),
    );
  }

  /** Nothing to undo on Razorpay: a deferred cancellation was never sent. */
  async reactivate(subscriptionId: string): Promise<ProviderSubscription | null> {
    return this.fetchSubscription(subscriptionId);
  }

  async chargeOneTime(input: OneTimeChargeInput): Promise<{ url: string; sessionId: string }> {
    const link = await this.call<{ id: string; short_url: string }>('POST', '/v1/payment_links', {
      amount: input.amountMinor,
      currency: input.currency,
      description: input.description.slice(0, 2048),
      reference_id: input.addOnId,
      customer: { email: input.email },
      notify: { email: true },
      callback_url: input.successUrl,
      callback_method: 'get',
      notes: { tenantId: input.tenantId, addOnId: input.addOnId },
    });
    return { url: link.short_url, sessionId: link.id };
  }

  /** Razorpay has no hosted billing portal; the Billing page is ours. */
  async portalUrl(): Promise<null> {
    return null;
  }

  /** `X-Razorpay-Signature`: hex HMAC-SHA256 of the raw body with the webhook secret. */
  verifyWebhook(rawBody: Buffer, headers: Record<string, string | string[] | undefined>): RazorpayEvent {
    const signature = header(headers, 'x-razorpay-signature');
    if (!signature || !this.config.webhookSecret) throw new WebhookSignatureError('Missing Razorpay signature');
    const secrets = this.config.webhookSecret.split(',').map((secret) => secret.trim()).filter(Boolean);
    if (!secrets.some((secret) => safeEqualHex(signature, hmacSha256Hex(secret, rawBody)))) {
      throw new WebhookSignatureError();
    }
    const event = JSON.parse(rawBody.toString('utf8')) as RazorpayEvent;
    // Razorpay's event id travels in a header; fall back to a content hash so dedupe still works.
    event.__eventId = header(headers, 'x-razorpay-event-id') ?? `rzp_${hmacSha256Hex('event-id', rawBody).slice(0, 32)}`;
    return event;
  }

  normalize(raw: unknown): NormalizedEvent {
    const event = raw as RazorpayEvent;
    const subscription = event.payload.subscription?.entity;
    const payment = event.payload.payment?.entity;
    const notes = { ...notesOf(payment?.notes), ...notesOf(subscription?.notes) };
    const base: NormalizedEvent = {
      provider: 'razorpay',
      eventId: event.__eventId ?? `${event.event}:${event.created_at}`,
      type: event.event,
      kind: 'ignored',
      occurredAt: new Date(event.created_at * 1000),
      tenantId: notes.tenantId ?? null,
      subscriptionId: subscription?.id ?? null,
      customerId: subscription?.customer_id ?? null,
      subscription: subscription ? this.toSubscription(subscription) : undefined,
      meta: {
        planCode: notes.planCode,
        interval: notes.interval as BillingIntervalKey | undefined,
        seats: notes.seats ? Number(notes.seats) : undefined,
        coupon: notes.coupon,
      },
    };
    const paymentInfo = payment
      ? {
          paymentId: payment.id,
          invoiceId: payment.invoice_id ?? null,
          amountMinor: payment.amount,
          currency: payment.currency.toUpperCase(),
          periodStart: fromUnix(subscription?.current_start ?? undefined),
          periodEnd: fromUnix(subscription?.current_end ?? undefined),
        }
      : undefined;

    switch (event.event) {
      case 'subscription.authenticated':
        return { ...base, kind: 'checkout_completed' };
      case 'subscription.activated':
      case 'subscription.updated':
      case 'subscription.resumed':
      case 'subscription.paused':
        return { ...base, kind: event.event === 'subscription.activated' ? 'subscription_activated' : 'subscription_updated' };
      case 'subscription.charged':
        return { ...base, kind: 'payment_succeeded', payment: paymentInfo };
      case 'subscription.pending':
      case 'subscription.halted':
        return { ...base, kind: 'payment_failed', payment: paymentInfo };
      case 'subscription.cancelled':
      case 'subscription.completed':
        return { ...base, kind: 'subscription_canceled' };
      case 'payment_link.paid': {
        const link = event.payload.payment_link?.entity;
        const linkNotes = notesOf(link?.notes);
        return {
          ...base,
          kind: linkNotes.addOnId ? 'addon_paid' : 'ignored',
          tenantId: linkNotes.tenantId ?? base.tenantId,
          payment: payment
            ? { paymentId: payment.id, invoiceId: null, amountMinor: payment.amount, currency: payment.currency.toUpperCase(), periodStart: null, periodEnd: null }
            : undefined,
          meta: { addOnId: linkNotes.addOnId },
        };
      }
      default:
        return base;
    }
  }

  async fetchSubscription(subscriptionId: string): Promise<ProviderSubscription> {
    return this.toSubscription(await this.call<RazorpaySubscription>('GET', `/v1/subscriptions/${subscriptionId}`));
  }

  private toSubscription(subscription: RazorpaySubscription, seats?: number): ProviderSubscription {
    const notes = notesOf(subscription.notes);
    const noted = Number(notes.seats);
    return {
      subscriptionId: subscription.id,
      customerId: subscription.customer_id ?? null,
      status: STATUS[subscription.status] ?? 'incomplete',
      providerPriceId: subscription.plan_id,
      seats: seats ?? (Number.isFinite(noted) && noted > 0 ? noted : 1),
      currentPeriodStart: fromUnix(subscription.current_start ?? undefined),
      currentPeriodEnd: fromUnix(subscription.current_end ?? undefined),
      cancelAtPeriodEnd: false,
    };
  }
}
