import supertest from 'supertest';

import { BillingEventsService } from '@/modules/billing/billing-events.service';
import { BillingLifecycleService } from '@/modules/billing/billing-lifecycle.service';
import { BillingReconcileService } from '@/modules/billing/billing-reconcile.service';
import { FakePaymentProvider } from '@/modules/billing/providers/fake.provider';
import { EntitlementService } from '@/modules/entitlements/entitlement.service';

import { createTenantScenario, createUser, subscribeTenant, TEST_PASSWORD, type TenantScenario } from './factories';
import { disconnectTestDatabases, getSystemPrisma, resetDatabase } from './utils/db';
import { createTestApp, type TestApp } from './utils/test-app';
import { TestHttpClient } from './utils/test-http';

const DAY = 86_400_000;

/**
 * Phase 5 / Module 2: checkout → webhooks → subscription state → GST invoices,
 * plan changes, cancellation, dunning and the lifecycle, all through the fake
 * provider, whose webhooks are HMAC-signed and go through the same public
 * endpoint, queue and handler as Stripe's and Razorpay's.
 */
describe('Billing (e2e)', () => {
  let testApp: TestApp;
  let http: TestHttpClient;
  let alpha: TenantScenario;
  let beta: TenantScenario;
  let fake: FakePaymentProvider;
  let events: BillingEventsService;

  beforeAll(async () => {
    testApp = await createTestApp();
    fake = testApp.app.get(FakePaymentProvider);
    events = testApp.app.get(BillingEventsService);
  });

  beforeEach(async () => {
    await resetDatabase();
    alpha = await createTenantScenario({ name: 'Alpha Billing' });
    beta = await createTenantScenario({ name: 'Beta Billing' });
    http = new TestHttpClient(testApp.server, testApp.prefix);
  });

  afterAll(async () => {
    await testApp.close();
    await disconnectTestDatabases();
  });

  const webhook = (delivery: { rawBody: Buffer; headers: Record<string, string> }, provider = 'fake') =>
    supertest(testApp.server).post(`/${testApp.prefix}/billing/webhooks/${provider}`).set(delivery.headers).send(delivery.rawBody.toString('utf8'));

  /** Waits until the billing worker has handled every stored webhook. */
  async function drain(timeoutMs = 20_000): Promise<void> {
    const prisma = getSystemPrisma();
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const waiting = await prisma.billingWebhookEvent.count({ where: { status: { in: ['received', 'failed'] } } });
      if (waiting === 0) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const stuck = await prisma.billingWebhookEvent.findMany({ where: { status: { in: ['received', 'failed'] } } });
    throw new Error(`Webhooks not processed: ${JSON.stringify(stuck.map((row) => [row.type, row.status, row.error]))}`);
  }

  const subscription = (tenantId: string) => getSystemPrisma().subscription.findUniqueOrThrow({ where: { tenantId }, include: { plan: true } });

  async function trial(scenario: TenantScenario, planCode: 'STARTER' | 'GROWTH' | 'PRO' = 'GROWTH') {
    await subscribeTenant(scenario.tenant.id, planCode, {
      status: 'TRIALING',
      trialEndsAt: new Date(Date.now() + 10 * DAY),
      currentPeriodStart: null,
      currentPeriodEnd: null,
    });
  }

  async function details(client: TestHttpClient, stateCode: string | null, country = 'IN') {
    const response = await client.put('/billing/details', {
      body: {
        legalName: 'Alpha Staffing Pvt Ltd',
        email: 'accounts@alpha.test',
        addressLine1: '12 MG Road',
        city: 'Bengaluru',
        stateCode,
        postalCode: '560001',
        country,
        gstin: country === 'IN' && stateCode === '29' ? '29AAACA1234A1Z5' : '',
      },
    });
    expect(response.status).toBe(200);
  }

  /** Checkout on the fake hosted page; returns the provider subscription id. */
  async function pay(client: TestHttpClient, body: Record<string, unknown>): Promise<string> {
    const checkout = await client.post('/billing/checkout', { body });
    expect(checkout.status).toBe(200);
    expect(checkout.body.data).toMatchObject({ provider: 'fake' });
    expect(checkout.body.data.url).toContain('/billing/fake-checkout?session=');
    const done = await client.post(`/billing/fake/sessions/${checkout.body.data.sessionId}/complete`, { body: { outcome: 'success' } });
    expect(done.status).toBe(200);
    expect(done.body.data.redirectUrl).toContain('checkout=success');
    await drain();
    return (await subscription(alpha.tenant.id)).providerSubscriptionId as string;
  }

  describe('checkout and webhooks', () => {
    it('turns a trial into a paid subscription with a CGST + SGST invoice in the seller’s state', async () => {
      await trial(alpha);
      await http.login(alpha.admin.email, TEST_PASSWORD);

      // INR needs the state (place of supply) first.
      const early = await http.post('/billing/checkout', { body: { planCode: 'GROWTH', interval: 'month', seats: 3, currency: 'INR' } });
      expect(early.status).toBe(422);
      await details(http, '29');

      await pay(http, { planCode: 'GROWTH', interval: 'month', seats: 4, currency: 'INR' });

      const sub = await subscription(alpha.tenant.id);
      expect(sub).toMatchObject({ status: 'ACTIVE', provider: 'FAKE', seats: 4, interval: 'MONTHLY', currency: 'INR' });
      expect(sub.plan.code).toBe('GROWTH');
      expect(sub.currentPeriodEnd?.getTime()).toBeGreaterThan(Date.now() + 27 * DAY);

      const invoices = await http.get('/billing/invoices');
      expect(invoices.status).toBe(200);
      expect(invoices.body.data).toHaveLength(1);
      const invoice = invoices.body.data[0];
      // Growth INR: ₹4,999 + 1 extra seat × ₹1,299 = ₹6,298 net; 18 % GST on top.
      expect(invoice).toMatchObject({ taxType: 'CGST_SGST', currency: 'INR', subtotalMinor: 6_298_00, taxMinor: 1_133_64, totalMinor: 7_431_64 });
      expect(invoice.number).toMatch(/^TF\/\d{2}-\d{2}\/000001$/);
      const row = await getSystemPrisma().invoice.findUniqueOrThrow({ where: { id: invoice.id } });
      expect(row).toMatchObject({ cgstCents: 566_82, sgstCents: 566_82, igstCents: 0, placeOfSupply: '29', sellerGstin: '29ABCDE1234F1Z5', buyerGstin: '29AAACA1234A1Z5' });

      const view = await http.get('/entitlements');
      expect(view.body.data).toMatchObject({ planCode: 'GROWTH', status: 'ACTIVE', access: 'full' });
    });

    it('charges IGST to another state and zero-rates an export under the LUT', async () => {
      await trial(alpha);
      await http.login(alpha.admin.email, TEST_PASSWORD);
      await details(http, '27');
      await pay(http, { planCode: 'STARTER', interval: 'month', seats: 2, currency: 'INR' });
      const [igst] = (await http.get('/billing/invoices')).body.data;
      expect(igst).toMatchObject({ taxType: 'IGST', subtotalMinor: 1_999_00, taxMinor: 359_82, totalMinor: 2_358_82 });

      await trial(beta);
      const other = new TestHttpClient(testApp.server, testApp.prefix);
      await other.login(beta.admin.email, TEST_PASSWORD);
      await details(other, null, 'US');
      const checkout = await other.post('/billing/checkout', { body: { planCode: 'STARTER', interval: 'year', seats: 3 } });
      await other.post(`/billing/fake/sessions/${checkout.body.data.sessionId}/complete`, { body: { outcome: 'success' } });
      await drain();
      const [exported] = (await other.get('/billing/invoices')).body.data;
      // Annual Starter USD: $29 × 12 × 5/6 = $290, plus 1 extra seat at $120.
      expect(exported).toMatchObject({ taxType: 'EXPORT_LUT', currency: 'USD', subtotalMinor: 410_00, taxMinor: 0, totalMinor: 410_00 });
      // One gap-free sequence per financial year, across workspaces.
      expect(exported.number).toMatch(/\/000002$/);
    });

    it('rejects a bad signature and an unknown provider, and ignores a re-delivered event', async () => {
      await trial(alpha);
      const delivery = fake.deliver(fake.event('subscription.updated', new Date(), { tenantId: alpha.tenant.id }));
      const forged = await webhook({ rawBody: delivery.rawBody, headers: { ...delivery.headers, 'x-fake-signature': 'deadbeef' } });
      expect(forged.status).toBe(400);
      expect((await webhook(delivery, 'paypal')).status).toBe(404);
      expect((await webhook(delivery, 'stripe')).status).toBe(404); // not enabled in this environment

      const first = await webhook(delivery);
      expect(first.status).toBe(200);
      expect(first.body.data).toEqual({ received: true, duplicate: false });
      const again = await webhook(delivery);
      expect(again.body.data).toEqual({ received: true, duplicate: true });
      await drain();
      expect(await getSystemPrisma().billingWebhookEvent.count()).toBe(1);
    });

    it('never lets an older event move the subscription backwards, but still invoices an older payment', async () => {
      await trial(alpha);
      await http.login(alpha.admin.email, TEST_PASSWORD);
      const subId = await pay(http, { planCode: 'GROWTH', interval: 'month', seats: 3 });

      const later = new Date(Date.now() + 60_000);
      const earlier = new Date(Date.now() - 60 * 60_000);
      const active = fake.event('subscription.updated', later, {
        tenantId: alpha.tenant.id,
        subscriptionId: subId,
        subscription: { status: 'active', seats: 3, currentPeriodStart: null, currentPeriodEnd: null, cancelAtPeriodEnd: false },
      });
      const failedEarlier = fake.event('invoice.payment_failed', earlier, {
        tenantId: alpha.tenant.id,
        subscriptionId: subId,
        subscription: { status: 'past_due', seats: 3, currentPeriodStart: null, currentPeriodEnd: null, cancelAtPeriodEnd: false },
      });
      const paidEarlier = fake.event('invoice.paid', earlier, {
        tenantId: alpha.tenant.id,
        subscriptionId: subId,
        payment: { paymentId: 'fake_pay_late_arrival', amountMinor: 79_00, currency: 'USD', periodStart: null, periodEnd: null },
      });
      for (const event of [active, failedEarlier, paidEarlier]) expect((await webhook(fake.deliver(event))).status).toBe(200);
      await drain();

      expect((await subscription(alpha.tenant.id)).status).toBe('ACTIVE');
      const rows = await getSystemPrisma().billingWebhookEvent.findMany({ where: { eventId: failedEarlier.id } });
      expect(rows[0]).toMatchObject({ status: 'ignored', error: expect.stringMatching(/older/) });
      expect((await http.get('/billing/invoices')).body.data).toHaveLength(2);
    });

    it('goes past due on a failed renewal, emails the admins, and recovers on payment', async () => {
      await trial(alpha);
      await http.login(alpha.admin.email, TEST_PASSWORD);
      const subId = await pay(http, { planCode: 'GROWTH', interval: 'month', seats: 3 });

      await webhook(await fake.simulateRenewal(subId, 'failed', new Date(Date.now() + 1_000)));
      await drain();
      const pastDue = await subscription(alpha.tenant.id);
      expect(pastDue.status).toBe('PAST_DUE');
      expect(pastDue.pastDueSince).not.toBeNull();
      const notices = await getSystemPrisma().notification.findMany({ where: { tenantId: alpha.tenant.id, type: 'billing.payment.failed' } });
      expect(notices.length).toBeGreaterThan(0);
      // Within the grace period the workspace keeps full access.
      expect((await http.get('/entitlements')).body.data.access).toBe('full');

      await webhook(await fake.simulateRenewal(subId, 'paid', new Date(Date.now() + 2_000)));
      await drain();
      const recovered = await subscription(alpha.tenant.id);
      expect(recovered).toMatchObject({ status: 'ACTIVE', pastDueSince: null });
      expect((await http.get('/billing/invoices')).body.data).toHaveLength(2);
    });
  });

  describe('plan changes', () => {
    it('switches plans freely during the trial', async () => {
      await trial(alpha, 'STARTER');
      await http.login(alpha.admin.email, TEST_PASSWORD);
      const preview = await http.post('/billing/change/preview', { body: { planCode: 'PRO' } });
      expect(preview.body.data).toMatchObject({ kind: 'upgrade', dueNowMinor: 0 });
      const changed = await http.post('/billing/change', { body: { planCode: 'PRO' } });
      expect(changed.status).toBe(200);
      expect(changed.body.data).toMatchObject({ planCode: 'PRO', status: 'TRIALING' });
      expect((await http.get('/entitlements')).body.data.features.commissions).toBe(true);
    });

    it('upgrades a paid plan now with an estimated prorated charge', async () => {
      await trial(alpha);
      await http.login(alpha.admin.email, TEST_PASSWORD);
      await pay(http, { planCode: 'GROWTH', interval: 'month', seats: 3 });
      const preview = await http.post('/billing/change/preview', { body: { planCode: 'PRO', seats: 5 } });
      expect(preview.body.data.kind).toBe('upgrade');
      expect(preview.body.data.dueNowMinor).toBeGreaterThan(100_00);
      expect(preview.body.data.dueNowMinor).toBeLessThanOrEqual(120_00);
      const changed = await http.post('/billing/change', { body: { planCode: 'PRO', seats: 5 } });
      expect(changed.body.data).toMatchObject({ planCode: 'PRO', seats: 5, pending: null });
    });

    it('refuses a downgrade that would leave the workspace over the new limits, and schedules one that fits', async () => {
      await trial(alpha, 'PRO');
      await http.login(alpha.admin.email, TEST_PASSWORD);
      await pay(http, { planCode: 'PRO', interval: 'month', seats: 8 });
      for (let index = 0; index < 3; index += 1) {
        await createUser({ tenantId: alpha.tenant.id, email: `extra-${index}-${Date.now()}@alpha.test`, roleKey: 'RECRUITER' });
      }
      // 6 users; Starter allows 5.
      const refused = await http.post('/billing/change', { body: { planCode: 'STARTER', seats: 5 } });
      expect(refused.status).toBe(422);
      expect(refused.body.details.overLimits).toEqual(expect.arrayContaining([expect.objectContaining({ key: 'seats', usage: 6, newLimit: 5 })]));

      const scheduled = await http.post('/billing/change', { body: { planCode: 'GROWTH', seats: 6 } });
      expect(scheduled.status).toBe(200);
      expect(scheduled.body.data).toMatchObject({ planCode: 'PRO', pending: { planCode: 'GROWTH', seats: 6 } });
      // The plan stays Pro until the period ends…
      expect((await http.get('/entitlements')).body.data.planCode).toBe('PRO');

      // …and the lifecycle applies it when the date comes.
      const sub = await subscription(alpha.tenant.id);
      await testApp.app.get(BillingLifecycleService).sweep(new Date((sub.currentPeriodEnd as Date).getTime() + 60_000));
      const after = await subscription(alpha.tenant.id);
      expect(after).toMatchObject({ seats: 6, pendingChangeAt: null });
      expect(after.plan.code).toBe('GROWTH');
    });
  });

  describe('cancellation', () => {
    it('cancels at period end with the exit survey and reactivates before the end', async () => {
      await trial(alpha);
      await http.login(alpha.admin.email, TEST_PASSWORD);
      await pay(http, { planCode: 'GROWTH', interval: 'month', seats: 3 });

      expect((await http.post('/billing/cancel', { body: { reason: 'bogus' } })).status).toBe(422);
      const canceled = await http.post('/billing/cancel', { body: { reason: 'too_expensive', comment: 'Budget cut' } });
      expect(canceled.body.data).toMatchObject({ cancelAtPeriodEnd: true, status: 'ACTIVE' });
      expect(await getSystemPrisma().cancellationFeedback.count({ where: { tenantId: alpha.tenant.id, reason: 'too_expensive' } })).toBe(1);
      // Still full access until the period ends.
      expect((await http.get('/entitlements')).body.data.access).toBe('full');

      const back = await http.post('/billing/reactivate', {});
      expect(back.body.data.cancelAtPeriodEnd).toBe(false);
    });

    it('ends the subscription on the provider’s cancelled event and goes read-only after the period', async () => {
      await trial(alpha);
      await http.login(alpha.admin.email, TEST_PASSWORD);
      const subId = await pay(http, { planCode: 'GROWTH', interval: 'month', seats: 3 });
      await webhook(
        fake.deliver(
          fake.event('subscription.canceled', new Date(Date.now() + 1_000), {
            tenantId: alpha.tenant.id,
            subscriptionId: subId,
            subscription: { status: 'canceled', seats: 3, currentPeriodStart: null, currentPeriodEnd: new Date(Date.now() - 1_000).toISOString(), cancelAtPeriodEnd: false },
          }),
        ),
      );
      await drain();
      expect((await subscription(alpha.tenant.id)).status).toBe('CANCELED');
      await testApp.app.get(EntitlementService).invalidate(alpha.tenant.id);
      expect((await http.get('/entitlements')).body.data.access).toBe('read_only');
      // Paying again is always possible from read-only.
      expect((await http.post('/billing/checkout', { body: { planCode: 'GROWTH', interval: 'month', seats: 3 } })).status).toBe(200);
    });
  });

  describe('lifecycle', () => {
    it('sends each trial reminder once, then suspends a lapsed workspace but lets its admins pay', async () => {
      const prisma = getSystemPrisma();
      await subscribeTenant(alpha.tenant.id, 'GROWTH', {
        status: 'TRIALING',
        trialEndsAt: new Date(Date.now() + 6 * DAY),
        currentPeriodStart: null,
        currentPeriodEnd: null,
      });
      await prisma.subscription.update({ where: { tenantId: alpha.tenant.id }, data: { createdAt: new Date(Date.now() - 8 * DAY) } });
      const lifecycle = testApp.app.get(BillingLifecycleService);

      await lifecycle.sweep();
      await lifecycle.sweep();
      const reminders = await prisma.notification.findMany({ where: { tenantId: alpha.tenant.id, type: 'billing.trial.reminder', userId: alpha.admin.id } });
      expect(reminders).toHaveLength(1);
      expect(reminders[0]?.title).toMatch(/ends in 6 days/);

      // 31 days after the trial ended: suspended for billing.
      await lifecycle.sweep(new Date(Date.now() + 38 * DAY));
      const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: alpha.tenant.id } });
      expect(tenant).toMatchObject({ status: 'SUSPENDED', suspendedReason: 'billing' });

      await testApp.app.get(EntitlementService).invalidate(alpha.tenant.id);
      expect((await http.login(alpha.admin.email, TEST_PASSWORD)).status).toBe(200);
      const blocked = await http.get('/candidates');
      expect(blocked.status).toBe(402);
      expect(blocked.body.code).toBe('TENANT_SUSPENDED');
      expect((await http.get('/billing')).status).toBe(200);

      // Paying restores the workspace.
      await pay(http, { planCode: 'GROWTH', interval: 'month', seats: 3 });
      expect((await prisma.tenant.findUniqueOrThrow({ where: { id: alpha.tenant.id } })).status).toBe('ACTIVE');
      expect((await http.get('/candidates')).status).toBe(200);
    });

    it('reconciles drift from the provider and records it', async () => {
      await trial(alpha);
      await http.login(alpha.admin.email, TEST_PASSWORD);
      await pay(http, { planCode: 'GROWTH', interval: 'month', seats: 3 });
      await getSystemPrisma().subscription.update({ where: { tenantId: alpha.tenant.id }, data: { status: 'PAST_DUE', seats: 9 } });

      const result = await testApp.app.get(BillingReconcileService).run();
      expect(result.drift).toBe(2);
      const fixed = await subscription(alpha.tenant.id);
      expect(fixed.status).toBe('ACTIVE');
      expect(fixed.seats).toBe(9); // a seat mismatch is flagged, not guessed
      const drift = await getSystemPrisma().billingDrift.findMany({ orderBy: { field: 'asc' } });
      expect(drift.map((row) => [row.field, row.fixed])).toEqual([
        ['seats', false],
        ['status', true],
      ]);
    });
  });

  describe('add-ons', () => {
    it('raises a limit once the top-up is paid, and invoices it', async () => {
      await trial(alpha, 'STARTER');
      await http.login(alpha.admin.email, TEST_PASSWORD);
      await pay(http, { planCode: 'STARTER', interval: 'month', seats: 3 });
      const before = (await http.get('/entitlements')).body.data.limits.aiParsesPerMonth.limit;

      const purchase = await http.post('/billing/add-ons', { body: { packCode: 'AI_PARSES_500', quantity: 2 } });
      expect(purchase.status).toBe(200);
      // Pending until paid.
      expect((await http.get('/entitlements')).body.data.limits.aiParsesPerMonth.limit).toBe(before);
      await http.post(`/billing/fake/sessions/${purchase.body.data.sessionId}/complete`, { body: { outcome: 'success' } });
      await drain();
      expect((await http.get('/entitlements')).body.data.limits.aiParsesPerMonth.limit).toBe(before + 1_000);
      const invoices = (await http.get('/billing/invoices')).body.data;
      expect(invoices).toHaveLength(2);
      expect(invoices.some((invoice: { totalMinor: number }) => invoice.totalMinor === 30_00)).toBe(true);
    });
  });

  describe('isolation and access', () => {
    it('keeps invoices and checkout sessions to their own workspace, and billing to billing managers', async () => {
      await trial(alpha);
      await trial(beta);
      await http.login(alpha.admin.email, TEST_PASSWORD);
      await pay(http, { planCode: 'GROWTH', interval: 'month', seats: 3 });
      const [invoice] = (await http.get('/billing/invoices')).body.data;
      const checkout = await http.post('/billing/add-ons', { body: { packCode: 'STORAGE_50GB' } });

      const other = new TestHttpClient(testApp.server, testApp.prefix);
      await other.login(beta.admin.email, TEST_PASSWORD);
      expect((await other.get('/billing/invoices')).body.data).toHaveLength(0);
      expect((await other.get(`/billing/invoices/${invoice.id}/pdf`)).status).toBe(404);
      expect((await other.post(`/billing/fake/sessions/${checkout.body.data.sessionId}/complete`, { body: {} })).status).toBe(403);

      const viewer = new TestHttpClient(testApp.server, testApp.prefix);
      await viewer.login(alpha.viewer.email, TEST_PASSWORD);
      expect((await viewer.post('/billing/checkout', { body: { planCode: 'PRO', interval: 'month', seats: 3 } })).status).toBe(403);
    });

    it('lets super admins list and replay webhooks', async () => {
      await trial(alpha);
      await http.login(alpha.admin.email, TEST_PASSWORD);
      await pay(http, { planCode: 'GROWTH', interval: 'month', seats: 3 });

      const platform = await createTenantScenario({ name: 'Platform', isPlatform: true });
      const staff = await createUser({ tenantId: platform.tenant.id, email: `staff-${Date.now()}@example.test`, roleKey: 'TENANT_ADMIN', isSuperAdmin: true });
      const admin = new TestHttpClient(testApp.server, testApp.prefix);
      await admin.login(staff.email, TEST_PASSWORD);

      const list = await admin.get('/admin/billing/webhooks');
      expect(list.status).toBe(200);
      expect(list.body.data.total).toBe(2);
      const paid = list.body.data.items.find((item: { type: string }) => item.type === 'invoice.paid');
      expect(paid).toMatchObject({ status: 'processed', tenantId: alpha.tenant.id });

      expect((await admin.post(`/admin/billing/webhooks/${paid.id}/replay`, {})).status).toBe(200);
      await drain();
      // Replaying a payment never invoices it twice.
      expect((await http.get('/billing/invoices')).body.data).toHaveLength(1);
      expect((await http.get('/admin/billing/webhooks')).status).toBe(403);
      expect(events).toBeDefined();
    });
  });
});
