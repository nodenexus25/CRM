import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { BillingCurrency, BillingIntervalKey } from '@talentflow/types';

import type { AppConfig } from '@/config/configuration';

import { priceForSeats } from '@/modules/entitlements/plan-catalog';

import { formEncode, fromUnix, header, hmacSha256Hex, providerRequest, safeEqualHex } from './http';
import {
  WebhookSignatureError,
  type ChangeInput,
  type CheckoutInput,
  type NormalizedEvent,
  type OneTimeChargeInput,
  type PaymentProvider,
  type ProviderSubscription,
} from './payment-provider';

/** Stripe rejects signatures older than this (replay protection). */
const SIGNATURE_TOLERANCE_SECONDS = 300;

interface StripeSubscription {
  id: string;
  customer: string;
  status: string;
  cancel_at_period_end: boolean;
  current_period_start?: number;
  current_period_end?: number;
  metadata?: Record<string, string>;
  items: {
    data: {
      id: string;
      quantity?: number;
      current_period_start?: number;
      current_period_end?: number;
      price: { id: string; product: string; unit_amount?: number | null };
    }[];
  };
}

interface StripeEvent {
  id: string;
  type: string;
  created: number;
  data: { object: Record<string, unknown> };
}

const STATUS: Record<string, ProviderSubscription['status']> = {
  trialing: 'trialing',
  active: 'active',
  past_due: 'past_due',
  unpaid: 'unpaid',
  paused: 'paused',
  canceled: 'canceled',
  incomplete: 'incomplete',
  incomplete_expired: 'canceled',
};

/**
 * Stripe (USD, international cards) via Checkout, Billing and the Customer
 * Portal. Prices: the catalogue's `stripePriceId` when set (create them as
 * graduated tiers: the first `includedSeats` units flat at the base price,
 * then the seat price per unit). Otherwise an inline `price_data` priced at
 * base + extra seats, quantity 1.
 */
@Injectable()
export class StripeProvider implements PaymentProvider {
  readonly id = 'stripe' as const;
  readonly cancelMode = 'provider' as const;
  private readonly config: AppConfig['billing']['stripe'];

  constructor(config: ConfigService<AppConfig, true>) {
    this.config = config.get('billing', { infer: true }).stripe;
  }

  isEnabled(): boolean {
    return this.config.enabled && Boolean(this.config.secretKey);
  }

  supports(currency: BillingCurrency): boolean {
    return currency === 'USD' || currency === 'INR';
  }

  private call<T>(method: 'GET' | 'POST' | 'DELETE', path: string, body?: Record<string, unknown>, idempotencyKey?: string) {
    return providerRequest<T>({
      provider: 'stripe',
      method,
      url: `${this.config.apiBase}${path}`,
      headers: {
        authorization: `Bearer ${this.config.secretKey}`,
        'content-type': 'application/x-www-form-urlencoded',
        'stripe-version': '2024-06-20',
      },
      body: body ? formEncode(body) : undefined,
      idempotencyKey,
    });
  }

  async ensureCustomer(input: { tenantId: string; name: string; email: string; existingId: string | null }): Promise<string> {
    if (input.existingId) return input.existingId;
    const customer = await this.call<{ id: string }>(
      'POST',
      '/v1/customers',
      { name: input.name, email: input.email, metadata: { tenantId: input.tenantId } },
      `customer:${input.tenantId}`,
    );
    return customer.id;
  }

  private lineItem(input: { planName: string; price: CheckoutInput['price']; seats: number }) {
    if (input.price.providerPriceId) return { price: input.price.providerPriceId, quantity: input.seats };
    return {
      quantity: 1,
      price_data: {
        currency: input.price.currency.toLowerCase(),
        unit_amount: priceForSeats(input.price, input.seats),
        recurring: { interval: input.price.interval },
        product_data: { name: `TalentFlow ${input.planName} (${input.seats} seats)` },
      },
    };
  }

  async createCheckout(input: CheckoutInput): Promise<{ url: string; sessionId: string }> {
    const metadata: Record<string, string> = {
      tenantId: input.tenantId,
      planCode: input.planCode,
      interval: input.price.interval,
      seats: String(input.seats),
    };
    if (input.couponCode) metadata.coupon = input.couponCode;
    const session = await this.call<{ id: string; url: string }>('POST', '/v1/checkout/sessions', {
      mode: 'subscription',
      customer: input.customerId ?? undefined,
      customer_email: input.customerId ? undefined : input.email,
      client_reference_id: input.tenantId,
      success_url: input.successUrl,
      cancel_url: input.cancelUrl,
      line_items: [this.lineItem(input)],
      discounts: input.providerCouponId ? [{ coupon: input.providerCouponId }] : undefined,
      allow_promotion_codes: input.providerCouponId ? undefined : 'false',
      metadata,
      subscription_data: { metadata },
    });
    return { url: session.url, sessionId: session.id };
  }

  async changeSubscription(input: ChangeInput): Promise<ProviderSubscription> {
    const current = await this.call<StripeSubscription>('GET', `/v1/subscriptions/${input.subscriptionId}`);
    const item = current.items.data[0];
    if (!item) throw new Error(`Stripe subscription ${input.subscriptionId} has no items`);
    const next = input.price.providerPriceId
      ? { id: item.id, price: input.price.providerPriceId, quantity: input.seats }
      : {
          id: item.id,
          quantity: 1,
          price_data: {
            currency: input.price.currency.toLowerCase(),
            product: item.price.product,
            unit_amount: priceForSeats(input.price, input.seats),
            recurring: { interval: input.price.interval },
          },
        };
    const updated = await this.call<StripeSubscription>('POST', `/v1/subscriptions/${input.subscriptionId}`, {
      items: [next],
      proration_behavior: input.when === 'now' ? 'create_prorations' : 'none',
      metadata: { seats: String(input.seats), interval: input.price.interval },
    });
    return this.toSubscription(updated);
  }

  async cancel(subscriptionId: string): Promise<ProviderSubscription> {
    return this.toSubscription(
      await this.call<StripeSubscription>('POST', `/v1/subscriptions/${subscriptionId}`, { cancel_at_period_end: 'true' }),
    );
  }

  async reactivate(subscriptionId: string): Promise<ProviderSubscription> {
    return this.toSubscription(
      await this.call<StripeSubscription>('POST', `/v1/subscriptions/${subscriptionId}`, { cancel_at_period_end: 'false' }),
    );
  }

  async chargeOneTime(input: OneTimeChargeInput): Promise<{ url: string; sessionId: string }> {
    const metadata = { tenantId: input.tenantId, addOnId: input.addOnId };
    const session = await this.call<{ id: string; url: string }>(
      'POST',
      '/v1/checkout/sessions',
      {
        mode: 'payment',
        customer: input.customerId ?? undefined,
        customer_email: input.customerId ? undefined : input.email,
        client_reference_id: input.tenantId,
        success_url: input.successUrl,
        cancel_url: input.cancelUrl,
        line_items: [
          {
            quantity: 1,
            price_data: {
              currency: input.currency.toLowerCase(),
              unit_amount: input.amountMinor,
              product_data: { name: input.description },
            },
          },
        ],
        metadata,
        payment_intent_data: { metadata },
      },
      `addon:${input.addOnId}`,
    );
    return { url: session.url, sessionId: session.id };
  }

  async portalUrl(customerId: string, returnUrl: string): Promise<string> {
    const session = await this.call<{ url: string }>('POST', '/v1/billing_portal/sessions', { customer: customerId, return_url: returnUrl });
    return session.url;
  }

  /** `Stripe-Signature: t=…,v1=…`: HMAC-SHA256 over `${t}.${rawBody}` with the endpoint secret. */
  verifyWebhook(rawBody: Buffer, headers: Record<string, string | string[] | undefined>, now = Date.now()): StripeEvent {
    const signature = header(headers, 'stripe-signature');
    if (!signature || !this.config.webhookSecret) throw new WebhookSignatureError('Missing Stripe signature');
    const parts = signature.split(',').map((part) => part.split('=') as [string, string]);
    const timestamp = Number(parts.find(([key]) => key === 't')?.[1]);
    const candidates = parts.filter(([key]) => key === 'v1').map(([, value]) => value);
    if (!Number.isFinite(timestamp) || candidates.length === 0) throw new WebhookSignatureError('Malformed Stripe signature');
    if (Math.abs(now / 1000 - timestamp) > SIGNATURE_TOLERANCE_SECONDS) throw new WebhookSignatureError('Stripe signature too old');
    // A comma-separated list lets an old and a new endpoint secret overlap during rotation.
    const secrets = this.config.webhookSecret.split(',').map((secret) => secret.trim()).filter(Boolean);
    const signed = `${timestamp}.${rawBody.toString('utf8')}`;
    const valid = secrets.some((secret) => {
      const expected = hmacSha256Hex(secret, signed);
      return candidates.some((candidate) => safeEqualHex(candidate, expected));
    });
    if (!valid) throw new WebhookSignatureError();
    return JSON.parse(rawBody.toString('utf8')) as StripeEvent;
  }

  normalize(raw: unknown): NormalizedEvent {
    const event = raw as StripeEvent;
    const object = event.data.object;
    const base: NormalizedEvent = {
      provider: 'stripe',
      eventId: event.id,
      type: event.type,
      kind: 'ignored',
      occurredAt: new Date(event.created * 1000),
      tenantId: null,
      subscriptionId: null,
      customerId: typeof object.customer === 'string' ? object.customer : null,
    };
    const metadata = (object.metadata ?? {}) as Record<string, string>;
    const meta = {
      planCode: metadata.planCode,
      interval: metadata.interval as BillingIntervalKey | undefined,
      seats: metadata.seats ? Number(metadata.seats) : undefined,
      coupon: metadata.coupon,
    };

    switch (event.type) {
      case 'checkout.session.completed':
        if (object.mode === 'payment') {
          return {
            ...base,
            kind: metadata.addOnId && object.payment_status === 'paid' ? 'addon_paid' : 'ignored',
            tenantId: (object.client_reference_id as string) ?? metadata.tenantId ?? null,
            payment: {
              paymentId: (object.payment_intent as string) ?? (object.id as string),
              invoiceId: null,
              amountMinor: Number(object.amount_total) || 0,
              currency: String(object.currency ?? 'usd').toUpperCase(),
              periodStart: null,
              periodEnd: null,
            },
            meta: { addOnId: metadata.addOnId },
          };
        }
        return {
          ...base,
          kind: 'checkout_completed',
          tenantId: (object.client_reference_id as string) ?? metadata.tenantId ?? null,
          subscriptionId: (object.subscription as string) ?? null,
          meta,
        };
      case 'customer.subscription.created':
      case 'customer.subscription.updated':
      case 'customer.subscription.deleted': {
        const subscription = this.toSubscription(object as unknown as StripeSubscription);
        return {
          ...base,
          kind: event.type === 'customer.subscription.deleted' ? 'subscription_canceled' : 'subscription_updated',
          tenantId: metadata.tenantId ?? null,
          subscriptionId: subscription.subscriptionId,
          subscription,
          meta,
        };
      }
      case 'invoice.paid':
      case 'invoice.payment_failed': {
        const lines = (object.lines as { data?: { period?: { start?: number; end?: number } }[] } | undefined)?.data ?? [];
        const period = lines[0]?.period;
        const subscriptionDetails = (object.subscription_details ?? {}) as { metadata?: Record<string, string> };
        return {
          ...base,
          kind: event.type === 'invoice.paid' ? 'payment_succeeded' : 'payment_failed',
          tenantId: subscriptionDetails.metadata?.tenantId ?? null,
          subscriptionId: (object.subscription as string) ?? null,
          payment: {
            paymentId: (object.payment_intent as string) ?? (object.id as string),
            invoiceId: object.id as string,
            amountMinor: Number(event.type === 'invoice.paid' ? object.amount_paid : object.amount_due) || 0,
            currency: String(object.currency ?? 'usd').toUpperCase(),
            periodStart: fromUnix(period?.start),
            periodEnd: fromUnix(period?.end),
          },
        };
      }
      default:
        return base;
    }
  }

  async fetchSubscription(subscriptionId: string): Promise<ProviderSubscription> {
    return this.toSubscription(await this.call<StripeSubscription>('GET', `/v1/subscriptions/${subscriptionId}`));
  }

  private toSubscription(subscription: StripeSubscription): ProviderSubscription {
    const item = subscription.items?.data?.[0];
    const metadataSeats = Number(subscription.metadata?.seats);
    return {
      subscriptionId: subscription.id,
      customerId: subscription.customer ?? null,
      status: STATUS[subscription.status] ?? 'incomplete',
      providerPriceId: item?.price?.id ?? null,
      // Inline prices carry quantity 1; the seat count travels in metadata.
      seats: Number.isFinite(metadataSeats) && metadataSeats > 0 ? metadataSeats : (item?.quantity ?? 1),
      // Newer API versions moved the period onto the item.
      currentPeriodStart: fromUnix(subscription.current_period_start ?? item?.current_period_start),
      currentPeriodEnd: fromUnix(subscription.current_period_end ?? item?.current_period_end),
      cancelAtPeriodEnd: Boolean(subscription.cancel_at_period_end),
    };
  }
}
