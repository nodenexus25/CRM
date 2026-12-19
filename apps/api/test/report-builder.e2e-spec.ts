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
 * Custom report builder and saved reports (Phase 4, Module 5).
 *
 * - Only catalogue keys reach SQL; values are bound.
 * - Every query is tenant-scoped (base table and joins) and limited to the
 *   runner's reporting scope; `_own` record permissions limit rows further.
 * - Sensitive fields need `report:revenue` / `candidate:view_pii`.
 * - Saved reports are private until shared; only the owner edits them.
 */

const DAY = 24 * 3_600_000;

describe('Report builder (e2e)', () => {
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

  /** Acme: 2 placements (recruiter, admin). Globex: 1 placement (admin). One placement elsewhere. */
  async function seed() {
    const prisma = getSystemPrisma();
    const place = async (tenant: TenantScenario, clientName: string, recruiterId: string, feeCents: number) => {
      const tenantId = tenant.tenant.id;
      const client = (await prisma.client.findFirst({ where: { tenantId, name: clientName } })) ?? (await createClient(tenantId, { name: clientName }));
      const job = await createJob(tenantId, { clientId: client.id, status: 'OPEN', title: `${clientName} engineer` });
      const candidate = await createCandidate(tenantId);
      const application = await createApplication({ tenantId, jobId: job.id, candidateId: candidate.id, stageId: tenant.stages[0]!, ownerId: recruiterId });
      return prisma.placement.create({
        data: {
          tenantId,
          applicationId: application.id,
          clientId: client.id,
          jobId: job.id,
          recruiterId,
          status: 'ACTIVE',
          startDate: new Date(Date.now() - 2 * DAY),
          feeCents,
          currency: 'USD',
          ratePeriod: 'ANNUAL',
        },
      });
    };
    await place(scenario, 'Acme', scenario.recruiter.id, 1_000_000);
    await place(scenario, 'Acme', scenario.admin.id, 500_000);
    await place(scenario, 'Globex', scenario.admin.id, 250_000);
    const other = await createTenantScenario();
    await place(other, 'Foreign', other.admin.id, 9_900_000);
    return { other };
  }

  const run = (definition: Record<string, unknown>) => http.post('/report-builder/run', { body: { definition } });

  describe('running', () => {
    it('groups and aggregates within the workspace only', async () => {
      await seed();
      const response = await run({
        entity: 'placements',
        groupBy: { field: 'client' },
        measures: [{ fn: 'count' }, { fn: 'sum', field: 'fee' }],
      });
      expect(response.status).toBe(200);
      const body = response.body.data;
      expect(body.scope).toBe('tenant');
      expect(body.columns.map((column: { label: string }) => column.label)).toEqual(['Client', 'Count', 'Sum of fee']);
      expect(body.rows).toEqual([
        ['Acme', 2, 1_500_000],
        ['Globex', 1, 250_000],
      ]);
    });

    it('lists rows with filters, and buckets dates', async () => {
      await seed();
      const rows = await run({
        entity: 'placements',
        columns: ['client', 'recruiter', 'fee'],
        filters: [
          { field: 'client', op: 'contains', value: 'acm' },
          { field: 'start_date', op: 'in_period', value: 'last_30_days' },
          { field: 'fee', op: 'gte', value: 600_000 },
        ],
      });
      expect(rows.status).toBe(200);
      expect(rows.body.data.rows).toEqual([['Acme', expect.any(String), 1_000_000]]);

      const buckets = await run({ entity: 'placements', groupBy: { field: 'created_at', granularity: 'day' } });
      expect(buckets.body.data.rows).toHaveLength(1);
      expect(buckets.body.data.rows[0][1]).toBe(3);
    });

    it('treats a hostile filter value as data', async () => {
      await seed();
      const response = await run({
        entity: 'placements',
        columns: ['client'],
        filters: [{ field: 'client', op: 'contains', value: "x' OR '1'='1" }],
      });
      expect(response.status).toBe(200);
      expect(response.body.data.rows).toEqual([]);
      expect((await run({ entity: 'placements', columns: ['"tenantId"'] })).status).toBe(422);
    });

    it('limits a recruiter to their own rows and refuses revenue fields', async () => {
      await seed();
      await signInAs(scenario.recruiter.email);
      const own = await run({ entity: 'placements', columns: ['client', 'status'] });
      expect(own.status).toBe(200);
      expect(own.body.data.scope).toBe('own');
      expect(own.body.data.rows).toEqual([['Acme', 'ACTIVE']]);

      const fees = await run({ entity: 'placements', columns: ['client', 'fee'] });
      expect(fees.status).toBe(403);
      expect((await run({ entity: 'placements', groupBy: { field: 'client' }, measures: [{ fn: 'sum', field: 'fee' }] })).status).toBe(403);

      const catalogue = await http.get('/report-builder/catalogue');
      const placements = catalogue.body.data.find((entity: { key: string }) => entity.key === 'placements');
      expect(placements.fields.some((field: { key: string }) => field.key === 'fee')).toBe(false);
    });

    it('requires report:build for ad-hoc runs and hides PII fields without candidate:view_pii', async () => {
      await signInAs(scenario.viewer.email);
      expect((await run({ entity: 'jobs', columns: ['title'] })).status).toBe(403);
      const catalogue = await http.get('/report-builder/catalogue');
      expect(catalogue.status).toBe(200);
      const candidates = catalogue.body.data.find((entity: { key: string }) => entity.key === 'candidates');
      expect(candidates.fields.some((field: { key: string }) => field.key === 'email')).toBe(false);
    });
  });

  describe('saved reports', () => {
    const definition = { entity: 'placements', columns: ['client', 'status'] };

    it('keeps a report private until shared, then runs it in each viewer’s own scope', async () => {
      await seed();
      const created = await http.post('/saved-reports', { body: { name: 'Placements by client', definition } });
      expect(created.status).toBe(201);
      const id = created.body.data.id;
      expect((await http.get(`/saved-reports/${id}/run`)).body.data.rows).toHaveLength(3);

      await signInAs(scenario.recruiter.email);
      expect((await http.get(`/saved-reports/${id}`)).status).toBe(404);
      expect((await http.get('/saved-reports')).body.data).toHaveLength(0);

      await signInAs(scenario.admin.email);
      expect((await http.patch(`/saved-reports/${id}`, { body: { visibility: 'workspace' } })).status).toBe(200);

      await signInAs(scenario.recruiter.email);
      const shared = await http.get(`/saved-reports/${id}/run`);
      expect(shared.status).toBe(200);
      expect(shared.body.data.rows).toEqual([['Acme', 'ACTIVE']]);
      expect((await http.patch(`/saved-reports/${id}`, { body: { name: 'Mine now' } })).status).toBe(403);
      expect((await http.delete(`/saved-reports/${id}`)).status).toBe(403);

      const pinned = await http.put(`/saved-reports/${id}/pin`);
      expect(pinned.body.data.pinned).toBe(true);
      const copy = await http.post(`/saved-reports/${id}/duplicate`);
      expect(copy.status).toBe(201);
      expect(copy.body.data).toMatchObject({ name: 'Copy of Placements by client', visibility: 'private', isOwner: true });
    });

    it('never exposes another workspace’s saved report', async () => {
      const created = await http.post('/saved-reports', { body: { name: 'Ours', definition, visibility: 'workspace' } });
      const other = await createTenantScenario();
      const foreign = new TestHttpClient(testApp.server, testApp.prefix);
      await foreign.login(other.admin.email, TEST_PASSWORD);
      expect((await foreign.get(`/saved-reports/${created.body.data.id}`)).status).toBe(404);
      expect((await foreign.get(`/saved-reports/${created.body.data.id}/run`)).status).toBe(404);
      expect((await foreign.get('/saved-reports')).body.data).toHaveLength(0);
    });
  });

  describe('exports', () => {
    it('downloads an ad-hoc or saved report, behind report:export', async () => {
      await seed();
      const query = new URLSearchParams({
        format: 'csv',
        name: 'Fees by client',
        definition: JSON.stringify({ entity: 'placements', groupBy: { field: 'client' }, measures: [{ fn: 'sum', field: 'fee' }] }),
      });
      const csv = await http.get(`/report-builder/export?${query.toString()}`);
      expect(csv.status).toBe(200);
      expect(String(csv.headers['content-disposition'])).toContain('fees-by-client-');
      const lines = csv.text.replace(/^\uFEFF/, '').trim().split('\r\n');
      expect(lines[0]).toBe('Client,Sum of fee (USD)');
      expect(lines).toContain('Acme,15000');
      expect(csv.text).not.toContain('Foreign');

      const saved = await http.post('/saved-reports', { body: { name: 'Status list', definition: { entity: 'placements', columns: ['client', 'status'] } } });
      const xlsx = await http.get(`/saved-reports/${saved.body.data.id}/export?format=xlsx`);
      expect(xlsx.status).toBe(200);
      expect(xlsx.headers['content-type']).toContain('spreadsheetml');

      await signInAs(scenario.recruiter.email);
      expect((await http.get(`/report-builder/export?${query.toString()}`)).status).toBe(403);
    });
  });
});
