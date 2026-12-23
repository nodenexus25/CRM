import { EmbeddingsService } from '@/modules/matching/embeddings.service';

import { createCandidate, createJob, createTenantScenario, TEST_PASSWORD, type TenantScenario } from './factories';
import { disconnectTestDatabases, getSystemPrisma, resetDatabase } from './utils/db';
import { createTestApp, type TestApp } from './utils/test-app';
import { TestHttpClient } from './utils/test-http';

/**
 * Phase 6 / Module 1: matching and semantic search, with the offline (local)
 * embeddings the test environment uses. Rankings are explainable, stored,
 * scoped to the workspace and free when no external model runs.
 */
describe('Matching and semantic search (e2e)', () => {
  let testApp: TestApp;
  let alpha: TenantScenario;
  let beta: TenantScenario;

  beforeAll(async () => {
    testApp = await createTestApp();
  });

  beforeEach(async () => {
    await resetDatabase();
    alpha = await createTenantScenario({ name: 'Alpha Matching' });
    beta = await createTenantScenario({ name: 'Beta Matching' });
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

  async function skill(tenantId: string, name: string): Promise<string> {
    const row = await getSystemPrisma().skill.upsert({
      where: { tenantId_name: { tenantId, name } },
      create: { tenantId, name },
      update: {},
    });
    return row.id;
  }

  async function candidateWith(tenantId: string, data: { firstName: string; title: string; city: string; months: number; skills: string[]; summary?: string }) {
    const candidate = await createCandidate(tenantId, {
      firstName: data.firstName,
      lastName: 'Test',
      currentTitle: data.title,
      locationCity: data.city,
      locationCountry: 'India',
      totalExperienceMonths: data.months,
      summary: data.summary ?? null,
    });
    for (const name of data.skills) {
      await getSystemPrisma().candidateSkill.create({ data: { tenantId, candidateId: candidate.id, skillId: await skill(tenantId, name), years: 4 } });
    }
    return candidate;
  }

  async function frontendJob(tenantId: string) {
    const job = await createJob(tenantId, {
      title: 'Senior Frontend Engineer',
      description: 'Build our React and TypeScript web app.',
      locationCity: 'Pune',
      locationCountry: 'India',
      minExperienceYears: 4,
      maxExperienceYears: 8,
    });
    for (const [name, required] of [['React', true], ['TypeScript', true], ['GraphQL', false]] as const) {
      await getSystemPrisma().jobSkill.create({ data: { tenantId, jobId: job.id, skillId: await skill(tenantId, name), required } });
    }
    return job;
  }

  it('ranks candidates for a job with reasons, stores the run and adds from it', async () => {
    const job = await frontendJob(alpha.tenant.id);
    const priya = await candidateWith(alpha.tenant.id, { firstName: 'Priya', title: 'Frontend Developer', city: 'Pune', months: 72, skills: ['React', 'TypeScript', 'GraphQL'], summary: 'React and TypeScript lead.' });
    const arjun = await candidateWith(alpha.tenant.id, { firstName: 'Arjun', title: 'Java Developer', city: 'Delhi', months: 30, skills: ['Java', 'Spring'] });
    // Another workspace's perfect match must never appear.
    await candidateWith(beta.tenant.id, { firstName: 'Beta', title: 'Frontend Developer', city: 'Pune', months: 72, skills: ['React', 'TypeScript'] });

    const embeddings = testApp.app.get(EmbeddingsService);
    expect(await embeddings.sweepTenant(alpha.tenant.id)).toBeGreaterThanOrEqual(3);
    // An unchanged document is not embedded again.
    expect(await embeddings.sweepTenant(alpha.tenant.id)).toBe(0);

    const recruiter = await signedIn(alpha.recruiter.email);
    expect((await recruiter.get(`/matching/jobs/${job.id}`)).body.data).toBeNull();

    const run = await recruiter.post(`/matching/jobs/${job.id}`, { body: { limit: 10 } });
    expect(run.status).toBe(200);
    const view = run.body.data;
    expect(view.provenance).toMatchObject({ mode: 'heuristic', credits: 0 });
    expect(view.usedVectors).toBe(true);
    const names = view.items.map((item: { candidate: { name: string } }) => item.candidate.name);
    expect(names[0]).toBe('Priya Test');
    expect(names).toContain('Arjun Test');
    expect(names.some((name: string) => name.startsWith('Beta'))).toBe(false);
    expect(view.items[0]).toMatchObject({ matchedSkills: ['React', 'TypeScript', 'GraphQL'], missingSkills: [], applicationId: null });
    expect(view.items[0].score).toBeGreaterThan(view.items[1].score);
    expect(view.items[0].factors.find((factor: { key: string }) => factor.key === 'location').detail).toBe('Same city (Pune)');

    // Add the top match to the pipeline; reopening the stored run shows it, and a new run leaves it out.
    expect((await recruiter.post('/applications', { body: { jobId: job.id, candidateIds: [priya.id] } })).status).toBe(201);
    const reopened = await recruiter.get(`/matching/jobs/${job.id}`);
    expect(reopened.body.data.id).toBe(view.id);
    expect(reopened.body.data.items[0].applicationId).toEqual(expect.any(String));
    const rerun = await recruiter.post(`/matching/jobs/${job.id}`, { body: {} });
    expect(rerun.body.data.items.map((item: { candidate: { id: string } }) => item.candidate.id)).not.toContain(priya.id);
    expect(rerun.body.data.items.map((item: { candidate: { id: string } }) => item.candidate.id)).toContain(arjun.id);
    const withPipeline = await recruiter.post(`/matching/jobs/${job.id}`, { body: { includeInPipeline: true } });
    expect(withPipeline.body.data.items[0].candidate.id).toBe(priya.id);

    // Every run is logged, offline, for free.
    const admin = await signedIn(alpha.admin.email);
    const log = await admin.get('/ai/requests?feature=job_matching');
    expect(log.body.data.items).toHaveLength(3);
    expect(log.body.data.items.every((item: { credits: number }) => item.credits === 0)).toBe(true);
  });

  it('ranks open jobs for a candidate', async () => {
    const job = await frontendJob(alpha.tenant.id);
    const backend = await createJob(alpha.tenant.id, { title: 'Payroll Accountant', description: 'GST filing and payroll.', locationCity: 'Mumbai', locationCountry: 'India' });
    await createJob(alpha.tenant.id, { title: 'Closed role', status: 'CLOSED' });
    const priya = await candidateWith(alpha.tenant.id, { firstName: 'Priya', title: 'Frontend Developer', city: 'Pune', months: 72, skills: ['React', 'TypeScript'] });
    await testApp.app.get(EmbeddingsService).sweepTenant(alpha.tenant.id);

    const recruiter = await signedIn(alpha.recruiter.email);
    const run = await recruiter.post(`/matching/candidates/${priya.id}`, { body: {} });
    expect(run.status).toBe(200);
    const ids = run.body.data.items.map((item: { job: { id: string } }) => item.job.id);
    expect(ids[0]).toBe(job.id);
    expect(ids).toContain(backend.id);
    expect(run.body.data.items.every((item: { job: { status: string } }) => item.job.status === 'OPEN')).toBe(true);
  });

  it('finds candidates from a description', async () => {
    await candidateWith(alpha.tenant.id, { firstName: 'Priya', title: 'Frontend Developer', city: 'Pune', months: 72, skills: ['React', 'TypeScript'], summary: 'Design systems in React.' });
    await candidateWith(alpha.tenant.id, { firstName: 'Meera', title: 'Chartered Accountant', city: 'Mumbai', months: 96, skills: [], summary: 'GST filing, audit and payroll.' });
    await testApp.app.get(EmbeddingsService).sweepTenant(alpha.tenant.id);

    const recruiter = await signedIn(alpha.recruiter.email);
    const found = await recruiter.get(`/matching/search?q=${encodeURIComponent('reactjs frontend developer in Pune')}`);
    expect(found.status).toBe(200);
    expect(found.body.data).toMatchObject({ usedVectors: true, provenance: { mode: 'heuristic' } });
    expect(found.body.data.items[0].candidate.name).toBe('Priya Test');
    expect(found.body.data.items[0].matchedTerms).toEqual(expect.arrayContaining(['React', 'frontend']));

    const accountant = await recruiter.get(`/matching/search?q=${encodeURIComponent('GST audit accountant')}`);
    expect(accountant.body.data.items[0].candidate.name).toBe('Meera Test');

    const coverage = await recruiter.get('/matching/coverage');
    expect(coverage.body.data).toMatchObject({ candidates: { total: 2, embedded: 2 }, model: 'local-hash-v1' });
  });

  it('erasing a candidate removes them from stored rankings', async () => {
    const job = await frontendJob(alpha.tenant.id);
    const priya = await candidateWith(alpha.tenant.id, { firstName: 'Priya', title: 'Frontend Developer', city: 'Pune', months: 72, skills: ['React', 'TypeScript'] });
    const asha = await candidateWith(alpha.tenant.id, { firstName: 'Asha', title: 'React Developer', city: 'Pune', months: 48, skills: ['React'] });
    await testApp.app.get(EmbeddingsService).sweepTenant(alpha.tenant.id);

    const admin = await signedIn(alpha.admin.email);
    expect((await admin.post(`/matching/jobs/${job.id}`, { body: {} })).body.data.items).toHaveLength(2);
    expect((await admin.post(`/matching/candidates/${priya.id}`, { body: {} })).status).toBe(200);

    const erased = await admin.post(`/compliance/candidates/${priya.id}/erase`, { body: { reason: 'Candidate request by email', confirmName: 'Priya Test' } });
    expect(erased.status).toBe(200);

    const ranking = await admin.get(`/matching/jobs/${job.id}`);
    expect(ranking.body.data.items.map((item: { candidate: { id: string } }) => item.candidate.id)).toEqual([asha.id]);
    expect((await admin.get(`/matching/candidates/${priya.id}`)).body.data).toBeNull();
  });

  it('needs ai:use and workspace-wide read, and stops when AI is off', async () => {
    const job = await frontendJob(alpha.tenant.id);
    const viewer = await signedIn(alpha.viewer.email);
    expect((await viewer.post(`/matching/jobs/${job.id}`, { body: {} })).status).toBe(403);
    expect((await viewer.get(`/matching/search?q=${encodeURIComponent('react')}`)).status).toBe(403);

    const other = await signedIn(beta.recruiter.email);
    expect((await other.post(`/matching/jobs/${job.id}`, { body: {} })).status).toBe(404);

    const admin = await signedIn(alpha.admin.email);
    await admin.patch('/workspace', { body: { settings: { aiEnabled: false } } });
    expect((await admin.post(`/matching/jobs/${job.id}`, { body: {} })).status).toBe(403);
    // With AI off, the sweep sends nothing.
    expect(await testApp.app.get(EmbeddingsService).sweepTenant(alpha.tenant.id)).toBe(0);
  });
});
