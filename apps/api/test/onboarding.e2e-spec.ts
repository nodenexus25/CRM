import { createCandidate, createTenantScenario, createUser, subscribeTenant, TEST_PASSWORD, type TenantScenario } from './factories';
import { disconnectTestDatabases, getSystemPrisma, resetDatabase } from './utils/db';
import { createTestApp, type TestApp } from './utils/test-app';
import { TestHttpClient } from './utils/test-http';

const DAY = 86_400_000;

/**
 * Phase 5 / Module 3: signup checks, workspace URLs, the first-run wizard, the
 * getting-started checklist, sample data load/remove, support tickets and
 * product-tour state.
 */
describe('Onboarding (e2e)', () => {
  let testApp: TestApp;
  let alpha: TenantScenario;
  let beta: TenantScenario;

  beforeAll(async () => {
    testApp = await createTestApp();
  });

  beforeEach(async () => {
    await resetDatabase();
    alpha = await createTenantScenario({ name: 'Alpha Onboarding' });
    beta = await createTenantScenario({ name: 'Beta Onboarding' });
    for (const scenario of [alpha, beta]) {
      await subscribeTenant(scenario.tenant.id, 'GROWTH', {
        status: 'TRIALING',
        trialEndsAt: new Date(Date.now() + 10 * DAY),
        currentPeriodStart: null,
        currentPeriodEnd: null,
      });
    }
  });

  afterAll(async () => {
    await testApp.close();
    await disconnectTestDatabases();
  });

  const client = () => new TestHttpClient(testApp.server, testApp.prefix);
  async function signedIn(email: string): Promise<TestHttpClient> {
    const http = client();
    const response = await http.login(email, TEST_PASSWORD);
    expect(response.status).toBe(200);
    return http;
  }

  const signupBody = (overrides: Record<string, unknown> = {}) => ({
    companyName: 'Northwind Talent',
    firstName: 'Nina',
    lastName: 'Nova',
    email: 'nina@northwind.test',
    password: TEST_PASSWORD,
    acceptedTerms: true,
    ...overrides,
  });

  describe('signup checks and workspace URLs', () => {
    it('refuses disposable inboxes, including their sub-domains', async () => {
      for (const email of ['someone@mailinator.com', 'x@inbox.guerrillamail.com', 'y@YOPMAIL.com']) {
        const response = await client().post('/auth/signup', { body: signupBody({ email }) });
        expect(response.status).toBe(422);
        expect(response.body.details).toEqual(
          expect.arrayContaining([expect.objectContaining({ path: 'email', code: 'disposable_email' })]),
        );
      }
      expect(await getSystemPrisma().tenant.count({ where: { name: 'Northwind Talent' } })).toBe(0);
    });

    it('refuses a reserved workspace URL and never derives one', async () => {
      const reserved = await client().post('/auth/signup', { body: signupBody({ workspaceSlug: 'admin' }) });
      expect(reserved.status).toBe(422);
      expect(reserved.body.details).toEqual(
        expect.arrayContaining([expect.objectContaining({ path: 'workspaceSlug', code: 'reserved_slug' })]),
      );

      const check = await client().get('/auth/check-slug?slug=api');
      expect(check.status).toBe(200);
      expect(check.body.data).toMatchObject({ slug: 'api', available: false, reason: 'reserved', suggestion: 'api-1' });

      // A company called "Demo" gets a free derived slug, not the reserved `demo`.
      const derived = await client().post('/auth/signup', { body: signupBody({ companyName: 'Demo' }) });
      expect(derived.status).toBe(201);
      expect(derived.body.data.tenant.slug).not.toBe('demo');
      expect(derived.body.data.tenant.slug).toMatch(/^demo-\d+$/);
    });

    it('serves branding for a workspace URL and 404s for an unknown one', async () => {
      const found = await client().get(`/auth/workspaces/${alpha.tenant.slug}`);
      expect(found.status).toBe(200);
      expect(found.body.data).toEqual({
        slug: alpha.tenant.slug,
        name: alpha.tenant.name,
        logoUrl: null,
        brandColor: expect.any(String),
      });

      const missing = await client().get('/auth/workspaces/no-such-workspace');
      expect(missing.status).toBe(404);
    });

    it('signs in to the workspace named by the URL only', async () => {
      // The same person in both workspaces, same password.
      const email = 'shared@agency.test';
      await createUser({ tenantId: alpha.tenant.id, email, roleKey: 'RECRUITER' });
      await createUser({ tenantId: beta.tenant.id, email, roleKey: 'RECRUITER' });

      const onBeta = await client().post('/auth/login', {
        body: { email, password: TEST_PASSWORD, workspaceSlug: beta.tenant.slug },
      });
      expect(onBeta.status).toBe(200);
      expect(onBeta.body.data.tenant.id).toBe(beta.tenant.id);

      // Alpha's admin does not exist in beta: the beta URL must not sign them in.
      const wrong = await client().post('/auth/login', {
        body: { email: alpha.admin.email, password: TEST_PASSWORD, workspaceSlug: beta.tenant.slug },
      });
      expect(wrong.status).toBe(401);
    });

    it('lands a new signup on the wizard', async () => {
      const http = client();
      const signup = await http.post('/auth/signup', { body: signupBody() });
      expect(signup.status).toBe(201);

      const state = await http.get('/onboarding');
      expect(state.status).toBe(200);
      expect(state.body.data).toMatchObject({
        showWizard: true,
        wizard: { step: 'profile', completedAt: null, skippedAt: null },
        checklist: { completed: 0, total: 8, dismissedAt: null },
        sampleData: { loadedAt: null, counts: null },
      });
    });
  });

  describe('wizard and checklist', () => {
    it('applies the country preset, moves through the steps and completes', async () => {
      const http = await signedIn(alpha.admin.email);

      const profile = await http.put('/onboarding/profile', {
        body: {
          country: 'in',
          companySize: '6-20',
          hiringModel: 'STAFFING',
          timezone: 'Asia/Kolkata',
          currency: 'INR',
          dateFormat: 'DD/MM/YYYY',
        },
      });
      expect(profile.status).toBe(200);
      expect(profile.body.data.wizard.step).toBe('team');
      expect(profile.body.data.profile).toEqual({ country: 'IN', companySize: '6-20', hiringModel: 'STAFFING' });
      expect(profile.body.data.checklist.items.find((item: { key: string }) => item.key === 'profile').done).toBe(true);

      const prisma = getSystemPrisma();
      const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: alpha.tenant.id } });
      expect(tenant.settings).toMatchObject({ timezone: 'Asia/Kolkata', currency: 'INR', dateFormat: 'DD/MM/YYYY', country: 'India' });
      const subscription = await prisma.subscription.findUniqueOrThrow({ where: { tenantId: alpha.tenant.id } });
      expect(subscription.currency).toBe('INR');

      const done = await http.patch('/onboarding/step', { body: { step: 'done' } });
      expect(done.status).toBe(200);
      expect(done.body.data.showWizard).toBe(false);
      expect(done.body.data.wizard.completedAt).toEqual(expect.any(String));
      expect((await prisma.tenant.findUniqueOrThrow({ where: { id: alpha.tenant.id } })).onboardedAt).not.toBeNull();
    });

    it('lets members read the checklist but only admins change the setup', async () => {
      const viewer = await signedIn(alpha.viewer.email);
      expect((await viewer.get('/onboarding')).status).toBe(200);
      expect((await viewer.post('/onboarding/skip')).status).toBe(403);
      expect((await viewer.post('/onboarding/sample-data')).status).toBe(403);
      expect(
        (
          await viewer.put('/onboarding/profile', {
            body: { country: 'US', companySize: '1', hiringModel: 'AGENCY', timezone: 'UTC', currency: 'USD', dateFormat: 'MM/DD/YYYY' },
          })
        ).status,
      ).toBe(403);

      const admin = await signedIn(alpha.admin.email);
      const skipped = await admin.post('/onboarding/skip');
      expect(skipped.status).toBe(200);
      expect(skipped.body.data.showWizard).toBe(false);
      expect(skipped.body.data.wizard.skippedAt).toEqual(expect.any(String));
    });

    it('ticks items from real rows and can be hidden', async () => {
      const http = await signedIn(alpha.admin.email);
      const before = await http.get('/onboarding');
      const done = (body: { checklist: { items: { key: string; done: boolean }[] } }, key: string) =>
        body.checklist.items.find((item) => item.key === key)?.done;
      // The scenario already has three users (admin, recruiter, viewer).
      expect(done(before.body.data, 'invite')).toBe(true);
      expect(done(before.body.data, 'client')).toBe(false);

      const created = await http.post('/clients', { body: { name: 'Real Client Ltd' } });
      expect(created.status).toBe(201);
      const after = await http.get('/onboarding');
      expect(done(after.body.data, 'client')).toBe(true);

      // Beta's checklist is its own.
      const betaHttp = await signedIn(beta.admin.email);
      expect(done((await betaHttp.get('/onboarding')).body.data, 'client')).toBe(false);

      const hidden = await http.patch('/onboarding/checklist', { body: { dismissed: true } });
      expect(hidden.body.data.checklist.dismissedAt).toEqual(expect.any(String));
      const shown = await http.patch('/onboarding/checklist', { body: { dismissed: false } });
      expect(shown.body.data.checklist.dismissedAt).toBeNull();
    });
  });

  describe('sample data', () => {
    it('loads once, stays out of the checklist and of other workspaces', async () => {
      const http = await signedIn(alpha.admin.email);
      const loaded = await http.post('/onboarding/sample-data');
      expect(loaded.status).toBe(200);
      expect(loaded.body.data.sampleData.loadedAt).toEqual(expect.any(String));
      expect(loaded.body.data.sampleData.counts).toEqual({
        clients: 2,
        jobs: 3,
        candidates: 10,
        applications: 11,
        tasks: 3,
        notes: 2,
      });
      // Sample rows are not the customer's own first client / job / candidate.
      const items = loaded.body.data.checklist.items as { key: string; done: boolean }[];
      for (const key of ['client', 'job', 'candidate', 'submission']) {
        expect(items.find((item) => item.key === key)?.done).toBe(false);
      }

      const candidates = await http.get('/candidates?pageSize=50');
      expect(candidates.status).toBe(200);
      expect(candidates.body.meta.total).toBe(10);

      const again = await http.post('/onboarding/sample-data');
      expect(again.status).toBe(409);

      const prisma = getSystemPrisma();
      expect(await prisma.candidate.count({ where: { tenantId: beta.tenant.id } })).toBe(0);
      expect(await prisma.sampleRecord.count({ where: { tenantId: beta.tenant.id } })).toBe(0);
      expect(await prisma.sampleRecord.count({ where: { tenantId: alpha.tenant.id } })).toBe(2 + 2 + 3 + 10 + 11 + 3 + 2);

      // Beta cannot remove alpha's sample data: its own removal is a no-op.
      const betaHttp = await signedIn(beta.admin.email);
      expect((await betaHttp.delete('/onboarding/sample-data')).status).toBe(200);
      expect(await prisma.candidate.count({ where: { tenantId: alpha.tenant.id, deletedAt: null } })).toBe(10);
    });

    it('removes exactly the sample rows and archives the ones the user built on', async () => {
      const http = await signedIn(alpha.admin.email);
      expect((await http.post('/onboarding/sample-data')).status).toBe(200);
      const prisma = getSystemPrisma();

      // The user adds their own candidate to a sample job.
      const sampleJob = await prisma.job.findFirstOrThrow({
        where: { tenantId: alpha.tenant.id, title: 'Product Designer' },
      });
      const mine = await createCandidate(alpha.tenant.id, { firstName: 'Own', lastName: 'Candidate' });
      const applied = await http.post('/applications', { body: { jobId: sampleJob.id, candidateIds: [mine.id] } });
      expect([200, 201]).toContain(applied.status);

      const removed = await http.delete('/onboarding/sample-data');
      expect(removed.status).toBe(200);
      expect(removed.body.data.sampleData).toEqual({ loadedAt: null, counts: null });

      // Every sample candidate, client, task and note is gone; the user's candidate stays.
      expect(await prisma.candidate.findMany({ where: { tenantId: alpha.tenant.id }, select: { id: true } })).toEqual([
        { id: mine.id },
      ]);
      expect(await prisma.task.count({ where: { tenantId: alpha.tenant.id } })).toBe(0);
      expect(await prisma.note.count({ where: { tenantId: alpha.tenant.id } })).toBe(0);
      expect(await prisma.sampleRecord.count({ where: { tenantId: alpha.tenant.id } })).toBe(0);

      // The sample job the user built on is archived, not deleted, with their application intact.
      const jobs = await prisma.job.findMany({ where: { tenantId: alpha.tenant.id } });
      expect(jobs).toHaveLength(1);
      expect(jobs[0]).toMatchObject({ id: sampleJob.id, status: 'CLOSED', deletedAt: expect.any(Date) });
      expect(await prisma.application.count({ where: { tenantId: alpha.tenant.id, candidateId: mine.id } })).toBe(1);
      // …and its client stays (archived) because the job still points at it.
      const clients = await prisma.client.findMany({ where: { tenantId: alpha.tenant.id } });
      expect(clients).toHaveLength(1);
      expect(clients[0]!.deletedAt).not.toBeNull();

      // It can be loaded again afterwards.
      expect((await http.post('/onboarding/sample-data')).status).toBe(200);
    });
  });

  describe('support tickets', () => {
    it('opens a migration request, lists it, and keeps it inside the workspace', async () => {
      const http = await signedIn(alpha.recruiter.email);
      const created = await http.post('/support/tickets', {
        body: {
          category: 'MIGRATION',
          details: { source: 'ZOHO_RECRUIT', approxCandidates: 42000, approxClients: 300, approxJobs: 900, includesResumes: true },
        },
      });
      expect(created.status).toBe(201);
      expect(created.body.data).toMatchObject({
        category: 'MIGRATION',
        status: 'OPEN',
        subject: 'Assisted migration request',
        contactEmail: alpha.recruiter.email,
        details: expect.objectContaining({ source: 'ZOHO_RECRUIT', approxCandidates: 42000 }),
      });
      expect(created.body.data.reference).toMatch(/^TF-\d{6}$/);

      const list = await http.get('/support/tickets');
      expect(list.body.data).toHaveLength(1);

      const betaHttp = await signedIn(beta.admin.email);
      expect((await betaHttp.get(`/support/tickets/${created.body.data.id}`)).status).toBe(404);
      expect((await betaHttp.get('/support/tickets')).body.data).toHaveLength(0);
    });

    it('validates a problem report and stays reachable while suspended', async () => {
      const http = await signedIn(alpha.admin.email);
      const short = await http.post('/support/tickets', { body: { category: 'PROBLEM', subject: 'Broken', body: 'short' } });
      expect(short.status).toBe(422);

      await getSystemPrisma().tenant.update({
        where: { id: alpha.tenant.id },
        data: { status: 'SUSPENDED', suspendedAt: new Date(), suspendedReason: 'billing' },
      });
      const report = await http.post('/support/tickets', {
        body: {
          category: 'BILLING',
          subject: 'My card was declined',
          body: 'The payment page declined my card twice; please help me pay.',
          details: { pageUrl: 'https://app.talentflow.test/settings/billing' },
        },
      });
      expect(report.status).toBe(201);
    });
  });

  describe('product tours', () => {
    it('records seen tours per user and resets them', async () => {
      const http = await signedIn(alpha.recruiter.email);
      expect((await http.get('/onboarding/ui-state')).body.data).toEqual({ tours: {} });

      const seen = await http.post('/onboarding/tours/dashboard/seen');
      expect(seen.status).toBe(200);
      expect(seen.body.data.tours.dashboard).toEqual(expect.any(String));
      expect((await http.post('/onboarding/tours/not-a-tour/seen')).status).toBe(422);

      // Another user's tours are separate.
      const admin = await signedIn(alpha.admin.email);
      expect((await admin.get('/onboarding/ui-state')).body.data).toEqual({ tours: {} });

      const reset = await http.delete('/onboarding/tours');
      expect(reset.body.data).toEqual({ tours: {} });
    });
  });
});
