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
 * Standard reports (Phase 4, Module 3).
 *
 * A report is a declarative set of metrics over the metrics layer, so these
 * specs focus on what the report adds on top of it: the library and its
 * availability per caller, breakdown rows and totals, scope, revenue columns
 * hidden (not failed) for callers without `report:revenue`, the client-safe
 * scorecard, and exports behind `report:export`.
 */

const DAY = 24 * 3_600_000;

describe('Standard reports (e2e)', () => {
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
    expect((await http.login(email, TEST_PASSWORD)).status).toBe(200);
  }

  /**
   * Two clients. Acme: two submissions by the recruiter, one by the admin, one
   * placement (fee 10,000.00). Globex: one submission by the admin. Plus one
   * submission in another workspace.
   */
  async function seed() {
    const tenantId = scenario.tenant.id;
    const prisma = getSystemPrisma();
    const acme = await createClient(tenantId, { name: 'Acme Corp' });
    const globex = await createClient(tenantId, { name: 'Globex' });
    const acmeJob = await createJob(tenantId, { clientId: acme.id, status: 'OPEN' });
    const globexJob = await createJob(tenantId, { clientId: globex.id, status: 'OPEN' });

    const submit = async (jobId: string, userId: string, daysAgo: number) => {
      const candidate = await createCandidate(tenantId);
      const application = await createApplication({ tenantId, jobId, candidateId: candidate.id, stageId: scenario.stages[0]! });
      return prisma.application.update({
        where: { id: application.id },
        data: { submittedAt: new Date(Date.now() - daysAgo * DAY), submittedById: userId },
      });
    };

    const placed = await submit(acmeJob.id, scenario.recruiter.id, 3);
    await submit(acmeJob.id, scenario.recruiter.id, 4);
    await submit(acmeJob.id, scenario.admin.id, 5);
    await submit(globexJob.id, scenario.admin.id, 2);

    await prisma.placement.create({
      data: {
        tenantId,
        applicationId: placed.id,
        clientId: acme.id,
        jobId: acmeJob.id,
        recruiterId: scenario.recruiter.id,
        status: 'ACTIVE',
        startDate: new Date(Date.now() - DAY),
        feeCents: 1_000_000,
        currency: 'USD',
        ratePeriod: 'ANNUAL',
      },
    });

    const other = await createTenantScenario();
    const otherClient = await createClient(other.tenant.id, { name: 'Foreign Ltd' });
    const otherJob = await createJob(other.tenant.id, { clientId: otherClient.id, status: 'OPEN' });
    const otherCandidate = await createCandidate(other.tenant.id);
    const foreign = await createApplication({
      tenantId: other.tenant.id,
      jobId: otherJob.id,
      candidateId: otherCandidate.id,
      stageId: other.stages[0]!,
    });
    await prisma.application.update({
      where: { id: foreign.id },
      data: { submittedAt: new Date(Date.now() - DAY), submittedById: other.admin.id },
    });

    return { acme, globex, other };
  }

  const column = (body: { columns: { metricId: string }[] }, id: string) =>
    body.columns.findIndex((entry) => entry.metricId === id);

  describe('library', () => {
    it('lists fifteen reports and marks revenue-only ones unavailable without report:revenue', async () => {
      const admin = await http.get('/reports');
      expect(admin.status).toBe(200);
      expect(admin.body.data).toHaveLength(15);
      expect(admin.body.data.every((report: { available: boolean }) => report.available)).toBe(true);

      await signInAs(scenario.recruiter.email);
      const recruiter = await http.get('/reports');
      const byKey = new Map<string, { available: boolean; partial: boolean }>(
        recruiter.body.data.map((report: { key: string; available: boolean; partial: boolean }) => [report.key, report]),
      );
      expect(byKey.get('revenue_by_client')).toMatchObject({ available: false });
      expect(byKey.get('client_scorecard')).toMatchObject({ available: true, partial: true });
      expect(byKey.get('recruiter_scorecard')).toMatchObject({ available: true, partial: false });
    });

    it('returns 404 for an unknown report and 422 for a breakdown it does not allow', async () => {
      expect((await http.get('/reports/not_a_report')).status).toBe(404);
      expect((await http.get('/reports/client_scorecard?groupBy=user')).status).toBe(422);
    });
  });

  describe('running', () => {
    it('breaks a report down by client with totals, and never counts another workspace', async () => {
      const { acme, globex } = await seed();
      const response = await http.get('/reports/submission_funnel?period=last_30_days&compare=previous_period');
      expect(response.status).toBe(200);
      const body = response.body.data;
      expect(body.scope).toBe('tenant');
      expect(body.groupBy).toBe('client');

      const submissions = column(body, 'submissions');
      const placed = column(body, 'submissions_placed');
      const rows = new Map<string, (number | null)[]>(body.rows.map((row: { key: string; values: (number | null)[] }) => [row.key, row.values]));
      expect(rows.get(acme.id)?.[submissions]).toBe(3);
      expect(rows.get(acme.id)?.[placed]).toBe(1);
      expect(rows.get(globex.id)?.[submissions]).toBe(1);
      expect(body.rows).toHaveLength(2);
      // Largest first by the first column.
      expect(body.rows[0].key).toBe(acme.id);

      expect(body.totals[submissions]).toBe(4);
      expect(body.comparisonTotals?.[submissions]).toBe(0);
      expect(body.chart.type).toBe('funnel');
      expect(body.chart.points[0].values[0]).toBe(4);
    });

    it('re-groups by recruiter on request', async () => {
      await seed();
      const response = await http.get('/reports/recruiter_scorecard?period=last_30_days&groupBy=user');
      expect(response.status).toBe(200);
      const body = response.body.data;
      const submissions = column(body, 'submissions');
      const rows = new Map<string, (number | null)[]>(body.rows.map((row: { key: string; values: (number | null)[] }) => [row.key, row.values]));
      expect(rows.get(scenario.recruiter.id)?.[submissions]).toBe(2);
      expect(rows.get(scenario.admin.id)?.[submissions]).toBe(2);
    });

    it('limits a recruiter to their own numbers', async () => {
      await seed();
      await signInAs(scenario.recruiter.email);

      const response = await http.get('/reports/recruiter_scorecard?period=last_30_days');
      expect(response.status).toBe(200);
      const body = response.body.data;
      expect(body.scope).toBe('own');
      expect(body.totals[column(body, 'submissions')]).toBe(2);
      expect(body.rows.map((row: { key: string }) => row.key)).toEqual([scenario.recruiter.id]);

      expect((await http.get('/reports/recruiter_scorecard?scope=tenant')).status).toBe(403);
    });

    it('hides revenue columns without report:revenue, and refuses reports that are all revenue', async () => {
      await seed();
      await signInAs(scenario.recruiter.email);

      const scorecard = await http.get('/reports/client_scorecard?period=last_30_days');
      expect(scorecard.status).toBe(200);
      expect(scorecard.body.data.hiddenColumns).toEqual(['placement_fees']);
      expect(column(scorecard.body.data, 'placement_fees')).toBe(-1);

      expect((await http.get('/reports/revenue_by_client')).status).toBe(403);
    });

    it('shows fees to revenue holders and drops them from a client-safe run', async () => {
      const { acme } = await seed();
      const full = await http.get('/reports/client_scorecard?period=last_30_days');
      const fees = column(full.body.data, 'placement_fees');
      expect(fees).toBeGreaterThanOrEqual(0);
      const acmeRow = full.body.data.rows.find((row: { key: string }) => row.key === acme.id);
      expect(acmeRow.values[fees]).toBe(1_000_000);

      const safe = await http.get('/reports/client_scorecard?period=last_30_days&clientSafe=true');
      expect(column(safe.body.data, 'placement_fees')).toBe(-1);
      expect(safe.body.data.hiddenColumns).toEqual([]);
    });
  });

  describe('exports', () => {
    it('downloads CSV, XLSX and PDF', async () => {
      await seed();
      const csv = await http.get('/reports/submission_funnel/export?format=csv&period=last_30_days');
      expect(csv.status).toBe(200);
      expect(csv.headers['content-type']).toContain('text/csv');
      expect(String(csv.headers['content-disposition'])).toMatch(/attachment; filename="submission-funnel-\d{4}-\d{2}-\d{2}\.csv"/);
      const lines = csv.text.replace(/^\uFEFF/, '').trim().split('\r\n');
      expect(lines[0]?.startsWith('Client,Submissions')).toBe(true);
      expect(lines.some((line) => line.startsWith('Acme Corp,3'))).toBe(true);
      expect(lines.at(-1)?.startsWith('Total,4')).toBe(true);
      expect(csv.text).not.toContain('Foreign Ltd');

      const xlsx = await http.get('/reports/submission_funnel/export?format=xlsx&period=last_30_days');
      expect(xlsx.status).toBe(200);
      expect(xlsx.headers['content-type']).toContain('spreadsheetml');

      const pdf = await http.get('/reports/submission_funnel/export?format=pdf&period=last_30_days');
      expect(pdf.status).toBe(200);
      expect(pdf.headers['content-type']).toContain('application/pdf');
    });

    it('keeps the client-safe scorecard export free of fees', async () => {
      await seed();
      const csv = await http.get('/reports/client_scorecard/export?format=csv&period=last_30_days&clientSafe=true');
      expect(csv.status).toBe(200);
      expect(csv.text).not.toContain('Placement fees');
    });

    it('requires report:export and audits the download', async () => {
      await seed();
      await http.get('/reports/submission_funnel/export?format=csv&period=last_30_days');

      // Audit rows are written after the response; give the write a moment.
      let audits = 0;
      for (let attempt = 0; attempt < 20 && audits === 0; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        audits = await getSystemPrisma().auditLog.count({
          where: { tenantId: scenario.tenant.id, action: 'EXPORT', entity: 'Report' },
        });
      }
      expect(audits).toBe(1);

      await signInAs(scenario.recruiter.email);
      expect((await http.get('/reports/recruiter_scorecard')).status).toBe(200);
      expect((await http.get('/reports/recruiter_scorecard/export?format=csv')).status).toBe(403);
    });
  });
});
