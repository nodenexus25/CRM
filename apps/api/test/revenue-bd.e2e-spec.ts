import { ConfigService } from '@nestjs/config';

import { signDestination } from '@/modules/email/tracking';

import {
  createApplication,
  createCandidate,
  createClient,
  createJob,
  createTenantScenario,
  TEST_PASSWORD,
  type TenantScenario,
} from './factories';
import { disconnectTestDatabases, getSystemPrisma, resetDatabase } from './utils/db';
import { createTestApp, type TestApp } from './utils/test-app';
import { TestHttpClient } from './utils/test-http';

/**
 * Revenue & business-development primitives (Phase 4, Module 1a).
 *
 * Deals, commission splits, monthly exchange rates and email engagement
 * tracking are what the Phase 4 revenue and BD metrics read. These specs cover
 * each one's write rules, its permission gate and tenant isolation. A record
 * in another workspace is always a 404.
 */

const WEBHOOK_SECRET = process.env.EMAIL_WEBHOOK_SECRET ?? '';

describe('Revenue & BD primitives (e2e)', () => {
  let testApp: TestApp;
  let http: TestHttpClient;
  let scenario: TenantScenario;

  beforeAll(async () => {
    testApp = await createTestApp();
  });

  beforeEach(async () => {
    await resetDatabase();
    scenario = await createTenantScenario();
    http = new TestHttpClient(testApp.server, testApp.prefix);
    await http.login(scenario.admin.email, TEST_PASSWORD);
  });

  afterAll(async () => {
    await testApp.close();
    await disconnectTestDatabases();
  });

  async function signInAs(email: string): Promise<void> {
    http = new TestHttpClient(testApp.server, testApp.prefix);
    const response = await http.login(email, TEST_PASSWORD);
    expect(response.status).toBe(200);
  }

  async function seedPlacement(tenantId = scenario.tenant.id, stages = scenario.stages) {
    const client = await createClient(tenantId, { name: 'Northwind Trading' });
    const job = await createJob(tenantId, { clientId: client.id, status: 'OPEN' });
    const candidate = await createCandidate(tenantId);
    const application = await createApplication({
      tenantId,
      jobId: job.id,
      candidateId: candidate.id,
      stageId: stages[0]!,
    });
    return getSystemPrisma().placement.create({
      data: {
        tenantId,
        applicationId: application.id,
        clientId: client.id,
        jobId: job.id,
        status: 'ACTIVE',
        startDate: new Date(),
        feeCents: 2_000_000,
        currency: 'USD',
        ratePeriod: 'ANNUAL',
      },
    });
  }

  // ---------------------------------------------------------------------------
  // Deals
  // ---------------------------------------------------------------------------

  describe('deals', () => {
    it('creates, weights, closes and reopens a deal', async () => {
      const client = await createClient(scenario.tenant.id, { name: 'Acme' });
      const created = await http.post('/deals', {
        body: { name: 'Acme — 3 engineers', clientId: client.id, stage: 'PROPOSAL', valueCents: 4_000_000 },
      });
      expect(created.status).toBe(201);
      const deal = created.body.data;
      expect(deal.stage).toBe('PROPOSAL');
      expect(deal.probability).toBeNull();
      expect(deal.effectiveProbability).toBe(50);
      expect(deal.weightedValueCents).toBe(2_000_000);
      expect(deal.client).toEqual({ id: client.id, name: 'Acme' });
      expect(deal.closedAt).toBeNull();

      const won = await http.patch(`/deals/${deal.id}`, { body: { stage: 'WON' } });
      expect(won.status).toBe(200);
      expect(won.body.data.closedAt).not.toBeNull();
      expect(won.body.data.effectiveProbability).toBe(100);

      const reopened = await http.patch(`/deals/${deal.id}`, { body: { stage: 'NEGOTIATION', probability: 60 } });
      expect(reopened.body.data.closedAt).toBeNull();
      expect(reopened.body.data.weightedValueCents).toBe(2_400_000);

      const summary = await http.get('/deals/summary');
      expect(summary.status).toBe(200);
      expect(summary.body.data.openCount).toBe(1);
      expect(summary.body.data.weightedOpenValueCents).toBe(2_400_000);

      const open = await http.get('/deals?state=open');
      expect(open.body.data.items.map((item: { id: string }) => item.id)).toEqual([deal.id]);
      expect((await http.get('/deals?state=won')).body.data.items).toHaveLength(0);

      expect((await http.delete(`/deals/${deal.id}`)).status).toBe(200);
      expect((await http.get(`/deals/${deal.id}`)).status).toBe(404);
    });

    it('rejects a contact from a different client', async () => {
      const prisma = getSystemPrisma();
      const [acme, globex] = await Promise.all([
        createClient(scenario.tenant.id, { name: 'Acme' }),
        createClient(scenario.tenant.id, { name: 'Globex' }),
      ]);
      const contact = await prisma.clientContact.create({
        data: { tenantId: scenario.tenant.id, clientId: globex.id, firstName: 'Gia', lastName: 'Globex' },
      });
      const response = await http.post('/deals', {
        body: { name: 'Mismatch', clientId: acme.id, contactId: contact.id },
      });
      expect(response.status).toBe(422);
      expect(response.body.details.fieldErrors.contactId).toBeDefined();
    });

    it('keeps deals from recruiters and viewers', async () => {
      await signInAs(scenario.recruiter.email);
      expect((await http.get('/deals')).status).toBe(403);

      await signInAs(scenario.viewer.email);
      expect((await http.post('/deals', { body: { name: 'x' } })).status).toBe(403);
    });

    it('returns 404 for a deal in another workspace', async () => {
      const other = await createTenantScenario();
      const foreignClient = await createClient(other.tenant.id, { name: 'Elsewhere' });
      const foreign = await getSystemPrisma().deal.create({
        data: { tenantId: other.tenant.id, name: 'Not yours', clientId: foreignClient.id },
      });

      expect((await http.get(`/deals/${foreign.id}`)).status).toBe(404);
      expect((await http.patch(`/deals/${foreign.id}`, { body: { stage: 'WON' } })).status).toBe(404);
      expect((await http.delete(`/deals/${foreign.id}`)).status).toBe(404);
      expect((await http.post('/deals', { body: { name: 'x', clientId: foreignClient.id } })).status).toBe(404);
      expect((await http.get('/deals')).body.data.items).toHaveLength(0);
    });
  });

  // ---------------------------------------------------------------------------
  // Commission splits
  // ---------------------------------------------------------------------------

  describe('commission splits', () => {
    it('replaces the split set and enforces the 100% ceiling', async () => {
      const placement = await seedPlacement();
      const path = `/placements/${placement.id}/commissions`;

      expect((await http.get(path)).body.data).toEqual({ placementId: placement.id, splits: [], totalPercentage: 0 });

      const saved = await http.put(path, {
        body: {
          splits: [
            { userId: scenario.recruiter.id, role: 'RECRUITER', percentage: 60 },
            { userId: scenario.admin.id, role: 'ACCOUNT_MANAGER', percentage: 40 },
          ],
        },
      });
      expect(saved.status).toBe(200);
      expect(saved.body.data.totalPercentage).toBe(100);
      expect(saved.body.data.splits).toHaveLength(2);

      const over = await http.put(path, {
        body: {
          splits: [
            { userId: scenario.recruiter.id, role: 'RECRUITER', percentage: 70 },
            { userId: scenario.admin.id, role: 'ACCOUNT_MANAGER', percentage: 40 },
          ],
        },
      });
      expect(over.status).toBe(422);

      const duplicate = await http.put(path, {
        body: {
          splits: [
            { userId: scenario.recruiter.id, role: 'RECRUITER', percentage: 30 },
            { userId: scenario.recruiter.id, role: 'RECRUITER', percentage: 30 },
          ],
        },
      });
      expect(duplicate.status).toBe(422);

      // A rejected write leaves the previous set intact.
      expect((await http.get(path)).body.data.totalPercentage).toBe(100);

      const cleared = await http.put(path, { body: { splits: [] } });
      expect(cleared.body.data.splits).toHaveLength(0);
    });

    it('keeps commissions from recruiters (restricted permission)', async () => {
      const placement = await seedPlacement();
      await signInAs(scenario.recruiter.email);
      expect((await http.get(`/placements/${placement.id}/commissions`)).status).toBe(403);
    });

    it('isolates placements and users across workspaces', async () => {
      const other = await createTenantScenario();
      const foreign = await seedPlacement(other.tenant.id, other.stages);
      expect((await http.get(`/placements/${foreign.id}/commissions`)).status).toBe(404);
      expect(
        (await http.put(`/placements/${foreign.id}/commissions`, { body: { splits: [] } })).status,
      ).toBe(404);

      const mine = await seedPlacement();
      const response = await http.put(`/placements/${mine.id}/commissions`, {
        body: { splits: [{ userId: other.recruiter.id, role: 'RECRUITER', percentage: 50 }] },
      });
      expect(response.status).toBe(404);
    });

    it('lets the burden percentage be set on a placement', async () => {
      const placement = await seedPlacement();
      const response = await http.patch(`/placements/${placement.id}`, { body: { burdenPercent: 18.5 } });
      expect(response.status).toBe(200);
      const stored = await getSystemPrisma().placement.findUniqueOrThrow({ where: { id: placement.id } });
      expect(Number(stored.burdenPercent)).toBe(18.5);
    });
  });

  // ---------------------------------------------------------------------------
  // Exchange rates
  // ---------------------------------------------------------------------------

  describe('exchange rates', () => {
    it('upserts one rate per month and pair', async () => {
      const first = await http.put('/exchange-rates', { body: { month: '2026-11', fromCurrency: 'EUR', rate: 1.08 } });
      expect(first.status).toBe(200);
      expect(first.body.data).toMatchObject({ month: '2026-11', fromCurrency: 'EUR', toCurrency: 'USD', rate: 1.08 });

      const second = await http.put('/exchange-rates', { body: { month: '2026-11', fromCurrency: 'EUR', rate: 1.1 } });
      expect(second.body.data.id).toBe(first.body.data.id);

      const list = await http.get('/exchange-rates');
      expect(list.body.data.reportingCurrency).toBe('USD');
      expect(list.body.data.items).toHaveLength(1);
      expect(list.body.data.items[0].rate).toBe(1.1);

      expect(
        (await http.put('/exchange-rates', { body: { month: '2026-11', fromCurrency: 'USD', rate: 1 } })).status,
      ).toBe(422);
      expect(
        (await http.put('/exchange-rates', { body: { month: '2026-13', fromCurrency: 'EUR', rate: 1 } })).status,
      ).toBe(422);

      expect((await http.delete(`/exchange-rates/${first.body.data.id}`)).status).toBe(200);
      expect((await http.get('/exchange-rates')).body.data.items).toHaveLength(0);
    });

    it('is managed by admins only and isolated per workspace', async () => {
      const other = await createTenantScenario();
      const foreign = await getSystemPrisma().exchangeRate.create({
        data: {
          tenantId: other.tenant.id,
          month: new Date(Date.UTC(2026, 10, 1)),
          fromCurrency: 'GBP',
          toCurrency: 'USD',
          rate: 1.27,
        },
      });
      expect((await http.get('/exchange-rates')).body.data.items).toHaveLength(0);
      expect((await http.delete(`/exchange-rates/${foreign.id}`)).status).toBe(404);

      await signInAs(scenario.recruiter.email);
      expect((await http.get('/exchange-rates')).status).toBe(403);
      expect(
        (await http.put('/exchange-rates', { body: { month: '2026-11', fromCurrency: 'EUR', rate: 1 } })).status,
      ).toBe(403);
    });
  });

  // ---------------------------------------------------------------------------
  // Email tracking, opt-outs and bounces
  // ---------------------------------------------------------------------------

  describe('email tracking', () => {
    const TOKEN = 'tok_abcdefghijklmnopqrstuvwx';

    async function trackedMessage(tenantId = scenario.tenant.id, token = TOKEN) {
      return getSystemPrisma().emailMessage.create({
        data: {
          tenantId,
          fromAddress: 'recruiter@example.test',
          toAddresses: ['Pat.Candidate@Example.test'],
          subject: 'Hello',
          bodyText: 'Hi',
          status: 'SENT',
          sentAt: new Date(),
          trackingToken: token,
          providerMessageId: `provider-${token}`,
        },
      });
    }

    function trackingSecret(): string {
      return testApp.app.get(ConfigService).get('mail').trackingSecret as string;
    }

    it('records opens and clicks without a session, and only follows signed links', async () => {
      const message = await trackedMessage();
      const anonymous = new TestHttpClient(testApp.server, testApp.prefix);

      const pixel = await anonymous.get(`/t/o/${TOKEN}.gif`);
      expect(pixel.status).toBe(200);
      expect(pixel.headers['content-type']).toContain('image/gif');
      await anonymous.get(`/t/o/${TOKEN}.gif`);

      const destination = 'https://example.org/jobs/42';
      const signature = signDestination(trackingSecret(), TOKEN, destination);
      const click = await anonymous.get(
        `/t/c/${TOKEN}?u=${encodeURIComponent(destination)}&s=${signature}`,
      );
      expect(click.status).toBe(302);
      expect(click.headers.location).toBe(destination);

      // A tampered destination is not an open redirect.
      const forged = await anonymous.get(
        `/t/c/${TOKEN}?u=${encodeURIComponent('https://evil.example')}&s=${signature}`,
      );
      expect(forged.status).toBe(400);

      // An unknown token still answers with a pixel and records nothing.
      expect((await anonymous.get('/t/o/unknown-token-0000000000.gif')).status).toBe(200);

      const stored = await getSystemPrisma().emailMessage.findUniqueOrThrow({ where: { id: message.id } });
      expect(stored.openCount).toBe(2);
      expect(stored.clickCount).toBe(1);
      expect(stored.openedAt).not.toBeNull();
      expect(stored.clickedAt).not.toBeNull();

      const listed = await http.get('/email/messages');
      const item = listed.body.data.items.find((row: { id: string }) => row.id === message.id);
      expect(item).toMatchObject({ tracked: true, openCount: 2, clickCount: 1 });
    });

    it('unsubscribes only on POST and then blocks sending to that address', async () => {
      await trackedMessage();
      const anonymous = new TestHttpClient(testApp.server, testApp.prefix);

      const page = await anonymous.get(`/t/u/${TOKEN}`);
      expect(page.status).toBe(200);
      expect(page.text).toContain('Pa');
      expect(page.text).toContain('@Example.test');
      expect(page.text).not.toContain('Pat.Candidate@');
      expect((await http.get('/email/opt-outs')).body.data.items).toHaveLength(0);

      expect((await anonymous.post(`/t/u/${TOKEN}`)).status).toBe(200);
      const optOuts = (await http.get('/email/opt-outs')).body.data.items;
      expect(optOuts).toHaveLength(1);
      expect(optOuts[0]).toMatchObject({ email: 'pat.candidate@example.test', source: 'UNSUBSCRIBE' });

      const send = await http.post('/email/send', {
        body: { to: ['pat.candidate@example.test'], subject: 'Again', body: 'Hello again' },
      });
      expect(send.status).toBe(422);
      expect(send.body.details.fieldErrors.to).toBeDefined();

      expect((await http.delete(`/email/opt-outs/${optOuts[0].id}`)).status).toBe(200);
      const retry = await http.post('/email/send', {
        body: { to: ['pat.candidate@example.test'], subject: 'Again', body: 'Hello again' },
      });
      expect(retry.status).toBe(201);
    });

    it('records hard bounces from the webhook and refuses a bad secret', async () => {
      const message = await trackedMessage();
      const anonymous = new TestHttpClient(testApp.server, testApp.prefix);
      const body = { messageId: `provider-${TOKEN}`, email: 'pat.candidate@example.test', type: 'hard' };

      expect(
        (await anonymous.post('/email/webhooks/bounce', { body, headers: { 'x-webhook-secret': 'wrong-secret-value' } }))
          .status,
      ).toBe(403);

      const accepted = await anonymous.post('/email/webhooks/bounce', {
        body,
        headers: { 'x-webhook-secret': WEBHOOK_SECRET },
      });
      expect(accepted.status).toBe(200);
      expect(accepted.body).toEqual({ data: { matched: true } });

      const stored = await getSystemPrisma().emailMessage.findUniqueOrThrow({ where: { id: message.id } });
      expect(stored.status).toBe('BOUNCED');
      expect(stored.bouncedAt).not.toBeNull();
      const optOuts = (await http.get('/email/opt-outs?source=BOUNCE')).body.data.items;
      expect(optOuts).toHaveLength(1);
    });

    it('keeps opt-outs per workspace', async () => {
      const other = await createTenantScenario();
      await trackedMessage(other.tenant.id, 'tok_otherworkspace_0000000');
      const anonymous = new TestHttpClient(testApp.server, testApp.prefix);
      await anonymous.post('/t/u/tok_otherworkspace_0000000');

      expect((await http.get('/email/opt-outs')).body.data.items).toHaveLength(0);
      const foreign = await getSystemPrisma().emailOptOut.findFirstOrThrow({ where: { tenantId: other.tenant.id } });
      expect((await http.delete(`/email/opt-outs/${foreign.id}`)).status).toBe(404);

      // The same address can still be emailed from this workspace.
      const send = await http.post('/email/send', {
        body: { to: ['pat.candidate@example.test'], subject: 'Hi', body: 'Hello' },
      });
      expect(send.status).toBe(201);
    });

    it('lets a manual suppression be added but only removed by an admin', async () => {
      await signInAs(scenario.recruiter.email);
      const added = await http.post('/email/opt-outs', { body: { email: 'Someone@Example.test', reason: 'Asked by phone' } });
      expect(added.status).toBe(201);
      expect(added.body.data).toEqual({ added: 1 });
      const [row] = (await http.get('/email/opt-outs')).body.data.items;
      expect(row.email).toBe('someone@example.test');
      expect((await http.delete(`/email/opt-outs/${row.id}`)).status).toBe(403);
    });
  });
});
