import { UNSAVED_REPORT_SCHEDULE_MESSAGE } from '@talentflow/types';

import { MailerService, type SendMailInput } from '@/infra/mail/mailer.service';
import { ExportsService } from '@/modules/report-delivery/exports.service';
import { ReportDeliveryService } from '@/modules/report-delivery/report-delivery.service';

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
 * Background exports and scheduled reports (Phase 4, Module 6).
 *
 * - Exports run in a worker **as the requester** and are private to them.
 * - Schedules run **as the owner**, in the owner's current scope; only the
 *   owner edits one; external recipients need `report:schedule_external` and
 *   are audited; due slots are claimed once.
 */

const DAY = 24 * 3_600_000;

describe('Exports and scheduled reports (e2e)', () => {
  let testApp: TestApp;
  let http: TestHttpClient;
  let scenario: TenantScenario;
  let sent: SendMailInput[];

  beforeAll(async () => {
    testApp = await createTestApp();
  });

  beforeEach(async () => {
    await resetDatabase();
    scenario = await createTenantScenario();
    http = new TestHttpClient(testApp.server, testApp.prefix);
    await http.login(scenario.admin.email, TEST_PASSWORD);
    sent = [];
    jest.spyOn(testApp.app.get(MailerService), 'send').mockImplementation(async (input) => {
      sent.push(input);
    });
  });

  afterEach(() => jest.restoreAllMocks());

  afterAll(async () => {
    await testApp.close();
    await disconnectTestDatabases();
  });

  async function signInAs(email: string): Promise<TestHttpClient> {
    const client = new TestHttpClient(testApp.server, testApp.prefix);
    expect((await client.login(email, TEST_PASSWORD)).status).toBe(200);
    return client;
  }

  /** Acme: 2 placements (recruiter, admin). Globex: 1 (admin). One in another workspace. */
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

  async function waitForExport(client: TestHttpClient, id: string) {
    for (let attempt = 0; attempt < 120; attempt += 1) {
      const response = await client.get(`/exports/${id}`);
      if (['COMPLETED', 'FAILED'].includes(response.body.data.status)) return response.body.data;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw new Error(`Export ${id} did not finish`);
  }

  const feesByClient = { entity: 'placements', groupBy: { field: 'client' }, measures: [{ fn: 'sum', field: 'fee' }] };

  describe('background exports', () => {
    it('runs a builder export in the worker, stores the file and tells the requester', async () => {
      await seed();
      const created = await http.post('/exports', { body: { source: 'builder', definition: feesByClient, name: 'Fees by client', format: 'csv' } });
      expect(created.status).toBe(202);
      expect(created.body.data).toMatchObject({ name: 'Fees by client', status: 'QUEUED', progress: 0 });

      const done = await waitForExport(http, created.body.data.id);
      expect(done).toMatchObject({ status: 'COMPLETED', progress: 100, rowCount: 2 });
      expect(done.fileName).toMatch(/^fees-by-client-.*\.csv$/);
      expect(new Date(done.expiresAt).getTime() - Date.now()).toBeGreaterThan(6.9 * DAY);

      const link = await http.get(`/exports/${done.id}/download`);
      expect(link.status).toBe(200);
      const file = await fetch(link.body.data.url);
      expect(file.status).toBe(200);
      const csv = await file.text();
      expect(csv).toContain('Acme,15000');
      expect(csv).not.toContain('Foreign');

      const notification = await getSystemPrisma().notification.findFirst({ where: { userId: scenario.admin.id, type: 'export.ready' } });
      expect(notification).toMatchObject({ link: '/reports/exports' });
      expect((await http.get('/exports')).body.data.map((item: { id: string }) => item.id)).toEqual([done.id]);
      const audited = await getSystemPrisma().auditLog.count({ where: { tenantId: scenario.tenant.id, entity: 'ExportJob', action: 'EXPORT' } });
      expect(audited).toBe(2);
    });

    it('exports a standard report as Excel', async () => {
      await seed();
      const created = await http.post('/exports', {
        body: { source: 'standard', reportKey: 'placements_by_recruiter', params: { period: 'last_12_months' }, format: 'xlsx' },
      });
      expect(created.status).toBe(202);
      const done = await waitForExport(http, created.body.data.id);
      expect(done).toMatchObject({ status: 'COMPLETED', name: 'Placements & fall-offs' });
      expect(done.fileName).toMatch(/\.xlsx$/);
    });

    it('refuses up front what the requester could not run, and keeps exports private', async () => {
      const recruiter = await signInAs(scenario.recruiter.email);
      // Recruiters cannot export at all.
      expect((await recruiter.post('/exports', { body: { source: 'builder', definition: feesByClient, format: 'csv' } })).status).toBe(403);
      expect((await http.post('/exports', { body: { source: 'standard', reportKey: 'nope', format: 'csv' } })).status).toBe(404);
      expect(
        (await http.post('/exports', { body: { source: 'standard', reportKey: 'recruiter_activity', params: { period: 'custom' }, format: 'csv' } })).status,
      ).toBe(422);

      await seed();
      const created = await http.post('/exports', { body: { source: 'builder', definition: feesByClient, format: 'csv' } });
      await waitForExport(http, created.body.data.id);
      const other = await createTenantScenario();
      const foreign = await signInAs(other.admin.email);
      expect((await foreign.get(`/exports/${created.body.data.id}`)).status).toBe(404);
      expect((await foreign.get(`/exports/${created.body.data.id}/download`)).status).toBe(404);
      expect((await foreign.get('/exports')).body.data).toHaveLength(0);
    });

    it('deletes files past retention', async () => {
      await seed();
      const created = await http.post('/exports', { body: { source: 'builder', definition: feesByClient, format: 'csv' } });
      await waitForExport(http, created.body.data.id);
      await getSystemPrisma().exportJob.update({ where: { id: created.body.data.id }, data: { expiresAt: new Date(Date.now() - 1000) } });

      expect(await testApp.app.get(ExportsService).sweep()).toBe(1);
      const expired = await http.get(`/exports/${created.body.data.id}`);
      expect(expired.body.data.status).toBe('EXPIRED');
      expect((await http.get(`/exports/${created.body.data.id}/download`)).status).toBe(422);
    });
  });

  describe('schedules', () => {
    const weekly = (recipients: string[], extra: Record<string, unknown> = {}) => ({
      name: 'Weekly placements',
      source: 'standard',
      reportKey: 'placements_by_recruiter',
      params: { period: 'last_12_months' },
      format: 'csv',
      frequency: 'weekly',
      dayOfWeek: 1,
      hour: 8,
      timezone: 'Asia/Kolkata',
      recipients,
      ...extra,
    });

    it('creates a schedule on the owner’s clock and sends it now, one email per recipient', async () => {
      await seed();
      const created = await http.post('/report-schedules', { body: weekly([scenario.recruiter.email, scenario.viewer.email]) });
      expect(created.status).toBe(201);
      expect(created.body.data).toMatchObject({
        status: 'active',
        isOwner: true,
        reportName: 'Placements & fall-offs',
        description: 'Every Monday at 08:00 (Asia/Kolkata)',
        externalRecipients: [],
      });
      expect(new Date(created.body.data.nextRunAt).getTime()).toBeGreaterThan(Date.now());

      const run = await http.post(`/report-schedules/${created.body.data.id}/run`);
      expect(run.status).toBe(200);
      expect(run.body.data).toMatchObject({ status: 'SENT', trigger: 'manual' });
      expect(run.body.data.recipients.sort()).toEqual([scenario.recruiter.email, scenario.viewer.email].sort());
      expect(sent).toHaveLength(2);
      expect(sent[0]!.template).toBe('report-delivery');
      expect(sent[0]!.attachments?.[0]?.filename).toMatch(/^weekly-placements-.*\.csv$/);
      expect(sent[0]!.attachments?.[0]?.content.toString('utf8')).toContain('Placements');

      const history = await http.get(`/report-schedules/${created.body.data.id}/deliveries`);
      expect(history.body.data).toHaveLength(1);
      // A manual run does not move the schedule.
      expect((await http.get(`/report-schedules/${created.body.data.id}`)).body.data.nextRunAt).toBe(created.body.data.nextRunAt);
    });

    it('refuses to schedule an unsaved builder draft with a message that says to save it', async () => {
      const refused = await http.post('/report-schedules', {
        body: { ...weekly([scenario.recruiter.email]), source: 'builder', definition: feesByClient },
      });
      expect(refused.status).toBe(422);
      expect(refused.body.code).toBe('VALIDATION_FAILED');
      expect(refused.body.details).toEqual([{ path: 'source', code: 'custom', message: UNSAVED_REPORT_SCHEDULE_MESSAGE }]);
      expect(await getSystemPrisma().reportSchedule.count({ where: { tenantId: scenario.tenant.id } })).toBe(0);
    });

    it('needs report:schedule_external for outside recipients, and audits them', async () => {
      const recruiter = await signInAs(scenario.recruiter.email);
      const refused = await recruiter.post('/report-schedules', { body: weekly(['someone@client.example']) });
      expect(refused.status).toBe(403);

      const created = await http.post('/report-schedules', { body: weekly(['someone@client.example', scenario.recruiter.email]) });
      expect(created.status).toBe(201);
      expect(created.body.data.externalRecipients).toEqual(['someone@client.example']);
      const audit = await getSystemPrisma().auditLog.findFirst({
        where: { tenantId: scenario.tenant.id, entity: 'ReportSchedule', entityId: created.body.data.id, action: 'UPDATE' },
      });
      expect(audit?.description).toContain('someone@client.example');

      await seed();
      await http.post(`/report-schedules/${created.body.data.id}/run`);
      const external = sent.find((mail) => mail.to === 'someone@client.example');
      expect(external?.context).toMatchObject({ reportUrl: null, external: true, workspace: scenario.tenant.name });
      const internal = sent.find((mail) => mail.to === scenario.recruiter.email);
      expect(internal?.context).toMatchObject({ external: false });
      expect(internal?.context?.reportUrl).toEqual(expect.stringContaining('/reports/'));
    });

    it('runs as the owner, in the owner’s own scope', async () => {
      await seed();
      const recruiter = await signInAs(scenario.recruiter.email);
      const report = await recruiter.post('/saved-reports', {
        body: { name: 'My placements', definition: { entity: 'placements', groupBy: { field: 'client' }, measures: [{ fn: 'count' }] } },
      });
      expect(report.status).toBe(201);
      const created = await recruiter.post('/report-schedules', {
        body: { name: 'Mine', source: 'saved', savedReportId: report.body.data.id, format: 'csv', frequency: 'daily', recipients: [scenario.admin.email] },
      });
      expect(created.status).toBe(201);
      const run = await recruiter.post(`/report-schedules/${created.body.data.id}/run`);
      expect(run.body.data).toMatchObject({ status: 'SENT', rowCount: 1 });
      const csv = sent[0]!.attachments![0]!.content.toString('utf8');
      expect(csv).toContain('Acme,1');
      expect(csv).not.toContain('Globex');
    });

    it('lets only the owner edit; company-wide reporters may pause', async () => {
      const recruiter = await signInAs(scenario.recruiter.email);
      const created = await recruiter.post('/report-schedules', {
        body: { ...weekly([scenario.recruiter.email]), reportKey: 'recruiter_activity' },
      });
      expect(created.status).toBe(201);
      const id = created.body.data.id;

      expect((await http.get('/report-schedules')).body.data.map((item: { id: string }) => item.id)).toEqual([id]);
      expect((await http.patch(`/report-schedules/${id}`, { body: { name: 'Hijacked' } })).status).toBe(403);
      expect((await http.post(`/report-schedules/${id}/run`)).status).toBe(403);
      const paused = await http.post(`/report-schedules/${id}/pause`);
      expect(paused.body.data).toMatchObject({ status: 'paused', nextRunAt: null });
      expect((await http.post(`/report-schedules/${id}/resume`)).status).toBe(403);

      const resumed = await recruiter.post(`/report-schedules/${id}/resume`);
      expect(resumed.body.data.status).toBe('active');
      const renamed = await recruiter.patch(`/report-schedules/${id}`, { body: { frequency: 'monthly', dayOfMonth: 3, hour: 17 } });
      expect(renamed.body.data.description).toBe('Monthly on day 3 at 17:00 (Asia/Kolkata)');
      expect((await recruiter.patch(`/report-schedules/${id}`, { body: { frequency: 'weekly', dayOfWeek: null } })).status).toBe(422);

      const other = await createTenantScenario();
      const foreign = await signInAs(other.admin.email);
      expect((await foreign.get(`/report-schedules/${id}`)).status).toBe(404);
      expect((await foreign.post(`/report-schedules/${id}/pause`)).status).toBe(404);
      expect((await foreign.get('/report-schedules')).body.data).toHaveLength(0);

      expect((await recruiter.delete(`/report-schedules/${id}`)).status).toBe(204);
      expect((await recruiter.get(`/report-schedules/${id}`)).status).toBe(404);
    });

    it('claims each due slot once, skips empty reports and honours preferences', async () => {
      const prisma = getSystemPrisma();
      const delivery = testApp.app.get(ReportDeliveryService);
      // Nothing seeded yet: the report is empty and skip-if-empty is on.
      const created = await http.post('/report-schedules', { body: weekly([scenario.recruiter.email]) });
      const id = created.body.data.id;
      await prisma.reportSchedule.update({ where: { id }, data: { nextRunAt: new Date(Date.now() - 60_000) } });

      const first = await delivery.sweep();
      expect(first).toMatchObject({ due: 1, skipped: 1 });
      expect((await delivery.sweep()).due).toBe(0);
      const schedule = await prisma.reportSchedule.findUniqueOrThrow({ where: { id } });
      expect(schedule.nextRunAt!.getTime()).toBeGreaterThan(Date.now());
      expect(sent).toHaveLength(0);

      // Data now, but the only recipient turned scheduled-report emails off.
      await seed();
      await prisma.user.update({
        where: { id: scenario.recruiter.id },
        data: { notificationPreferences: { report_delivery: { email: false, inApp: true } } },
      });
      const optedOut = await http.post(`/report-schedules/${id}/run`);
      expect(optedOut.body.data).toMatchObject({ status: 'SKIPPED' });
      expect(optedOut.body.data.error).toContain('turned off');
      expect(sent).toHaveLength(0);
    });

    it('pauses a schedule whose owner was deactivated', async () => {
      const prisma = getSystemPrisma();
      const recruiter = await signInAs(scenario.recruiter.email);
      const created = await recruiter.post('/report-schedules', { body: { ...weekly([scenario.admin.email]), reportKey: 'recruiter_activity' } });
      await prisma.reportSchedule.update({ where: { id: created.body.data.id }, data: { nextRunAt: new Date(Date.now() - 60_000) } });
      await prisma.user.update({ where: { id: scenario.recruiter.id }, data: { status: 'SUSPENDED' } });

      const result = await testApp.app.get(ReportDeliveryService).sweep();
      expect(result).toMatchObject({ due: 1, failed: 1 });
      const schedule = await prisma.reportSchedule.findUniqueOrThrow({ where: { id: created.body.data.id } });
      expect(schedule.status).toBe('paused');
      const [last] = await prisma.reportDelivery.findMany({ where: { scheduleId: schedule.id } });
      expect(last).toMatchObject({ status: 'FAILED' });
      expect(last!.error).toContain('no longer an active user');
      expect(sent).toHaveLength(0);
    });
  });
});
