import { randomBytes } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { BillingCurrency, BillingIntervalKey } from '@talentflow/types';

import { NotFoundError } from '@/common/errors/domain-errors';
import type { AppConfig } from '@/config/configuration';
import { RedisService } from '@/infra/redis/redis.service';

import { header, hmacSha256Hex, safeEqualHex } from './http';
import {
  WebhookSignatureError,
  type ChangeInput,
  type CheckoutInput,
  type NormalizedEvent,
  type NormalizedEventKind,
  type OneTimeChargeInput,
  type PaymentProvider,
  type ProviderSubscription,
} from './payment-provider';

const SESSION_TTL_SECONDS = 86_400;
const DAY_MS = 86_400_000;

export const FAKE_SIGNATURE_HEADER = 'x-fake-signature';

/** A fake provider event, shaped loosely like Stripe's. */
export interface FakeEvent {
  id: string;
  type: 'checkout.completed' | 'subscription.updated' | 'subscription.canceled' | 'invoice.paid' | 'invoice.payment_failed' | 'addon.paid';
  /** Unix seconds. */
  created: number;
  data: {
    tenantId: string;
    subscriptionId?: string | null;
    customerId?: string | null;
    subscription?: {
      status: ProviderSubscription['status'];
      seats: number;
      currentPeriodStart: string | null;
      currentPeriodEnd: string | null;
      cancelAtPeriodEnd: boolean;
    };
    payment?: { paymentId: string; amountMinor: number; currency: BillingCurrency; periodStart: string | null; periodEnd: string | null };
    meta?: { planCode?: string; interval?: BillingIntervalKey; seats?: number; coupon?: string; addOnId?: string };
  };
}

interface FakeSession {
  kind: 'subscription' | 'addon';
  tenantId: string;
  customerId: string;
  amountMinor: number;
  currency: BillingCurrency;
  planCode?: string;
  interval?: BillingIntervalKey;
  seats?: number;
  coupon?: string | null;
  addOnId?: string;
  successUrl: string;
  cancelUrl: string;
}

interface FakeSubscriptionState {
  subscriptionId: string;
  customerId: string;
  tenantId: string;
  status: ProviderSubscription['status'];
  seats: number;
  interval: BillingIntervalKey;
  amountMinor: number;
  currency: BillingCurrency;
  currentPeriodStart: string;
  currentPeriodEnd: string;
  cancelAtPeriodEnd: boolean;
}

const KIND: Record<FakeEvent['type'], NormalizedEventKind> = {
  'checkout.completed': 'checkout_completed',
  'subscription.updated': 'subscription_updated',
  'subscription.canceled': 'subscription_canceled',
  'invoice.paid': 'payment_succeeded',
  'invoice.payment_failed': 'payment_failed',
  'addon.paid': 'addon_paid',
};

const id = (prefix: string) => `${prefix}_${randomBytes(9).toString('hex')}`;

export function addInterval(from: Date, interval: BillingIntervalKey): Date {
  const next = new Date(from);
  if (interval === 'year') next.setUTCFullYear(next.getUTCFullYear() + 1);
  else next.setUTCMonth(next.getUTCMonth() + 1);
  return next;
}

/**
 * A payment provider that needs no account, for local development and the
 * test suites. It is refused in production (config validation).
 *
 * It behaves like the real ones where it matters to us: checkout goes to a
 * hosted page (`/billing/fake-checkout` in the web app, which plays the
 * provider), and every state change arrives as an HMAC-signed webhook through
 * `POST /billing/webhooks/fake`, so the verification, de-duplication, queue
 * and order-safety paths run exactly as they do for Stripe and Razorpay.
 * Sessions and subscriptions live in Redis.
 */
@Injectable()
export class FakePaymentProvider implements PaymentProvider {
  readonly id = 'fake' as const;
  readonly cancelMode = 'provider' as const;
  private readonly config: AppConfig['billing']['fake'];
  private readonly appUrl: string;

  constructor(
    config: ConfigService<AppConfig, true>,
    private readonly redis: RedisService,
  ) {
    this.config = config.get('billing', { infer: true }).fake;
    this.appUrl = config.get('appUrl', { infer: true });
  }

  isEnabled(): boolean {
    return this.config.enabled;
  }

  supports(): boolean {
    return true;
  }

  async ensureCustomer(input: { tenantId: string; existingId: string | null }): Promise<string> {
    return input.existingId ?? `fake_cus_${input.tenantId}`;
  }

  private sessionKey = (sessionId: string) => `billing:fake:session:${sessionId}`;
  private subscriptionKey = (subscriptionId: string) => `billing:fake:sub:${subscriptionId}`;

  private async openSession(session: FakeSession): Promise<{ url: string; sessionId: string }> {
    const sessionId = id('fake_cs');
    await this.redis.client.set(this.sessionKey(sessionId), JSON.stringify(session), 'EX', SESSION_TTL_SECONDS);
    return { url: `${this.appUrl}/billing/fake-checkout?session=${sessionId}`, sessionId };
  }

  async createCheckout(input: CheckoutInput): Promise<{ url: string; sessionId: string }> {
    const amount = Math.max(0, input.price.baseMinor + Math.max(0, input.seats - input.price.includedSeats) * input.price.seatMinor);
    return this.openSession({
      kind: 'subscription',
      tenantId: input.tenantId,
      customerId: input.customerId ?? `fake_cus_${input.tenantId}`,
      amountMinor: Math.max(0, amount - (input.discountMinor ?? 0)),
      currency: input.price.currency,
      planCode: input.planCode,
      interval: input.price.interval,
      seats: input.seats,
      coupon: input.couponCode,
      successUrl: input.successUrl,
      cancelUrl: input.cancelUrl,
    });
  }

  async chargeOneTime(input: OneTimeChargeInput): Promise<{ url: string; sessionId: string }> {
    return this.openSession({
      kind: 'addon',
      tenantId: input.tenantId,
      customerId: input.customerId ?? `fake_cus_${input.tenantId}`,
      amountMinor: input.amountMinor,
      currency: input.currency,
      addOnId: input.addOnId,
      successUrl: input.successUrl,
      cancelUrl: input.cancelUrl,
    });
  }

  /** What the fake hosted page shows. */
  async describeSession(sessionId: string): Promise<FakeSession & { sessionId: string }> {
    const raw = await this.redis.client.get(this.sessionKey(sessionId));
    if (!raw) throw new NotFoundError('Checkout session', sessionId);
    return { ...(JSON.parse(raw) as FakeSession), sessionId };
  }

  /**
   * The customer finished (or abandoned) the hosted page. Returns the signed
   * webhook deliveries the "provider" sends, for the caller to post through
   * the normal webhook path, and where to send the browser.
   */
  async completeSession(
    sessionId: string,
    outcome: 'success' | 'failure',
    now: Date = new Date(),
  ): Promise<{ deliveries: { rawBody: Buffer; headers: Record<string, string> }[]; redirectUrl: string; tenantId: string }> {
    const session = await this.describeSession(sessionId);
    await this.redis.client.del(this.sessionKey(sessionId));
    if (outcome === 'failure') return { deliveries: [], redirectUrl: session.cancelUrl, tenantId: session.tenantId };

    const events: FakeEvent[] = [];
    if (session.kind === 'addon') {
      events.push(
        this.event('addon.paid', now, {
          tenantId: session.tenantId,
          customerId: session.customerId,
          payment: { paymentId: id('fake_pay'), amountMinor: session.amountMinor, currency: session.currency, periodStart: null, periodEnd: null },
          meta: { addOnId: session.addOnId },
        }),
      );
    } else {
      const interval = session.interval ?? 'month';
      const state: FakeSubscriptionState = {
        subscriptionId: id('fake_sub'),
        customerId: session.customerId,
        tenantId: session.tenantId,
        status: 'active',
        seats: session.seats ?? 1,
        interval,
        amountMinor: session.amountMinor,
        currency: session.currency,
        currentPeriodStart: now.toISOString(),
        currentPeriodEnd: addInterval(now, interval).toISOString(),
        cancelAtPeriodEnd: false,
      };
      await this.saveState(state);
      const meta = { planCode: session.planCode, interval, seats: session.seats, coupon: session.coupon ?? undefined };
      events.push(
        this.event('checkout.completed', now, {
          tenantId: session.tenantId,
          subscriptionId: state.subscriptionId,
          customerId: state.customerId,
          meta,
        }),
        this.paymentEvent('invoice.paid', state, now, meta),
      );
    }
    return { deliveries: events.map((event) => this.deliver(event)), redirectUrl: session.successUrl, tenantId: session.tenantId };
  }

  /**
   * Test and dev helper: the provider renews (`invoice.paid`) or fails to
   * charge (`invoice.payment_failed`) the subscription's next period.
   */
  async simulateRenewal(subscriptionId: string, outcome: 'paid' | 'failed', now: Date = new Date()) {
    const state = await this.loadState(subscriptionId);
    if (!state) throw new NotFoundError('Fake subscription', subscriptionId);
    if (outcome === 'paid') {
      const start = new Date(state.currentPeriodEnd);
      state.currentPeriodStart = start.toISOString();
      state.currentPeriodEnd = addInterval(start, state.interval).toISOString();
      state.status = 'active';
    } else {
      state.status = 'past_due';
    }
    await this.saveState(state);
    return this.deliver(this.paymentEvent(outcome === 'paid' ? 'invoice.paid' : 'invoice.payment_failed', state, now));
  }

  /** Test helper: sign an arbitrary event. */
  deliver(event: FakeEvent): { rawBody: Buffer; headers: Record<string, string> } {
    const rawBody = Buffer.from(JSON.stringify(event), 'utf8');
    const secret = this.config.webhookSecret.split(',')[0]?.trim() ?? '';
    return { rawBody, headers: { [FAKE_SIGNATURE_HEADER]: hmacSha256Hex(secret, rawBody), 'content-type': 'application/json' } };
  }

  event(type: FakeEvent['type'], at: Date, data: FakeEvent['data']): FakeEvent {
    return { id: id('fake_evt'), type, created: Math.floor(at.getTime() / 1000), data };
  }

  private paymentEvent(
    type: 'invoice.paid' | 'invoice.payment_failed',
    state: FakeSubscriptionState,
    at: Date,
    meta?: FakeEvent['data']['meta'],
  ): FakeEvent {
    return this.event(type, at, {
      tenantId: state.tenantId,
      subscriptionId: state.subscriptionId,
      customerId: state.customerId,
      subscription: this.snapshot(state),
      payment: {
        paymentId: id('fake_pay'),
        amountMinor: state.amountMinor,
        currency: state.currency,
        periodStart: state.currentPeriodStart,
        periodEnd: state.currentPeriodEnd,
      },
      meta,
    });
  }

  private snapshot(state: FakeSubscriptionState): NonNullable<FakeEvent['data']['subscription']> {
    return {
      status: state.status,
      seats: state.seats,
      currentPeriodStart: state.currentPeriodStart,
      currentPeriodEnd: state.currentPeriodEnd,
      cancelAtPeriodEnd: state.cancelAtPeriodEnd,
    };
  }

  private async loadState(subscriptionId: string): Promise<FakeSubscriptionState | null> {
    const raw = await this.redis.client.get(this.subscriptionKey(subscriptionId));
    return raw ? (JSON.parse(raw) as FakeSubscriptionState) : null;
  }

  private async saveState(state: FakeSubscriptionState): Promise<void> {
    await this.redis.client.set(this.subscriptionKey(state.subscriptionId), JSON.stringify(state), 'EX', 400 * DAY_MS / 1000);
  }

  private toProvider(state: FakeSubscriptionState): ProviderSubscription {
    return {
      subscriptionId: state.subscriptionId,
      customerId: state.customerId,
      status: state.status,
      providerPriceId: null,
      seats: state.seats,
      currentPeriodStart: new Date(state.currentPeriodStart),
      currentPeriodEnd: new Date(state.currentPeriodEnd),
      cancelAtPeriodEnd: state.cancelAtPeriodEnd,
    };
  }

  async changeSubscription(input: ChangeInput): Promise<ProviderSubscription | null> {
    const state = await this.loadState(input.subscriptionId);
    if (!state) return null;
    state.seats = input.seats;
    state.interval = input.price.interval;
    state.currency = input.price.currency;
    state.amountMinor = input.price.baseMinor + Math.max(0, input.seats - input.price.includedSeats) * input.price.seatMinor;
    await this.saveState(state);
    return this.toProvider(state);
  }

  async cancel(subscriptionId: string): Promise<ProviderSubscription | null> {
    const state = await this.loadState(subscriptionId);
    if (!state) return null;
    state.cancelAtPeriodEnd = true;
    await this.saveState(state);
    return this.toProvider(state);
  }

  async reactivate(subscriptionId: string): Promise<ProviderSubscription | null> {
    const state = await this.loadState(subscriptionId);
    if (!state) return null;
    state.cancelAtPeriodEnd = false;
    await this.saveState(state);
    return this.toProvider(state);
  }

  async portalUrl(): Promise<null> {
    return null;
  }

  verifyWebhook(rawBody: Buffer, headers: Record<string, string | string[] | undefined>): FakeEvent {
    const signature = header(headers, FAKE_SIGNATURE_HEADER);
    if (!signature) throw new WebhookSignatureError('Missing signature');
    const secrets = this.config.webhookSecret.split(',').map((secret) => secret.trim()).filter(Boolean);
    if (!secrets.some((secret) => safeEqualHex(signature, hmacSha256Hex(secret, rawBody)))) throw new WebhookSignatureError();
    return JSON.parse(rawBody.toString('utf8')) as FakeEvent;
  }

  normalize(raw: unknown): NormalizedEvent {
    const event = raw as FakeEvent;
    const { data } = event;
    const toDate = (value: string | null | undefined) => (value ? new Date(value) : null);
    return {
      provider: 'fake',
      eventId: event.id,
      type: event.type,
      kind: KIND[event.type] ?? 'ignored',
      occurredAt: new Date(event.created * 1000),
      tenantId: data.tenantId ?? null,
      subscriptionId: data.subscriptionId ?? null,
      customerId: data.customerId ?? null,
      subscription: data.subscription
        ? {
            subscriptionId: data.subscriptionId ?? undefined,
            status: data.subscription.status,
            seats: data.subscription.seats,
            currentPeriodStart: toDate(data.subscription.currentPeriodStart),
            currentPeriodEnd: toDate(data.subscription.currentPeriodEnd),
            cancelAtPeriodEnd: data.subscription.cancelAtPeriodEnd,
          }
        : undefined,
      payment: data.payment
        ? {
            paymentId: data.payment.paymentId,
            invoiceId: null,
            amountMinor: data.payment.amountMinor,
            currency: data.payment.currency,
            periodStart: toDate(data.payment.periodStart),
            periodEnd: toDate(data.payment.periodEnd),
          }
        : undefined,
      meta: data.meta,
    };
  }

  async fetchSubscription(subscriptionId: string): Promise<ProviderSubscription | null> {
    const state = await this.loadState(subscriptionId);
    return state ? this.toProvider(state) : null;
  }
}
