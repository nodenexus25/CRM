import { createHmac } from 'node:crypto';

import type { ConfigService } from '@nestjs/config';

import type { AppConfig } from '@/config/configuration';
import type { RedisService } from '@/infra/redis/redis.service';

import { FakePaymentProvider } from './fake.provider';
import { formEncode } from './http';
import { sanitizePayload, WebhookSignatureError } from './payment-provider';
import { RazorpayProvider } from './razorpay.provider';
import { StripeProvider } from './stripe.provider';

const billing: AppConfig['billing'] = {
  fake: { enabled: true, webhookSecret: 'fake-secret' },
  stripe: { enabled: true, secretKey: 'sk_test_x', webhookSecret: 'whsec_old, whsec_new', apiBase: 'https://stripe.invalid' },
  razorpay: { enabled: true, keyId: 'rzp_test_x', keySecret: 'secret', webhookSecret: 'rzp_whsec', apiBase: 'https://razorpay.invalid' },
  seller: {
    legalName: 'Seller',
    address: '',
    gstin: null,
    stateCode: '29',
    sacCode: '998314',
    lutReference: null,
    gstRate: 18,
    invoicePrefix: 'TF',
  },
  trialReminderDays: [7, 11, 13],
  pastDueGraceDays: 7,
  suspendAfterDays: 30,
  deleteAfterDays: 90,
};

const config = {
  get: (key: string) => (key === 'billing' ? billing : key === 'appUrl' ? 'http://localhost:3000' : undefined),
} as unknown as ConfigService<AppConfig, true>;

const store = new Map<string, string>();
const redis = {
  client: {
    get: async (key: string) => store.get(key) ?? null,
    set: async (key: string, value: string) => {
      store.set(key, value);
      return 'OK';
    },
    del: async (key: string) => (store.delete(key) ? 1 : 0),
  },
} as unknown as RedisService;

const hmac = (secret: string, payload: string | Buffer) => createHmac('sha256', secret).update(payload).digest('hex');

describe('Stripe provider', () => {
  const stripe = new StripeProvider(config);
  const event = {
    id: 'evt_1',
    type: 'invoice.paid',
    created: 1_766_000_000,
    data: {
      object: {
        id: 'in_1',
        customer: 'cus_1',
        subscription: 'sub_1',
        payment_intent: 'pi_1',
        amount_paid: 7_900,
        currency: 'usd',
        subscription_details: { metadata: { tenantId: 't_1' } },
        lines: { data: [{ period: { start: 1_766_000_000, end: 1_768_678_400 } }] },
      },
    },
  };
  const raw = Buffer.from(JSON.stringify(event));
  const now = 1_766_000_100_000;

  it('verifies t=…,v1=… over `${t}.${body}`, with either of two rotated secrets', () => {
    const t = Math.floor(now / 1000);
    for (const secret of ['whsec_old', 'whsec_new']) {
      const header = `t=${t},v1=${hmac(secret, `${t}.${raw.toString()}`)}`;
      expect(stripe.verifyWebhook(raw, { 'stripe-signature': header }, now)).toMatchObject({ id: 'evt_1' });
    }
  });

  it('rejects a wrong secret, a tampered body and an old timestamp', () => {
    const t = Math.floor(now / 1000);
    const bad = `t=${t},v1=${hmac('whsec_other', `${t}.${raw.toString()}`)}`;
    expect(() => stripe.verifyWebhook(raw, { 'stripe-signature': bad }, now)).toThrow(WebhookSignatureError);
    const good = `t=${t},v1=${hmac('whsec_new', `${t}.${raw.toString()}`)}`;
    expect(() => stripe.verifyWebhook(Buffer.from(raw.toString().replace('7900', '1')), { 'stripe-signature': good }, now)).toThrow(
      WebhookSignatureError,
    );
    const old = t - 600;
    const stale = `t=${old},v1=${hmac('whsec_new', `${old}.${raw.toString()}`)}`;
    expect(() => stripe.verifyWebhook(raw, { 'stripe-signature': stale }, now)).toThrow(/too old/);
    expect(() => stripe.verifyWebhook(raw, {}, now)).toThrow(WebhookSignatureError);
  });

  it('normalizes a paid invoice into a payment with its period', () => {
    const normalized = stripe.normalize(event);
    expect(normalized).toMatchObject({
      kind: 'payment_succeeded',
      tenantId: 't_1',
      subscriptionId: 'sub_1',
      payment: { paymentId: 'pi_1', invoiceId: 'in_1', amountMinor: 7_900, currency: 'USD' },
    });
    expect(normalized.payment?.periodEnd?.toISOString()).toBe('2026-01-17T19:33:20.000Z');
  });

  it('reads seats from metadata for inline prices and the period from the item on new API versions', () => {
    const normalized = stripe.normalize({
      id: 'evt_2',
      type: 'customer.subscription.updated',
      created: 1,
      data: {
        object: {
          id: 'sub_1',
          customer: 'cus_1',
          status: 'past_due',
          cancel_at_period_end: true,
          metadata: { tenantId: 't_1', seats: '7' },
          items: { data: [{ id: 'si_1', quantity: 1, current_period_end: 1_768_678_400, price: { id: 'price_1', product: 'prod_1' } }] },
        },
      },
    });
    expect(normalized.subscription).toMatchObject({ status: 'past_due', seats: 7, cancelAtPeriodEnd: true });
    expect(normalized.subscription?.currentPeriodEnd?.getTime()).toBe(1_768_678_400_000);
  });

  it('form-encodes nested Stripe parameters', () => {
    expect(formEncode({ line_items: [{ price_data: { currency: 'usd', unit_amount: 100 } }], metadata: { a: 'b c' } })).toBe(
      'line_items%5B0%5D%5Bprice_data%5D%5Bcurrency%5D=usd&line_items%5B0%5D%5Bprice_data%5D%5Bunit_amount%5D=100&metadata%5Ba%5D=b%20c',
    );
  });
});

describe('Razorpay provider', () => {
  const razorpay = new RazorpayProvider(config, redis);
  const event = {
    entity: 'event',
    event: 'subscription.charged',
    created_at: 1_766_000_000,
    payload: {
      subscription: {
        entity: {
          id: 'sub_R1',
          plan_id: 'plan_1',
          customer_id: 'cust_1',
          status: 'active',
          current_start: 1_766_000_000,
          current_end: 1_768_678_400,
          notes: { tenantId: 't_2', planCode: 'GROWTH', interval: 'month', seats: '4' },
        },
      },
      payment: { entity: { id: 'pay_1', amount: 7_196_82, currency: 'INR', invoice_id: 'inv_1', email: 'a@b.test', contact: '+919999999999' } },
    },
  };
  const raw = Buffer.from(JSON.stringify(event));

  it('verifies the hex HMAC of the raw body and takes the event id from the header', () => {
    const verified = razorpay.verifyWebhook(raw, { 'x-razorpay-signature': hmac('rzp_whsec', raw), 'x-razorpay-event-id': 'evt_R1' });
    expect(razorpay.normalize(verified)).toMatchObject({
      eventId: 'evt_R1',
      kind: 'payment_succeeded',
      tenantId: 't_2',
      subscriptionId: 'sub_R1',
      payment: { paymentId: 'pay_1', amountMinor: 7_196_82, currency: 'INR' },
      meta: { planCode: 'GROWTH', seats: 4 },
    });
    expect(() => razorpay.verifyWebhook(raw, { 'x-razorpay-signature': hmac('nope', raw) })).toThrow(WebhookSignatureError);
  });

  it('maps pending and halted to a failed payment, and cancels on cancelled', () => {
    const with_ = (name: string, status: string) =>
      razorpay.normalize({ ...event, event: name, payload: { subscription: { entity: { ...event.payload.subscription.entity, status } } } });
    expect(with_('subscription.pending', 'pending')).toMatchObject({ kind: 'payment_failed', subscription: { status: 'past_due' } });
    expect(with_('subscription.halted', 'halted')).toMatchObject({ kind: 'payment_failed', subscription: { status: 'unpaid' } });
    expect(with_('subscription.cancelled', 'cancelled')).toMatchObject({ kind: 'subscription_canceled' });
    expect(with_('order.paid', 'active').kind).toBe('ignored');
  });

  it('defers cancellation: Razorpay cannot undo a cycle-end cancel', () => {
    expect(razorpay.cancelMode).toBe('deferred');
    expect(razorpay.supports('INR')).toBe(true);
    expect(razorpay.supports('USD')).toBe(false);
  });
});

describe('Fake provider', () => {
  const fake = new FakePaymentProvider(config, redis);

  it('signs its own deliveries and verifies them like a real provider', async () => {
    const { url, sessionId } = await fake.createCheckout({
      tenantId: 't_3',
      tenantName: 'T3',
      customerId: null,
      email: 'x@y.test',
      planCode: 'GROWTH',
      planName: 'Growth',
      price: { providerPriceId: null, currency: 'USD', interval: 'month', baseMinor: 79_00, seatMinor: 25_00, includedSeats: 3 },
      seats: 5,
      providerCouponId: null,
      couponCode: null,
      discountMinor: 10_00,
      successUrl: 'http://ok',
      cancelUrl: 'http://cancel',
    });
    expect(url).toContain(`/billing/fake-checkout?session=${sessionId}`);
    const done = await fake.completeSession(sessionId, 'success', new Date('2026-12-23T00:00:00Z'));
    expect(done.deliveries).toHaveLength(2);
    const [checkout, paid] = done.deliveries.map((delivery) => fake.normalize(fake.verifyWebhook(delivery.rawBody, delivery.headers)));
    expect(checkout).toMatchObject({ kind: 'checkout_completed', tenantId: 't_3', meta: { planCode: 'GROWTH', seats: 5 } });
    // 79 + 2 × 25 − 10 discount.
    expect(paid).toMatchObject({ kind: 'payment_succeeded', payment: { amountMinor: 119_00, currency: 'USD' } });
    expect(paid?.payment?.periodEnd?.toISOString()).toBe('2027-01-23T00:00:00.000Z');

    const tampered = Buffer.from(done.deliveries[1]!.rawBody.toString().replace('11900', '1'));
    expect(() => fake.verifyWebhook(tampered, done.deliveries[1]!.headers)).toThrow(WebhookSignatureError);
    // A session completes once.
    await expect(fake.completeSession(sessionId, 'success')).rejects.toThrow(/not found/i);
  });
});

describe('sanitizePayload', () => {
  it('drops card, contact and address fields before a payload is stored', () => {
    expect(
      sanitizePayload({ id: 'x', card: { last4: '4242' }, payload: { payment: { entity: { email: 'a@b', contact: '+91', amount: 1 } } } }),
    ).toEqual({ id: 'x', card: '[redacted]', payload: { payment: { entity: { email: '[redacted]', contact: '[redacted]', amount: 1 } } } });
  });
});
