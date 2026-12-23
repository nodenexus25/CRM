import { EntitlementService } from '@/modules/entitlements/entitlement.service';

import { createApplication, createCandidate, createClient, createJob, createTenantScenario, subscribeTenant, TEST_PASSWORD, type TenantScenario } from './factories';
import { disconnectTestDatabases, getSystemPrisma, resetDatabase } from './utils/db';
import { createTestApp, type TestApp } from './utils/test-app';
import { TestHttpClient } from './utils/test-http';

/**
 * Phase 6 / Module 6: candidate and client portals behind magic links. Links
 * are created with `send: false` so the test can read the URL; the token rides
 * in its fragment and goes back as the `X-Portal-Token` header.
 */
describe('Candidate and client portals (e2e)', () => {
  let testApp: TestApp;
  let alpha: TenantScenario;
  let beta: TenantScenario;
  let admin: TestHttpClient;

  beforeAll(async () => {
    testApp = await createTestApp();
  });

  beforeEach(async () => {
    await resetDatabase();
    alpha = await createTenantScenario({ name: 'Alpha Portal' });
    beta = await createTenantScenario({ name: 'Beta Portal' });
    await subscribeTenant(alpha.tenant.id, 'PRO', { status: 'ACTIVE' });
    await subscribeTenant(beta.tenant.id, 'GROWTH', { status: 'ACTIVE' });
    admin = await signedIn(alpha.admin.email);
  });

  afterAll(async () => {
    await testApp.close();
    await disconnectTestDatabases();
  });

  async function signedIn(email: string): Promise<TestHttpClient> {
    const http = new TestHttpClient(testApp.server, testApp.prefix);
    expect((await http.login(email, TEST_PASSWORD)).status).toBe(200);
    return http;
  }

  const visitor = () => new TestHttpClient(testApp.server, testApp.prefix);
  const as = (token: string) => ({ headers: { 'X-Portal-Token': token } });
  const tokenOf = (url: string) => new URL(url).hash.replace('#token=', '');

  async function seedCandidate(scenario: TenantScenario) {
    const candidate = await createCandidate(scenario.tenant.id, { email: 'ada@example.test', emailNormalized: 'ada@example.test', firstName: 'Ada' });
    const job = await createJob(scenario.tenant.id, { status: 'OPEN', title: 'Platform Engineer' });
    const sourcedJob = await createJob(scenario.tenant.id, { status: 'OPEN', title: 'Secret Search' });
    const screening = await createApplication({ tenantId: scenario.tenant.id, jobId: job.id, candidateId: candidate.id, stageId: scenario.stages[1] as string });
    await createApplication({ tenantId: scenario.tenant.id, jobId: sourcedJob.id, candidateId: candidate.id, stageId: scenario.stages[0] as string });
    return { candidate, job, screening };
  }

  async function candidateLink(candidateId: string): Promise<{ id: string; token: string }> {
    const response = await admin.post(`/candidates/${candidateId}/portal-access`, { body: { send: false, expiresInDays: 7 } });
    expect(response.status).toBe(201);
    expect(response.body.data.emailed).toBe(false);
    return { id: response.body.data.access.id, token: tokenOf(response.body.data.url) };
  }

  it('gives a candidate a hashed, expiring link that opens only their own portal', async () => {
    const { candidate, screening } = await seedCandidate(alpha);
    const { id, token } = await candidateLink(candidate.id);
    expect(token).toMatch(/^tfp_/);

    const stored = await getSystemPrisma().portalAccessToken.findUniqueOrThrow({ where: { id } });
    expect(stored.tokenHash).not.toContain(token);
    expect(stored.expiresAt.getTime()).toBeGreaterThan(Date.now() + 6 * 86_400_000);

    const session = await visitor().get('/public/portal/session', as(token));
    expect(session.status).toBe(200);
    expect(session.body.data).toMatchObject({ kind: 'CANDIDATE', name: expect.stringContaining('Ada'), workspace: { name: 'Alpha Portal' } });

    const overview = await visitor().get('/public/portal/candidate', as(token));
    expect(overview.status).toBe(200);
    // The sourced-only job stays private; the screening one shows in plain words.
    expect(overview.body.data.applications).toHaveLength(1);
    expect(overview.body.data.applications[0]).toMatchObject({ id: screening.id, jobTitle: 'Platform Engineer', state: 'IN_REVIEW', canWithdraw: true });
    expect(JSON.stringify(overview.body.data)).not.toMatch(/screening|Secret Search/i);

    expect((await visitor().get('/public/portal/candidate')).status).toBe(401);
    expect((await visitor().get('/public/portal/candidate', as(`${token}x`))).status).toBe(401);
    expect((await visitor().get('/public/portal/client', as(token))).status).toBe(403);
    // A portal token is not a session for the app.
    expect((await visitor().get('/candidates', { headers: { 'X-Portal-Token': token, Authorization: `Bearer ${token}` } })).status).toBe(401);
  });

  it('lets the candidate update their details and withdraw, with timeline entries', async () => {
    const { candidate, screening } = await seedCandidate(alpha);
    const { token } = await candidateLink(candidate.id);

    const updated = await visitor().patch('/public/portal/candidate/profile', { ...as(token), body: { phone: '+44 20 7946 0000', currentTitle: 'Staff Engineer', email: 'hijack@example.test' } });
    expect(updated.status).toBe(200);
    const row = await getSystemPrisma().candidate.findUniqueOrThrow({ where: { id: candidate.id } });
    expect(row).toMatchObject({ phone: '+44 20 7946 0000', currentTitle: 'Staff Engineer', email: 'ada@example.test' });
    expect(row.phoneNormalized).toBeTruthy();

    const withdrawn = await visitor().post(`/public/portal/candidate/applications/${screening.id}/withdraw`, { ...as(token), body: { reason: 'Accepted another offer' } });
    expect(withdrawn.status).toBe(200);
    expect(withdrawn.body.data.applications[0]).toMatchObject({ state: 'WITHDRAWN', canWithdraw: false });
    expect((await getSystemPrisma().application.findUniqueOrThrow({ where: { id: screening.id } })).status).toBe('WITHDRAWN');
    expect(await getSystemPrisma().activity.count({ where: { candidateId: candidate.id, subject: { contains: 'portal' } } })).toBeGreaterThanOrEqual(1);

    expect((await visitor().post(`/public/portal/candidate/applications/${screening.id}/withdraw`, { ...as(token), body: {} })).status).toBe(422);
  });

  it('cannot reach another candidate or workspace, and stops working when revoked', async () => {
    const { candidate } = await seedCandidate(alpha);
    const other = await seedCandidate(beta);
    const { id, token } = await candidateLink(candidate.id);

    expect((await visitor().post(`/public/portal/candidate/applications/${other.screening.id}/withdraw`, { ...as(token), body: {} })).status).toBe(404);

    const list = await admin.get(`/candidates/${candidate.id}/portal-access`);
    expect(list.body.data).toHaveLength(1);
    expect(JSON.stringify(list.body.data)).not.toContain(token);

    expect((await admin.delete(`/candidates/${candidate.id}/portal-access/${id}`)).status).toBe(200);
    expect((await visitor().get('/public/portal/candidate', as(token))).status).toBe(401);

    // A viewer cannot hand out links; another workspace cannot see this candidate's.
    const viewer = await signedIn(alpha.viewer.email);
    expect((await viewer.post(`/candidates/${candidate.id}/portal-access`, { body: { send: false } })).status).toBe(403);
    const betaAdmin = await signedIn(beta.admin.email);
    expect((await betaAdmin.post(`/candidates/${candidate.id}/portal-access`, { body: { send: false } })).status).toBe(404);
  });

  it('emails a self-service link to a known candidate only, without saying which', async () => {
    await seedCandidate(alpha);
    expect((await admin.put('/careers/settings', { body: { enabled: true } })).status).toBe(200);

    const known = await visitor().post(`/public/portal/request-link/${alpha.tenant.slug}`, { body: { email: 'ADA@example.test' } });
    const unknown = await visitor().post(`/public/portal/request-link/${alpha.tenant.slug}`, { body: { email: 'nobody@example.test' } });
    const noSite = await visitor().post('/public/portal/request-link/no-such-workspace', { body: { email: 'ada@example.test' } });
    expect([known.status, unknown.status, noSite.status]).toEqual([202, 202, 202]);
    expect(known.body).toEqual(unknown.body);

    const links = await getSystemPrisma().portalAccessToken.findMany({ where: { tenantId: alpha.tenant.id } });
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ origin: 'SELF_SERVE', email: 'ada@example.test' });
    expect(links[0]!.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 24 * 3_600_000 + 5_000);

    for (let i = 0; i < 4; i += 1) await visitor().post(`/public/portal/request-link/${alpha.tenant.slug}`, { body: { email: 'ada@example.test' } });
    expect(await getSystemPrisma().portalAccessToken.count({ where: { tenantId: alpha.tenant.id } })).toBe(3);
  });

  describe('client portal', () => {
    async function seedSubmission(scenario: TenantScenario) {
      const client = await createClient(scenario.tenant.id, { name: 'Northwind' });
      const contact = await getSystemPrisma().clientContact.create({
        data: { tenantId: scenario.tenant.id, clientId: client.id, firstName: 'Hana', lastName: 'Manager', email: 'hana@northwind.test' },
      });
      const job = await createJob(scenario.tenant.id, { status: 'OPEN', clientId: client.id, title: 'Data Lead', ownerId: scenario.recruiter.id });
      const candidate = await createCandidate(scenario.tenant.id, { firstName: 'Grace', lastName: 'Hopper', email: 'grace@example.test', phone: '+1 555 0100' });
      const submitted = await createApplication({ tenantId: scenario.tenant.id, jobId: job.id, candidateId: candidate.id, stageId: scenario.stages[2] as string });
      await getSystemPrisma().application.update({ where: { id: submitted.id }, data: { submissionStatus: 'SUBMITTED', submittedAt: new Date(), ownerId: scenario.recruiter.id } });
      const draftCandidate = await createCandidate(scenario.tenant.id, { firstName: 'Draft' });
      await createApplication({ tenantId: scenario.tenant.id, jobId: job.id, candidateId: draftCandidate.id, stageId: scenario.stages[1] as string });
      return { client, contact, job, candidate, submitted };
    }

    it('needs a plan with the client portal', async () => {
      const seeded = await seedSubmission(beta);
      const betaAdmin = await signedIn(beta.admin.email);
      expect((await betaAdmin.post(`/clients/${seeded.client.id}/contacts/${seeded.contact.id}/portal-access`, { body: { send: false } })).status).toBe(402);
    });

    it('shows only submitted candidates, without contact details, and records feedback', async () => {
      const seeded = await seedSubmission(alpha);
      const invite = await admin.post(`/clients/${seeded.client.id}/contacts/${seeded.contact.id}/portal-access`, { body: { send: false } });
      expect(invite.status).toBe(201);
      const token = tokenOf(invite.body.data.url);

      const overview = await visitor().get('/public/portal/client', as(token));
      expect(overview.status).toBe(200);
      expect(overview.body.data.client.name).toBe('Northwind');
      expect(overview.body.data.submissions).toHaveLength(1);
      expect(overview.body.data.submissions[0]).toMatchObject({ applicationId: seeded.submitted.id, candidate: { name: 'Grace Hopper' }, status: 'SUBMITTED' });
      const text = JSON.stringify(overview.body.data);
      expect(text).not.toContain('grace@example.test');
      expect(text).not.toContain('555');
      expect(text).not.toContain('Draft');

      expect((await visitor().post(`/public/portal/client/submissions/${seeded.submitted.id}/feedback`, { ...as(token), body: { decision: 'NOT_INTERESTED' } })).status).toBe(422);
      const feedback = await visitor().post(`/public/portal/client/submissions/${seeded.submitted.id}/feedback`, {
        ...as(token),
        body: { decision: 'INTERVIEW_REQUESTED', comment: 'Strong profile', availability: 'Tue or Wed afternoon' },
      });
      expect(feedback.status).toBe(201);
      expect(feedback.body.data).toMatchObject({ decision: 'INTERVIEW_REQUESTED', contactName: 'Hana Manager' });

      const application = await getSystemPrisma().application.findUniqueOrThrow({ where: { id: seeded.submitted.id } });
      expect(application.submissionStatus).toBe('SHORTLISTED');
      expect(application.clientFeedback).toContain('Strong profile');
      expect(await getSystemPrisma().notification.count({ where: { userId: alpha.recruiter.id, type: 'submission.feedback' } })).toBe(1);
      expect(await getSystemPrisma().activity.count({ where: { applicationId: seeded.submitted.id, subject: 'Client portal: Interview requested' } })).toBe(1);

      const staff = await admin.get(`/applications/${seeded.submitted.id}/client-feedback`);
      expect(staff.body.data).toHaveLength(1);
      expect((await admin.get(`/clients/${seeded.client.id}/client-feedback`)).body.data).toHaveLength(1);
    });

    it("cannot reach another client's submissions", async () => {
      const seeded = await seedSubmission(alpha);
      const otherClient = await createClient(alpha.tenant.id, { name: 'Contoso' });
      const otherContact = await getSystemPrisma().clientContact.create({
        data: { tenantId: alpha.tenant.id, clientId: otherClient.id, firstName: 'Other', lastName: 'Buyer', email: 'buyer@contoso.test' },
      });
      const invite = await admin.post(`/clients/${otherClient.id}/contacts/${otherContact.id}/portal-access`, { body: { send: false } });
      const token = tokenOf(invite.body.data.url);

      expect((await visitor().get('/public/portal/client', as(token))).body.data.submissions).toEqual([]);
      expect((await visitor().post(`/public/portal/client/submissions/${seeded.submitted.id}/feedback`, { ...as(token), body: { decision: 'INTERESTED' } })).status).toBe(404);
      expect((await visitor().get(`/public/portal/client/submissions/${seeded.submitted.id}/document`, as(token))).status).toBe(404);
      // The contact must belong to the client named in the URL.
      expect((await admin.post(`/clients/${otherClient.id}/contacts/${seeded.contact.id}/portal-access`, { body: { send: false } })).status).toBe(404);
    });

    it('stops working when the plan loses the client portal', async () => {
      const seeded = await seedSubmission(alpha);
      const invite = await admin.post(`/clients/${seeded.client.id}/contacts/${seeded.contact.id}/portal-access`, { body: { send: false } });
      const token = tokenOf(invite.body.data.url);
      expect((await visitor().get('/public/portal/client', as(token))).status).toBe(200);
      await getSystemPrisma().subscription.deleteMany({ where: { tenantId: alpha.tenant.id } });
      await subscribeTenant(alpha.tenant.id, 'GROWTH', { status: 'ACTIVE' });
      await testApp.app.get(EntitlementService).invalidate(alpha.tenant.id);
      expect((await visitor().get('/public/portal/client', as(token))).status).toBe(402);
    });
  });
});
