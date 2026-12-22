import { FeatureFlagService } from '@/modules/platform/feature-flags.service';
import { MaintenanceService } from '@/modules/platform/maintenance.service';

import { createCandidate, createTenantScenario, createUser, subscribeTenant, TEST_PASSWORD, type TenantScenario } from './factories';
import { disconnectTestDatabases, getSystemPrisma, resetDatabase } from './utils/db';
import { platformLogin, platformSession, type PlatformSession } from './utils/platform-session';
import { createTestApp, type TestApp } from './utils/test-app';
import { TestHttpClient } from './utils/test-http';

const DAY = 86_400_000;

/**
 * Phase 5 / Module 5: the super admin console. A console session only comes
 * from the platform sign-in (super admin of the platform workspace, 2FA
 * mandatory); a normal session of the same person cannot reach it or act in
 * another workspace. Then the directory and its actions, SaaS metrics, feature
 * flags, queues, deliverability, maintenance mode, announcements and the
 * platform audit log.
 */
describe('Super admin console (e2e)', () => {
  let testApp: TestApp;
  let alpha: TenantScenario;
  let beta: TenantScenario;
  let staff: PlatformSession;

  const client = () => new TestHttpClient(testApp.server, testApp.prefix);
  async function signedIn(email: string): Promise<TestHttpClient> {
    const http = client();
    expect((await http.login(email, TEST_PASSWORD)).status).toBe(200);
    return http;
  }

  beforeAll(async () => {
    testApp = await createTestApp();
  });

  beforeEach(async () => {
    await resetDatabase();
    testApp.app.get(FeatureFlagService).invalidate();
    testApp.app.get(MaintenanceService).invalidate();
    alpha = await createTenantScenario({ name: 'Alpha Console' });
    beta = await createTenantScenario({ name: 'Beta Console' });
    await subscribeTenant(alpha.tenant.id, 'GROWTH', { status: 'ACTIVE', seats: 3 });
    await subscribeTenant(beta.tenant.id, 'STARTER', {
      status: 'TRIALING',
      trialEndsAt: new Date(Date.now() + 5 * DAY),
      currentPeriodStart: null,
      currentPeriodEnd: null,
    });
    await createCandidate(alpha.tenant.id);
    staff = await platformSession(testApp.server, testApp.prefix);
  });

  afterAll(async () => {
    await testApp.close();
    await disconnectTestDatabases();
  });

  describe('platform sign-in', () => {
    it('only admits super admins of the platform workspace, and only with 2FA', async () => {
      // Not a super admin: the platform sign-in does not know this person.
      const tenantAdmin = await client().post('/auth/admin/login', { body: { email: alpha.admin.email, password: TEST_PASSWORD } });
      expect(tenantAdmin.status).toBe(401);

      // A super admin outside the platform workspace is not staff.
      const stray = await createUser({ tenantId: alpha.tenant.id, email: 'stray-admin@example.test', roleKey: 'TENANT_ADMIN', isSuperAdmin: true });
      expect((await client().post('/auth/admin/login', { body: { email: stray.email, password: TEST_PASSWORD } })).status).toBe(401);

      // Platform staff without 2FA are told to enrol first.
      const platformTenantId = staff.staff.tenantId;
      const noTwoFactor = await createUser({ tenantId: platformTenantId, email: 'new-staff@example.test', roleKey: 'TENANT_ADMIN', isSuperAdmin: true });
      const refused = await client().post('/auth/admin/login', { body: { email: noTwoFactor.email, password: TEST_PASSWORD } });
      expect(refused.status).toBe(403);
      expect(refused.body.message).toMatch(/two-factor/i);

      // With 2FA: a challenge, never a session, until the code.
      const http = client();
      const challenge = await http.post('/auth/admin/login', { body: { email: staff.staff.email, password: TEST_PASSWORD } });
      expect(challenge.status).toBe(200);
      expect(challenge.body.data).toMatchObject({ twoFactorRequired: true });
      expect(http.accessToken).toBeUndefined();
      const wrongPassword = await client().post('/auth/admin/login', { body: { email: staff.staff.email, password: 'nope-nope-nope' } });
      expect(wrongPassword.status).toBe(401);
    });

    it('keeps a normal session of a super admin out of the console and out of other workspaces', async () => {
      // A super admin of the platform workspace, signed in the normal way.
      const colleague = await createUser({ tenantId: staff.staff.tenantId, email: 'colleague@example.test', roleKey: 'TENANT_ADMIN', isSuperAdmin: true });
      const normal = await signedIn(colleague.email);
      expect(normal.accessToken).toBeDefined();
      const denied = await normal.get('/admin/tenants');
      expect(denied.status).toBe(403);
      expect(denied.body.code).toBe('PLATFORM_SESSION_REQUIRED');
      expect(denied.body.nextAction).toBe('PLATFORM_LOGIN');

      const impersonate = await normal.get('/candidates', { headers: { 'x-tenant-id': alpha.tenant.id } });
      expect(impersonate.status).toBe(403);
      expect(impersonate.body.code).toBe('PLATFORM_SESSION_REQUIRED');

      // The platform session reaches both.
      expect((await staff.http.get('/admin/tenants')).status).toBe(200);
      const inAlpha = await staff.http.get('/candidates', { headers: { 'x-tenant-id': alpha.tenant.id } });
      expect(inAlpha.status).toBe(200);
      expect(inAlpha.body.data.items).toHaveLength(1);
    });

    it('refuses every console route to tenant admins', async () => {
      const admin = await signedIn(alpha.admin.email);
      for (const path of ['/admin/tenants', '/admin/metrics', '/admin/flags', '/admin/queues', '/admin/audit', '/admin/maintenance', '/admin/announcements', '/admin/deliverability']) {
        expect((await admin.get(path)).status).toBe(403);
      }
    });
  });

  describe('tenant directory', () => {
    it('lists customer workspaces with plan and status, searchable, without the platform workspace', async () => {
      await staff.http.post('/admin/metrics/refresh');
      const list = await staff.http.get('/admin/tenants?sort=name');
      expect(list.status).toBe(200);
      const items = list.body.data.items as Array<{ id: string; name: string; planCode: string; status: string; mrrUsdCents: number; healthScore: number | null }>;
      expect(items.map((item) => item.name)).toEqual(['Alpha Console', 'Beta Console']);
      expect(items[0]).toMatchObject({ planCode: 'GROWTH', subscriptionStatus: 'ACTIVE' });
      expect(items[0]!.mrrUsdCents).toBeGreaterThan(0);
      expect(items[0]!.healthScore).not.toBeNull();
      expect(items[1]).toMatchObject({ planCode: 'STARTER', subscriptionStatus: 'TRIALING', mrrUsdCents: 0 });

      const search = await staff.http.get('/admin/tenants?q=beta');
      expect(search.body.data.items.map((item: { id: string }) => item.id)).toEqual([beta.tenant.id]);
      const byEmail = await staff.http.get(`/admin/tenants?q=${encodeURIComponent(alpha.admin.email)}`);
      expect(byEmail.body.data.items.map((item: { id: string }) => item.id)).toEqual([alpha.tenant.id]);
    });

    it('shows one workspace in detail, and 404s or refuses what is not a customer workspace', async () => {
      const detail = await staff.http.get(`/admin/tenants/${alpha.tenant.id}`);
      expect(detail.status).toBe(200);
      expect(detail.body.data).toMatchObject({
        id: alpha.tenant.id,
        subscription: { status: 'ACTIVE', planCode: 'GROWTH', seats: 3 },
        counts: { candidates: 1 },
      });
      expect(detail.body.data.usage.candidates).toMatchObject({ used: 1 });
      expect(detail.body.data.admins.map((admin: { email: string }) => admin.email)).toContain(alpha.admin.email);
      expect(detail.body.data.health.factors).toHaveProperty('adoption');

      expect((await staff.http.get('/admin/tenants/does-not-exist')).status).toBe(404);
      expect((await staff.http.get(`/admin/tenants/${staff.staff.tenantId}`)).status).toBe(403);
    });

    it('suspends and restores a workspace, audited in that workspace', async () => {
      const member = await signedIn(alpha.recruiter.email);
      const suspended = await staff.http.post(`/admin/tenants/${alpha.tenant.id}/suspend`, { body: { reason: 'Abuse report #42' } });
      expect(suspended.status).toBe(200);
      expect(suspended.body.data).toMatchObject({ status: 'SUSPENDED', suspendedReason: 'platform: Abuse report #42' });
      expect((await staff.http.post(`/admin/tenants/${alpha.tenant.id}/suspend`, { body: { reason: 'Again' } })).status).toBe(409);

      // Members are locked out on their next request.
      const locked = await member.get('/candidates');
      expect(locked.status).toBe(402);
      expect(locked.body.code).toBe('TENANT_SUSPENDED');
      expect((await client().login(alpha.admin.email, TEST_PASSWORD)).status).toBe(402);

      const restored = await staff.http.post(`/admin/tenants/${alpha.tenant.id}/unsuspend`);
      expect(restored.status).toBe(200);
      expect(restored.body.data).toMatchObject({ status: 'ACTIVE', suspendedReason: null });
      expect((await signedIn(alpha.admin.email)).accessToken).toBeDefined();

      const audit = await getSystemPrisma().auditLog.findMany({ where: { tenantId: alpha.tenant.id, entity: 'Tenant' }, orderBy: { createdAt: 'asc' } });
      expect(audit.map((row) => row.description)).toEqual([
        'Suspended by platform staff: Abuse report #42',
        'Suspension lifted by platform staff',
      ]);
      expect(audit[0]!.actorEmail).toBe(staff.staff.email);
    });

    it('extends a trial and keeps internal notes', async () => {
      const before = await getSystemPrisma().subscription.findUniqueOrThrow({ where: { tenantId: beta.tenant.id } });
      const extended = await staff.http.post(`/admin/tenants/${beta.tenant.id}/extend-trial`, { body: { days: 14 } });
      expect(extended.status).toBe(200);
      const after = await getSystemPrisma().subscription.findUniqueOrThrow({ where: { tenantId: beta.tenant.id } });
      expect(after.trialEndsAt!.getTime() - before.trialEndsAt!.getTime()).toBe(14 * DAY);
      expect((await getSystemPrisma().tenant.findUniqueOrThrow({ where: { id: beta.tenant.id } })).trialEndsAt?.getTime()).toBe(after.trialEndsAt!.getTime());
      // Only trials can be extended; the day count is bounded.
      expect((await staff.http.post(`/admin/tenants/${alpha.tenant.id}/extend-trial`, { body: { days: 7 } })).status).toBe(409);
      expect((await staff.http.post(`/admin/tenants/${beta.tenant.id}/extend-trial`, { body: { days: 365 } })).status).toBe(422);

      const note = await staff.http.post(`/admin/tenants/${beta.tenant.id}/notes`, { body: { body: 'Asked for a longer evaluation on the sales call.' } });
      expect(note.status).toBe(201);
      expect(note.body.data.authorEmail).toBe(staff.staff.email);
      const detail = await staff.http.get(`/admin/tenants/${beta.tenant.id}`);
      expect(detail.body.data.notes.map((item: { body: string }) => item.body)).toEqual(['Asked for a longer evaluation on the sales call.']);
      // Notes are platform-side only: nothing about them lands in the workspace.
      expect(await getSystemPrisma().auditLog.count({ where: { tenantId: beta.tenant.id, description: { contains: 'evaluation' } } })).toBe(0);
    });
  });

  describe('SaaS metrics', () => {
    it('snapshots every customer workspace and reports MRR, ARR and counts', async () => {
      const refresh = await staff.http.post('/admin/metrics/refresh');
      expect(refresh.status).toBe(200);
      expect(refresh.body.data.tenants).toBe(2);

      const metrics = await staff.http.get('/admin/metrics');
      expect(metrics.status).toBe(200);
      const summary = metrics.body.data;
      expect(summary.months).toHaveLength(12);
      expect(summary.current.payingTenants).toBe(1);
      expect(summary.current.trialingTenants).toBe(1);
      expect(summary.current.mrrUsdCents).toBeGreaterThan(0);
      expect(summary.current.arrUsdCents).toBe(summary.current.mrrUsdCents * 12);
      expect(summary.months[11].newUsdCents).toBe(summary.current.mrrUsdCents);
      expect(summary.computedAt).not.toBeNull();

      // Idempotent: a second run updates the same month's rows.
      await staff.http.post('/admin/metrics/refresh');
      expect(await getSystemPrisma().platformMetricSnapshot.count()).toBe(2);
    });
  });

  describe('feature flags', () => {
    it('resolves flags per workspace: allow, deny, plans and rollout', async () => {
      const created = await staff.http.post('/admin/flags', {
        body: { key: 'new-pipeline', description: 'Kanban v2', enabled: false, tenantAllow: [beta.tenant.id] },
      });
      expect(created.status).toBe(201);
      expect(created.body.data).toMatchObject({ key: 'new-pipeline', enabledTenants: 1 });
      expect((await staff.http.post('/admin/flags', { body: { key: 'new-pipeline' } })).status).toBe(409);
      expect((await staff.http.post('/admin/flags', { body: { key: 'Bad Key!' } })).status).toBe(422);

      const alphaMember = await signedIn(alpha.recruiter.email);
      const betaMember = await signedIn(beta.recruiter.email);
      expect((await alphaMember.get('/features')).body.data).toEqual({ 'new-pipeline': false });
      expect((await betaMember.get('/features')).body.data).toEqual({ 'new-pipeline': true });

      // On for Growth at 100%, but Alpha is denied.
      const updated = await staff.http.patch('/admin/flags/new-pipeline', {
        body: { enabled: true, rolloutPercent: 100, plans: ['GROWTH'], tenantAllow: [], tenantDeny: [alpha.tenant.id] },
      });
      expect(updated.status).toBe(200);
      expect(updated.body.data.enabledTenants).toBe(0);
      expect((await alphaMember.get('/features')).body.data['new-pipeline']).toBe(false);
      expect((await betaMember.get('/features')).body.data['new-pipeline']).toBe(false);

      await staff.http.patch('/admin/flags/new-pipeline', { body: { tenantDeny: [] } });
      expect((await alphaMember.get('/features')).body.data['new-pipeline']).toBe(true);

      expect((await staff.http.delete('/admin/flags/new-pipeline')).status).toBe(200);
      expect((await alphaMember.get('/features')).body.data).toEqual({});
      expect((await staff.http.patch('/admin/flags/new-pipeline', { body: { enabled: true } })).status).toBe(404);
    });
  });

  describe('queues and deliverability', () => {
    it('lists every queue, never returns job payloads, and 404s an unknown queue', async () => {
      const queues = await staff.http.get('/admin/queues');
      expect(queues.status).toBe(200);
      const names = (queues.body.data as Array<{ name: string }>).map((queue) => queue.name);
      expect(names).toEqual(expect.arrayContaining(['email', 'billing', 'compliance', 'platform']));

      const jobs = await staff.http.get('/admin/queues/email/jobs?state=completed');
      expect(jobs.status).toBe(200);
      for (const job of jobs.body.data as Array<Record<string, unknown>>) expect(job).not.toHaveProperty('data');

      expect((await staff.http.get('/admin/queues/no-such-queue/jobs')).status).toBe(404);
      expect((await staff.http.post('/admin/queues/email/jobs/missing/retry')).status).toBe(404);
    });

    it('reports outbound email by day and by workspace', async () => {
      const db = getSystemPrisma();
      const base = { fromAddress: 'team@alpha.test', subject: 'Hello', toAddresses: ['c@example.test'] };
      await db.emailMessage.createMany({
        data: [
          { ...base, tenantId: alpha.tenant.id, status: 'SENT' },
          { ...base, tenantId: alpha.tenant.id, status: 'DELIVERED' },
          { ...base, tenantId: alpha.tenant.id, status: 'BOUNCED' },
          { ...base, tenantId: beta.tenant.id, status: 'FAILED' },
        ],
      });
      const report = await staff.http.get('/admin/deliverability?days=7');
      expect(report.status).toBe(200);
      expect(report.body.data.totals).toMatchObject({ sent: 3, bounced: 1, failed: 1 });
      expect(report.body.data.bounceRate).toBeCloseTo(1 / 3, 3);
      expect(report.body.data.topTenants[0]).toMatchObject({ tenantId: alpha.tenant.id, tenantName: 'Alpha Console', sent: 3, bounced: 1 });
    });
  });

  describe('maintenance mode', () => {
    afterEach(async () => {
      await testApp.app.get(MaintenanceService).set({ mode: 'off', message: '' });
    });

    it('read-only refuses writes, full refuses everything, staff and sign-in keep working', async () => {
      const member = await signedIn(alpha.recruiter.email);

      const readOnly = await staff.http.put('/admin/maintenance', { body: { mode: 'read_only', message: 'Database upgrade' } });
      expect(readOnly.status).toBe(200);
      expect((await client().get('/status')).body.data.maintenance).toMatchObject({ mode: 'read_only', message: 'Database upgrade' });
      expect((await member.get('/candidates')).status).toBe(200);
      const write = await member.post('/candidates', { body: { firstName: 'Paused', lastName: 'Write' } });
      expect(write.status).toBe(503);
      expect(write.body.code).toBe('MAINTENANCE');
      expect(write.body.details).toMatchObject({ mode: 'read_only' });

      await staff.http.put('/admin/maintenance', { body: { mode: 'full', message: '' } });
      expect((await member.get('/candidates')).status).toBe(503);
      expect((await member.get('/auth/session')).status).toBe(200);
      expect((await client().login(beta.admin.email, TEST_PASSWORD)).status).toBe(200);
      expect((await client().get('/health')).status).not.toBe(503);
      // Platform staff are never blocked: they run the maintenance.
      expect((await staff.http.get('/admin/tenants')).status).toBe(200);
      expect((await staff.http.get('/candidates', { headers: { 'x-tenant-id': alpha.tenant.id } })).status).toBe(200);

      await staff.http.put('/admin/maintenance', { body: { mode: 'off' } });
      expect((await member.post('/candidates', { body: { firstName: 'Back', lastName: 'Again' } })).status).toBe(201);
    });

    it('ends a maintenance window on its own once `until` has passed', async () => {
      await testApp.app.get(MaintenanceService).set({ mode: 'full', message: '', until: new Date(Date.now() - 1000) });
      expect((await client().get('/status')).body.data.maintenance.mode).toBe('off');
    });
  });

  describe('announcements', () => {
    it('targets announcements by workspace and permission, and lets members dismiss them', async () => {
      const everyone = await staff.http.post('/admin/announcements', { body: { title: 'New reports', body: 'Saved reports are here.', tenantIds: [alpha.tenant.id] } });
      expect(everyone.status).toBe(201);
      const billing = await staff.http.post('/admin/announcements', {
        body: { title: 'Price change', body: 'Plans change on 1 Feb.', level: 'warning', permission: 'billing:manage', dismissible: false },
      });
      expect(billing.status).toBe(201);
      await staff.http.post('/admin/announcements', {
        body: { title: 'Later', body: 'Not yet.', startsAt: new Date(Date.now() + DAY).toISOString() },
      });

      const admin = await signedIn(alpha.admin.email);
      const recruiter = await signedIn(alpha.recruiter.email);
      const betaAdmin = await signedIn(beta.admin.email);
      const titles = async (http: TestHttpClient) => ((await http.get('/announcements')).body.data as Array<{ title: string }>).map((item) => item.title).sort();

      expect(await titles(admin)).toEqual(['New reports', 'Price change']);
      expect(await titles(recruiter)).toEqual(['New reports']);
      expect(await titles(betaAdmin)).toEqual(['Price change']);

      expect((await recruiter.post(`/announcements/${everyone.body.data.id}/dismiss`)).status).toBe(200);
      expect(await titles(recruiter)).toEqual([]);
      expect(await titles(admin)).toEqual(['New reports', 'Price change']);
      // A non-dismissible announcement stays.
      await admin.post(`/announcements/${billing.body.data.id}/dismiss`);
      expect(await titles(admin)).toContain('Price change');
      expect((await admin.post('/announcements/missing/dismiss')).status).toBe(404);

      expect((await staff.http.post(`/admin/announcements/${billing.body.data.id}/end`)).status).toBe(200);
      expect(await titles(betaAdmin)).toEqual([]);
      expect(((await staff.http.get('/admin/announcements')).body.data as unknown[]).length).toBe(3);
    });
  });

  describe('platform audit log', () => {
    it('shows what staff did across workspaces, filterable by workspace', async () => {
      await staff.http.post(`/admin/tenants/${beta.tenant.id}/suspend`, { body: { reason: 'Chargeback' } });
      await staff.http.get('/candidates', { headers: { 'x-tenant-id': alpha.tenant.id } });
      await staff.http.post('/admin/flags', { body: { key: 'audit-me' } });
      // A customer's own action is not staff activity.
      const admin = await signedIn(alpha.admin.email);
      await admin.post('/candidates', { body: { firstName: 'Own', lastName: 'Action' } });

      const staffLog = await staff.http.get('/admin/audit');
      expect(staffLog.status).toBe(200);
      const items = staffLog.body.data.items as Array<{ tenant: { id: string } | null; entity: string; description: string | null; actorEmail: string | null }>;
      expect(items.some((item) => item.tenant?.id === beta.tenant.id && item.description?.includes('Chargeback'))).toBe(true);
      expect(items.some((item) => item.entity === 'FeatureFlag')).toBe(true);
      expect(items.some((item) => item.actorEmail === alpha.admin.email)).toBe(false);

      const betaOnly = await staff.http.get(`/admin/audit?tenantId=${beta.tenant.id}`);
      expect((betaOnly.body.data.items as Array<{ tenant: { id: string } }>).every((item) => item.tenant.id === beta.tenant.id)).toBe(true);
      const everything = await staff.http.get(`/admin/audit?scope=all&tenantId=${alpha.tenant.id}`);
      expect((everything.body.data.items as Array<{ entity: string }>).some((item) => item.entity === 'Candidate')).toBe(true);
    });
  });

  it('lets a second staff member sign in with their own 2FA', async () => {
    const second = await createUser({ tenantId: staff.staff.tenantId, email: 'second-staff@example.test', roleKey: 'TENANT_ADMIN', isSuperAdmin: true });
    const http = client();
    await platformLogin(http, second.email);
    expect((await http.get('/admin/flags')).status).toBe(200);
  });
});
