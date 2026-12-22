import { UsageService } from '@/modules/entitlements/usage.service';

import {
  createJob,
  createTenantScenario,
  createUser,
  subscribeTenant,
  TEST_PASSWORD,
  type TenantScenario,
} from './factories';
import { disconnectTestDatabases, getSystemPrisma, resetDatabase } from './utils/db';
import { createTestApp, type TestApp } from './utils/test-app';
import { TestHttpClient } from './utils/test-http';

/**
 * Phase 5 / Module 1: plans, entitlements and usage metering.
 *
 * Each scenario puts a workspace on a plan with `subscribeTenant`. Workspaces
 * without a subscription (every other suite's fixtures) are unmanaged and
 * unlimited, which this suite also asserts.
 */
describe('Entitlements (e2e)', () => {
  let testApp: TestApp;
  let http: TestHttpClient;
  let alpha: TenantScenario;
  let beta: TenantScenario;

  beforeAll(async () => {
    testApp = await createTestApp();
  });

  beforeEach(async () => {
    await resetDatabase();
    alpha = await createTenantScenario({ name: 'Alpha Plans' });
    beta = await createTenantScenario({ name: 'Beta Plans' });
    http = new TestHttpClient(testApp.server, testApp.prefix);
  });

  afterAll(async () => {
    await testApp.close();
    await disconnectTestDatabases();
  });

  const invite = (email: string) => ({
    email,
    firstName: 'New',
    lastName: 'Seat',
    roleIds: [alpha.roles.get('RECRUITER') as string],
    sendInvite: false,
  });

  async function superAdmin(): Promise<TestHttpClient> {
    const platform = await createTenantScenario({ name: 'Platform', isPlatform: true });
    const staff = await createUser({
      tenantId: platform.tenant.id,
      email: `staff-${Date.now()}@example.test`,
      roleKey: 'TENANT_ADMIN',
      isSuperAdmin: true,
    });
    const client = new TestHttpClient(testApp.server, testApp.prefix);
    await client.login(staff.email, TEST_PASSWORD);
    return client;
  }

  describe('public catalogue', () => {
    it('lists the public plans with INR and USD, monthly and annual (two months free)', async () => {
      const response = await http.get('/plans');
      expect(response.status).toBe(200);
      const plans = response.body.data.plans as {
        code: string;
        prices: { currency: string; interval: string; baseMinor: number; seatMinor: number }[];
        limits: Record<string, number | null>;
      }[];
      expect(plans.map((plan) => plan.code)).toEqual(['STARTER', 'GROWTH', 'PRO']);
      for (const plan of plans) {
        expect(plan.prices).toHaveLength(4);
        for (const currency of ['INR', 'USD']) {
          const monthly = plan.prices.find((price) => price.currency === currency && price.interval === 'month');
          const annual = plan.prices.find((price) => price.currency === currency && price.interval === 'year');
          expect(annual!.baseMinor).toBe(Math.round((monthly!.baseMinor * 10) / 100) * 100);
        }
        // Provider ids never leave the API.
        expect(JSON.stringify(plan)).not.toMatch(/stripePriceId|razorpayPlanId/);
      }
      expect(response.body.data.addOns.length).toBeGreaterThan(0);

      const inr = await http.get('/plans?currency=INR');
      expect((inr.body.data.plans[0].prices as { currency: string }[]).every((price) => price.currency === 'INR')).toBe(true);
    });
  });

  describe('workspace view', () => {
    it('treats a workspace without a subscription as unmanaged and unlimited', async () => {
      await http.login(alpha.admin.email, TEST_PASSWORD);
      const response = await http.get('/entitlements');
      expect(response.status).toBe(200);
      expect(response.body.data).toMatchObject({ managed: false, access: 'full' });
      expect(response.body.data.limits.seats.limit).toBeNull();
      expect(response.body.data.features.reportBuilder).toBe(true);
    });

    it('reports plan, features and live usage for a managed workspace', async () => {
      await subscribeTenant(alpha.tenant.id, 'STARTER');
      await http.login(alpha.viewer.email, TEST_PASSWORD);
      const response = await http.get('/entitlements');
      expect(response.body.data).toMatchObject({ managed: true, planCode: 'STARTER', planVersion: 1, access: 'full' });
      expect(response.body.data.limits.seats).toMatchObject({ limit: 5, usage: 3, percent: 60 });
      expect(response.body.data.features).toMatchObject({ reportBuilder: false, customFields: true });
    });
  });

  describe('features', () => {
    it('answers 402 FEATURE_NOT_IN_PLAN with the cheapest plan that has it, before validation', async () => {
      await subscribeTenant(alpha.tenant.id, 'STARTER');
      await http.login(alpha.admin.email, TEST_PASSWORD);

      const blocked = await http.post('/deals', { body: {} });
      expect(blocked.status).toBe(402);
      expect(blocked.body.code).toBe('FEATURE_NOT_IN_PLAN');
      expect(blocked.body.nextAction).toBe('UPGRADE_PLAN');
      expect(blocked.body.details).toMatchObject({ reason: 'feature', key: 'deals', upgradeTo: { code: 'GROWTH' } });

      // Reads are never gated: the list still answers.
      expect((await http.get('/deals')).status).toBe(200);
      expect((await http.get('/saved-reports')).status).toBe(200);
    });

    it('lets a plan with the feature through to validation', async () => {
      await subscribeTenant(alpha.tenant.id, 'GROWTH');
      await http.login(alpha.admin.email, TEST_PASSWORD);
      expect((await http.post('/deals', { body: {} })).status).toBe(422);
      // Commissions are Pro only.
      const commissions = await http.put('/placements/any-id/commissions', { body: {} });
      expect(commissions.status).toBe(402);
      expect(commissions.body.details.upgradeTo).toMatchObject({ code: 'PRO' });
    });
  });

  describe('limits', () => {
    it('blocks the seat over the limit with 402 PLAN_LIMIT_REACHED and the numbers', async () => {
      await subscribeTenant(alpha.tenant.id, 'STARTER');
      await http.login(alpha.admin.email, TEST_PASSWORD);

      expect((await http.post('/users/invite', { body: invite('four@example.test') })).status).toBe(201);
      expect((await http.post('/users/invite', { body: invite('five@example.test') })).status).toBe(201);
      const blocked = await http.post('/users/invite', { body: invite('six@example.test') });
      expect(blocked.status).toBe(402);
      expect(blocked.body.code).toBe('PLAN_LIMIT_REACHED');
      expect(blocked.body.details).toEqual({
        reason: 'limit',
        key: 'seats',
        limit: 5,
        usage: 5,
        upgradeTo: { code: 'GROWTH', name: 'Growth' },
      });
      expect(blocked.body.message).toMatch(/limit of 5 users/);
    });

    it('counts only open and on-hold jobs against activeJobs', async () => {
      await subscribeTenant(alpha.tenant.id, 'STARTER');
      for (let index = 0; index < 10; index += 1) {
        await createJob(alpha.tenant.id, { status: 'OPEN', title: `Open ${index}` });
      }
      const draft = await createJob(alpha.tenant.id, { status: 'DRAFT', title: 'Draft' });
      await http.login(alpha.admin.email, TEST_PASSWORD);

      const blocked = await http.post(`/jobs/${draft.id}/status`, { body: { status: 'OPEN' } });
      expect(blocked.status).toBe(402);
      expect(blocked.body.details).toMatchObject({ key: 'activeJobs', limit: 10, usage: 10 });
      // Reads still work at the limit.
      expect((await http.get('/jobs?pageSize=50')).status).toBe(200);
    });

    it('never applies one workspace’s usage to another', async () => {
      await subscribeTenant(alpha.tenant.id, 'STARTER');
      await subscribeTenant(beta.tenant.id, 'STARTER');
      for (let index = 0; index < 10; index += 1) {
        await createJob(alpha.tenant.id, { status: 'OPEN', title: `Alpha ${index}` });
      }
      const betaDraft = await createJob(beta.tenant.id, { status: 'DRAFT', title: 'Beta draft' });
      await http.login(beta.admin.email, TEST_PASSWORD);
      expect((await http.post(`/jobs/${betaDraft.id}/status`, { body: { status: 'OPEN' } })).status).toBe(201);
      const view = await http.get('/entitlements');
      expect(view.body.data.limits.activeJobs.usage).toBe(1);
    });
  });

  describe('read-only workspaces', () => {
    it('keeps reads, exports and the profile working after the trial ends, and blocks other writes', async () => {
      await subscribeTenant(alpha.tenant.id, 'GROWTH', {
        status: 'TRIALING',
        trialEndsAt: new Date(Date.now() - 60_000),
        currentPeriodEnd: null,
      });
      await http.login(alpha.admin.email, TEST_PASSWORD);

      const view = await http.get('/entitlements');
      expect(view.body.data).toMatchObject({ access: 'read_only' });
      expect(view.body.data.accessReason).toMatch(/trial has ended/i);

      const write = await http.post('/candidates', { body: { firstName: 'Blocked', lastName: 'Write' } });
      expect(write.status).toBe(402);
      expect(write.body.code).toBe('WORKSPACE_READ_ONLY');

      expect((await http.get('/candidates')).status).toBe(200);
      expect((await http.patch('/users/me', { body: { firstName: 'Still' } })).status).toBe(200);
      const exported = await http.post('/exports', {
        body: { source: 'standard', reportKey: 'submissions', params: {}, format: 'csv' },
      });
      expect(exported.status).not.toBe(402);
    });

    it('never answers 402 on any GET route, for a read-only Starter workspace at every limit', async () => {
      // Starter, trial over, and a limit of 0 on everything: the harshest state a
      // workspace can be in. Every read must still work (docs/PHASE-5-PLAN.md §2.1).
      await subscribeTenant(alpha.tenant.id, 'STARTER', {
        status: 'TRIALING',
        trialEndsAt: new Date(Date.now() - 60_000),
        currentPeriodEnd: null,
      });
      const prisma = getSystemPrisma();
      for (const key of ['seats', 'activeJobs', 'candidates', 'storageGb', 'aiParsesPerMonth', 'emailsPerDay']) {
        await prisma.tenantEntitlementOverride.create({
          data: { tenantId: alpha.tenant.id, kind: 'limit', key, value: 0, reason: 'route walk' },
        });
      }
      await http.login(alpha.admin.email, TEST_PASSWORD);

      type Layer = { route?: { path: string; methods: Record<string, boolean> } };
      const instance = testApp.app.getHttpAdapter().getInstance() as {
        router?: { stack: Layer[] };
        _router?: { stack: Layer[] };
      };
      const stack = (instance.router ?? instance._router)?.stack ?? [];
      const prefix = `/${testApp.prefix}`;
      const paths = [
        ...new Set(
          stack
            .filter((layer) => layer.route?.methods.get && layer.route.path.startsWith(prefix))
            .map((layer) => (layer.route as { path: string }).path.slice(prefix.length)),
        ),
      ];
      expect(paths.length).toBeGreaterThan(100);

      const offenders: string[] = [];
      for (const path of paths) {
        // Params get an id that exists nowhere: the answer is 400/404, never 402.
        const concrete = path.replace(/:[A-Za-z]+/g, 'clnotarealid000000000000');
        const response = await http.get(concrete);
        if (response.status === 402) offenders.push(`${path} → ${response.body.code}`);
      }
      expect(offenders).toEqual([]);
    });

    it('goes read-only once a past-due workspace is beyond the grace period', async () => {
      await subscribeTenant(alpha.tenant.id, 'GROWTH', {
        status: 'PAST_DUE',
        currentPeriodEnd: new Date(Date.now() - 8 * 86_400_000),
      });
      await http.login(alpha.admin.email, TEST_PASSWORD);
      expect((await http.get('/entitlements')).body.data.access).toBe('read_only');

      await subscribeTenant(beta.tenant.id, 'GROWTH', {
        status: 'PAST_DUE',
        currentPeriodEnd: new Date(Date.now() - 2 * 86_400_000),
      });
      http.clearCookies();
      await http.login(beta.admin.email, TEST_PASSWORD);
      expect((await http.get('/entitlements')).body.data.access).toBe('full');
    });
  });

  describe('super admin overrides', () => {
    it('raises a limit with a reason, audits it in the workspace, and revoking restores the plan', async () => {
      await subscribeTenant(alpha.tenant.id, 'STARTER');
      await createUser({ tenantId: alpha.tenant.id, roleKey: 'RECRUITER' });
      await createUser({ tenantId: alpha.tenant.id, roleKey: 'RECRUITER' });
      const staff = await superAdmin();

      const granted = await staff.post(`/admin/tenants/${alpha.tenant.id}/overrides`, {
        body: { kind: 'limit', key: 'seats', value: 6, expiresAt: null, reason: 'Pilot for an extra recruiter' },
      });
      expect(granted.status).toBe(201);
      expect(granted.body.data).toMatchObject({ kind: 'limit', key: 'seats', value: 6, active: true });

      await http.login(alpha.admin.email, TEST_PASSWORD);
      expect((await http.post('/users/invite', { body: invite('sixth@example.test') })).status).toBe(201);
      expect((await http.post('/users/invite', { body: invite('seventh@example.test') })).status).toBe(402);

      const audit = await getSystemPrisma().auditLog.findFirst({
        where: { tenantId: alpha.tenant.id, entity: 'TenantEntitlementOverride' },
      });
      expect(audit?.description).toMatch(/Pilot for an extra recruiter/);

      const revoked = await staff.delete(`/admin/tenants/${alpha.tenant.id}/overrides/${granted.body.data.id}`);
      expect(revoked.status).toBe(200);
      const view = await http.get('/entitlements');
      expect(view.body.data.limits.seats.limit).toBe(5);
    });

    it('extends a trial that has ended, which lifts read-only', async () => {
      await subscribeTenant(alpha.tenant.id, 'GROWTH', {
        status: 'TRIALING',
        trialEndsAt: new Date(Date.now() - 86_400_000),
        currentPeriodEnd: null,
      });
      const staff = await superAdmin();
      const granted = await staff.post(`/admin/tenants/${alpha.tenant.id}/overrides`, {
        body: { kind: 'trial', key: 'trial', value: 7, expiresAt: null, reason: 'Procurement delay' },
      });
      expect(granted.status).toBe(201);
      await http.login(alpha.admin.email, TEST_PASSWORD);
      expect((await http.get('/entitlements')).body.data.access).toBe('full');
    });

    it('is super-admin only, and 404s for an unknown workspace', async () => {
      await http.login(alpha.admin.email, TEST_PASSWORD);
      expect((await http.get(`/admin/tenants/${alpha.tenant.id}/overrides`)).status).toBe(403);
      expect((await http.get(`/admin/tenants/${beta.tenant.id}/entitlements`)).status).toBe(403);
      const staff = await superAdmin();
      expect((await staff.get('/admin/tenants/does-not-exist/overrides')).status).toBe(404);
      const invalid = await staff.post(`/admin/tenants/${alpha.tenant.id}/overrides`, {
        body: { kind: 'limit', key: 'noSuchLimit', value: 1, expiresAt: null, reason: 'x' },
      });
      expect(invalid.status).toBe(422);
    });
  });

  describe('usage metering', () => {
    it('is idempotent per key and warns billing admins once at 80 % and 100 %', async () => {
      await subscribeTenant(alpha.tenant.id, 'STARTER');
      const usage = testApp.app.get(UsageService);

      // Starter: 100 AI parses a month.
      expect(await usage.record({ tenantId: alpha.tenant.id, key: 'aiParsesPerMonth', quantity: 79, idempotencyKey: 'batch-1' })).toBe(true);
      expect(await usage.record({ tenantId: alpha.tenant.id, key: 'aiParsesPerMonth', quantity: 79, idempotencyKey: 'batch-1' })).toBe(false);
      await usage.record({ tenantId: alpha.tenant.id, key: 'aiParsesPerMonth', quantity: 1, idempotencyKey: 'one-more' });
      await usage.record({ tenantId: alpha.tenant.id, key: 'aiParsesPerMonth', quantity: 5, idempotencyKey: 'and-more' });

      const prisma = getSystemPrisma();
      const counter = await prisma.usageCounter.findFirst({ where: { tenantId: alpha.tenant.id, key: 'aiParsesPerMonth' } });
      expect(counter?.quantity).toBe(85);
      const alerts = await prisma.usageAlert.findMany({ where: { tenantId: alpha.tenant.id } });
      expect(alerts.map((alert) => alert.threshold)).toEqual([80]);

      await usage.record({ tenantId: alpha.tenant.id, key: 'aiParsesPerMonth', quantity: 20, idempotencyKey: 'over' });
      const after = await prisma.usageAlert.findMany({ where: { tenantId: alpha.tenant.id }, orderBy: { threshold: 'asc' } });
      expect(after.map((alert) => alert.threshold)).toEqual([80, 100]);

      // The admin (billing:manage) is told in-app; the viewer is not.
      const notes = await prisma.notification.findMany({ where: { tenantId: alpha.tenant.id }, orderBy: { createdAt: 'asc' } });
      expect(notes.every((note) => note.userId === alpha.admin.id)).toBe(true);
      expect(notes.map((note) => note.type)).toEqual(['usage.warning', 'usage.limit_reached']);
      expect(await prisma.usageEvent.count({ where: { tenantId: beta.tenant.id } })).toBe(0);

      await http.login(alpha.admin.email, TEST_PASSWORD);
      const history = await http.get('/entitlements/usage-history?key=aiParsesPerMonth&months=3');
      expect(history.body.data.points.at(-1)).toMatchObject({ quantity: 105 });
    });
  });
});
