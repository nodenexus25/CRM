import { CareersService, JOB_BOARD_PUBLISHERS } from '@/modules/careers/careers.service';
import { FakeJobBoardPublisher, JobBoardError, type JobBoardPublisher } from '@/modules/careers/job-boards';

import { createCandidate, createJob, createTenantScenario, TEST_PASSWORD, type TenantScenario } from './factories';
import { disconnectTestDatabases, getSystemPrisma, resetDatabase } from './utils/db';
import { createTestApp, type TestApp } from './utils/test-app';
import { TestHttpClient } from './utils/test-http';

/**
 * Phase 6 / Module 3: the careers page, its application form, job feeds and
 * board postings. API boards run on the fake publishers the test environment
 * gets (no partner credentials).
 */
describe('Careers page and job boards (e2e)', () => {
  let testApp: TestApp;
  let alpha: TenantScenario;
  let beta: TenantScenario;

  beforeAll(async () => {
    testApp = await createTestApp();
  });

  beforeEach(async () => {
    await resetDatabase();
    alpha = await createTenantScenario({ name: 'Alpha Careers' });
    beta = await createTenantScenario({ name: 'Beta Careers' });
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

  const anonymous = () => new TestHttpClient(testApp.server, testApp.prefix);

  async function publishedJob(admin: TestHttpClient, tenantId: string, title = 'Senior Frontend Engineer') {
    const job = await createJob(tenantId, { title, description: 'Build our web app.', locationCity: 'Pune', locationCountry: 'India' });
    expect((await admin.put('/careers/settings', { body: { enabled: true, headline: 'Join Alpha' } })).status).toBe(200);
    const publishing = await admin.put(`/jobs/${job.id}/publishing`, { body: { publishOnCareers: true } });
    expect(publishing.status).toBe(200);
    return { job, slug: publishing.body.data.slug as string };
  }

  it('is off until turned on, then lists open published jobs with JobPosting data', async () => {
    const admin = await signedIn(alpha.admin.email);
    const slug = alpha.tenant.slug;
    expect((await anonymous().get(`/public/careers/${slug}`)).status).toBe(404);

    const { job, slug: jobSlug } = await publishedJob(admin, alpha.tenant.id);
    expect(jobSlug).toBe('senior-frontend-engineer');
    await createJob(alpha.tenant.id, { title: 'Draft role', status: 'DRAFT', publishOnCareers: true, slug: 'draft-role' });
    await createJob(alpha.tenant.id, { title: 'Unpublished role' });

    const site = await anonymous().get(`/public/careers/${slug}`);
    expect(site.status).toBe(200);
    expect(site.body.data).toMatchObject({ headline: 'Join Alpha', tenant: { name: 'Alpha Careers', slug } });
    expect(site.body.data.jobs.map((item: { slug: string }) => item.slug)).toEqual(['senior-frontend-engineer']);

    const page = await anonymous().get(`/public/careers/${slug}/jobs/${jobSlug}`);
    expect(page.status).toBe(200);
    expect(page.body.data).toMatchObject({ title: 'Senior Frontend Engineer', location: 'Pune, India', pay: null });
    expect(page.body.data.jsonLd).toMatchObject({ '@type': 'JobPosting', identifier: { value: job.referenceCode }, hiringOrganization: { name: 'Alpha Careers' } });
    expect((await anonymous().get(`/public/careers/${slug}/jobs/draft-role`)).status).toBe(404);

    // A second job with the same title gets its own address.
    const twin = await createJob(alpha.tenant.id, { title: 'Senior Frontend Engineer' });
    const twinPublishing = await admin.put(`/jobs/${twin.id}/publishing`, { body: { publishOnCareers: true } });
    expect(twinPublishing.body.data.slug).toBe(`senior-frontend-engineer-${twin.referenceCode.toLowerCase()}`);
    expect((await admin.put(`/jobs/${twin.id}/publishing`, { body: { publishOnCareers: true, slug: 'senior-frontend-engineer' } })).status).toBe(409);
  });

  it('accepts an application with a résumé and records consent', async () => {
    const admin = await signedIn(alpha.admin.email);
    const { job, slug: jobSlug } = await publishedJob(admin, alpha.tenant.id);
    const resume = Buffer.from('Priya Rao\npriya@example.com\nFrontend Developer at Acme, 2020 - present\nSkills: React, TypeScript', 'utf8');

    const applied = await anonymous().post(`/public/careers/${alpha.tenant.slug}/jobs/${jobSlug}/apply`, {
      body: {
        firstName: 'Priya',
        lastName: 'Rao',
        email: 'Priya@Example.com',
        phone: '+91 98765 43210',
        coverNote: 'I love design systems.',
        consent: true,
        resume: { fileName: 'priya.txt', mimeType: 'text/plain', sizeBytes: resume.length },
      },
    });
    expect(applied.status).toBe(202);
    expect(applied.body.data.upload).toMatchObject({ method: 'PUT' });
    const put = await fetch(applied.body.data.upload.url, { method: 'PUT', headers: applied.body.data.upload.headers, body: resume });
    expect(put.ok).toBe(true);
    const completed = await anonymous().post(`/public/careers/${alpha.tenant.slug}/uploads/complete`, { body: { token: applied.body.data.upload.token } });
    expect(completed.status).toBe(202);

    const prisma = getSystemPrisma();
    const candidate = await prisma.candidate.findFirstOrThrow({ where: { tenantId: alpha.tenant.id, emailNormalized: 'priya@example.com' } });
    expect(candidate).toMatchObject({ source: 'WEBSITE', sourceDetail: 'Careers page', processingConsentSource: 'careers_page' });
    expect(candidate.processingConsentAt).not.toBeNull();
    const application = await prisma.application.findFirstOrThrow({ where: { jobId: job.id, candidateId: candidate.id } });
    expect(application.source).toBe('WEBSITE');
    expect(await prisma.stageHistory.findFirst({ where: { applicationId: application.id } })).toMatchObject({ note: expect.stringContaining('I love design systems.') });
    const stored = await prisma.candidateResume.findFirstOrThrow({ where: { candidateId: candidate.id } });
    expect(stored.uploadedById).toBeNull();

    // A token is bound to its workspace.
    const betaAdmin = await signedIn(beta.admin.email);
    await betaAdmin.put('/careers/settings', { body: { enabled: true } });
    expect((await anonymous().post(`/public/careers/${beta.tenant.slug}/uploads/complete`, { body: { token: applied.body.data.upload.token } })).status).toBe(400);
  });

  it('adds a returning applicant to the job without changing their profile', async () => {
    const admin = await signedIn(alpha.admin.email);
    const { job, slug: jobSlug } = await publishedJob(admin, alpha.tenant.id);
    const existing = await createCandidate(alpha.tenant.id, { firstName: 'Priya', lastName: 'Rao', email: 'priya@example.com', emailNormalized: 'priya@example.com', currentTitle: 'Staff Engineer' });

    const body = { firstName: 'Someone', lastName: 'Else', email: 'priya@example.com', consent: true };
    expect((await anonymous().post(`/public/careers/${alpha.tenant.slug}/jobs/${jobSlug}/apply`, { body })).status).toBe(202);
    // Applying twice is harmless.
    expect((await anonymous().post(`/public/careers/${alpha.tenant.slug}/jobs/${jobSlug}/apply`, { body })).status).toBe(202);

    const prisma = getSystemPrisma();
    expect(await prisma.candidate.count({ where: { tenantId: alpha.tenant.id } })).toBe(1);
    expect(await prisma.candidate.findUniqueOrThrow({ where: { id: existing.id } })).toMatchObject({ firstName: 'Priya', lastName: 'Rao', currentTitle: 'Staff Engineer' });
    expect(await prisma.application.count({ where: { jobId: job.id, candidateId: existing.id } })).toBe(1);
  });

  it('drops honeypot submissions, needs consent and only takes applications for public jobs', async () => {
    const admin = await signedIn(alpha.admin.email);
    const { slug: jobSlug } = await publishedJob(admin, alpha.tenant.id);
    const path = `/public/careers/${alpha.tenant.slug}/jobs/${jobSlug}/apply`;

    const bot = await anonymous().post(path, { body: { firstName: 'Bot', lastName: 'Bot', email: 'bot@example.com', consent: true, website: 'https://spam.example' } });
    expect(bot.status).toBe(202);
    expect(bot.body.data).toEqual({ received: true, upload: null });
    expect(await getSystemPrisma().candidate.count({ where: { tenantId: alpha.tenant.id } })).toBe(0);

    expect((await anonymous().post(path, { body: { firstName: 'A', lastName: 'B', email: 'a@example.com', consent: false } })).status).toBe(400);
    expect((await anonymous().post(`/public/careers/${alpha.tenant.slug}/jobs/no-such-job/apply`, { body: { firstName: 'A', lastName: 'B', email: 'a@example.com', consent: true } })).status).toBe(404);
    expect((await anonymous().post(`/public/careers/${beta.tenant.slug}/jobs/${jobSlug}/apply`, { body: { firstName: 'A', lastName: 'B', email: 'a@example.com', consent: true } })).status).toBe(404);
  });

  /** The `job-boards` worker runs in the test app; wait for it to settle a posting. */
  async function postingSettles(jobId: string, board: string, status: string) {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const row = await getSystemPrisma().jobPosting.findFirst({ where: { jobId, board } });
      if (row?.status === status) return row;
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    throw new Error(`${board} posting for ${jobId} did not reach ${status}`);
  }

  it('lists posted jobs in feeds, pushes API boards, and takes jobs down when they close', async () => {
    const admin = await signedIn(alpha.admin.email);
    const { job } = await publishedJob(admin, alpha.tenant.id);
    const publishers = testApp.app.get<Map<string, JobBoardPublisher>>(JOB_BOARD_PUBLISHERS);
    const naukri = publishers.get('NAUKRI') as FakeJobBoardPublisher;
    const dice = publishers.get('DICE') as FakeJobBoardPublisher;

    expect((await anonymous().get(`/public/feeds/${alpha.tenant.slug}/indeed.xml`)).text).not.toContain(job.referenceCode);
    const indeed = await admin.post(`/jobs/${job.id}/postings`, { body: { board: 'INDEED' } });
    expect(indeed.status).toBe(200);
    expect(indeed.body.data.postings).toEqual([expect.objectContaining({ board: 'INDEED', status: 'LIVE' })]);
    const feed = await anonymous().get(`/public/feeds/${alpha.tenant.slug}/indeed.xml`);
    expect(feed.status).toBe(200);
    expect(feed.headers['content-type']).toContain('application/xml');
    expect(feed.text).toContain(`<referencenumber><![CDATA[${job.referenceCode}]]></referencenumber>`);
    expect((await anonymous().get(`/public/feeds/${alpha.tenant.slug}/linkedin.xml`)).text).not.toContain(job.id);
    expect((await anonymous().get(`/public/feeds/${alpha.tenant.slug}/other.xml`)).status).toBe(404);

    // An API board: queued, then pushed by the worker.
    const posted = await admin.post(`/jobs/${job.id}/postings`, { body: { board: 'NAUKRI' } });
    expect(posted.body.data.boards.find((option: { board: string }) => option.board === 'NAUKRI').mode).toBe('fake');
    const live = await postingSettles(job.id, 'NAUKRI', 'LIVE');
    expect(live.externalId).toMatch(/^fake-naukri-/);
    expect(naukri.published.at(-1)).toMatchObject({ referenceCode: job.referenceCode, applyUrl: expect.stringContaining(`/careers/${alpha.tenant.slug}/senior-frontend-engineer`) });

    // A board that rejects the job: failed with the reason, no retries.
    dice.failNext = new JobBoardError('DICE answered 422: missing field', false);
    await admin.post(`/jobs/${job.id}/postings`, { body: { board: 'DICE' } });
    await postingSettles(job.id, 'DICE', 'FAILED');
    expect((await admin.get(`/jobs/${job.id}/publishing`)).body.data.postings.find((p: { board: string }) => p.board === 'DICE')).toMatchObject({ status: 'FAILED', error: expect.stringContaining('422') });

    // Closing the job: the sweep takes it off every board.
    await getSystemPrisma().job.update({ where: { id: job.id }, data: { status: 'CLOSED' } });
    await testApp.app.get(CareersService).sweep();
    expect(await getSystemPrisma().jobPosting.findFirst({ where: { jobId: job.id, board: 'INDEED' } })).toMatchObject({ status: 'REMOVED' });
    const removed = await postingSettles(job.id, 'NAUKRI', 'REMOVED');
    expect(naukri.removed).toContain(removed.externalId);
    expect((await anonymous().get(`/public/careers/${alpha.tenant.slug}`)).body.data.jobs).toEqual([]);
    expect((await anonymous().get(`/public/feeds/${alpha.tenant.slug}/indeed.xml`)).text).not.toContain(job.referenceCode);
  });

  it('refuses to post before the job is public, and keeps settings to admins', async () => {
    const admin = await signedIn(alpha.admin.email);
    const job = await createJob(alpha.tenant.id, { title: 'Payroll Accountant' });
    const blocked = await admin.post(`/jobs/${job.id}/postings`, { body: { board: 'INDEED' } });
    expect(blocked.status).toBe(400);
    expect((await admin.get(`/jobs/${job.id}/publishing`)).body.data.blockers).toHaveLength(2);

    const recruiter = await signedIn(alpha.recruiter.email);
    expect((await recruiter.get('/careers/settings')).status).toBe(200);
    expect((await recruiter.put('/careers/settings', { body: { enabled: true } })).status).toBe(403);
    const viewer = await signedIn(alpha.viewer.email);
    expect((await viewer.put(`/jobs/${job.id}/publishing`, { body: { publishOnCareers: true } })).status).toBe(403);
    const other = await signedIn(beta.admin.email);
    expect((await other.get(`/jobs/${job.id}/publishing`)).status).toBe(404);
  });
});
