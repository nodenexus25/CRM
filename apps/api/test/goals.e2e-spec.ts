import { zonedDayKey } from '@talentflow/types';

import { GoalNotifierService } from '@/modules/goals/goal-notifier.service';

import {
  createApplication,
  createCandidate,
  createClient,
  createJob,
  createTenantScenario,
  createUser,
  TEST_PASSWORD,
  type TenantScenario,
} from './factories';
import { disconnectTestDatabases, getSystemPrisma, resetDatabase } from './utils/db';
import { createTestApp, type TestApp } from './utils/test-app';
import { TestHttpClient } from './utils/test-http';

/**
 * Goals & targets (Phase 4, Module 4).
 *
 * - Progress is the metrics layer's number for the assignee and period.
 * - One goal per assignee × metric × period; ratios and "lower is better"
 *   metrics cannot be goals.
 * - Visibility follows reporting scope; revenue goals need `report:revenue`.
 * - Bulk assignment, copy-forward, and claim-once notifications.
 */

const HOUR = 3_600_000;

describe('Goals (e2e)', () => {
  let testApp: TestApp;
  let http: TestHttpClient;
  let scenario: TenantScenario;
  let today: string;

  beforeAll(async () => {
    testApp = await createTestApp();
  });

  beforeEach(async () => {
    await resetDatabase();
    scenario = await createTenantScenario();
    http = new TestHttpClient(testApp.server, testApp.prefix);
    await http.login(scenario.admin.email, TEST_PASSWORD);
    today = zonedDayKey(new Date(), 'UTC');
  });

  afterAll(async () => {
    await testApp.close();
    await disconnectTestDatabases();
  });

  async function signInAs(email: string): Promise<void> {
    http = new TestHttpClient(testApp.server, testApp.prefix);
    expect((await http.login(email, TEST_PASSWORD)).status).toBe(200);
  }

  async function submitAs(userId: string, at = new Date(Date.now() - HOUR), tenant = scenario) {
    const tenantId = tenant.tenant.id;
    const client = await createClient(tenantId);
    const job = await createJob(tenantId, { clientId: client.id, status: 'OPEN' });
    const candidate = await createCandidate(tenantId);
    const application = await createApplication({ tenantId, jobId: job.id, candidateId: candidate.id, stageId: tenant.stages[0]! });
    await getSystemPrisma().application.update({ where: { id: application.id }, data: { submittedAt: at, submittedById: userId } });
  }

  async function createGoal(body: Record<string, unknown>) {
    return http.post('/goals', { body: { metricId: 'submissions', period: 'month', date: today, target: 10, ...body } });
  }

  describe('setting goals', () => {
    it('sets a user goal and reports progress from the metrics layer', async () => {
      await submitAs(scenario.recruiter.id);
      await submitAs(scenario.recruiter.id);
      await submitAs(scenario.admin.id);

      const created = await createGoal({ userId: scenario.recruiter.id, target: 4 });
      expect(created.status).toBe(201);
      expect(created.body.data).toMatchObject({
        metricId: 'submissions',
        period: 'month',
        assignee: { type: 'user', id: scenario.recruiter.id },
        target: 4,
        actual: 2,
      });

      const metric = await http.get(`/metrics/query?metrics=submissions&period=this_month&userIds=${scenario.recruiter.id}&clock=tenant`);
      expect(metric.body.data.results[0].value).toBe(created.body.data.actual);

      expect((await createGoal({ userId: scenario.recruiter.id, target: 6 })).status).toBe(409);
    });

    it('rejects metrics that cannot be goals and assignees from elsewhere', async () => {
      expect((await createGoal({ userId: scenario.recruiter.id, metricId: 'submission_to_interview_rate' })).status).toBe(422);
      expect((await createGoal({ userId: scenario.recruiter.id, metricId: 'time_to_fill' })).status).toBe(422);
      expect((await createGoal({})).status).toBe(422);

      const other = await createTenantScenario();
      expect((await createGoal({ userId: other.recruiter.id })).status).toBe(404);
    });

    it('measures a team goal over the team’s members', async () => {
      const tenantId = scenario.tenant.id;
      const max = await createUser({ tenantId, roleKey: 'RECRUITER', firstName: 'Max', lastName: 'Member' });
      const prisma = getSystemPrisma();
      const team = await prisma.team.create({ data: { tenantId, name: 'Delivery', leaderId: scenario.admin.id } });
      await prisma.teamMember.createMany({
        data: [
          { tenantId, teamId: team.id, userId: scenario.recruiter.id },
          { tenantId, teamId: team.id, userId: max.id },
        ],
      });
      await submitAs(scenario.recruiter.id);
      await submitAs(max.id);
      await submitAs(max.id);
      await submitAs(scenario.admin.id); // not a member

      const created = await createGoal({ teamId: team.id, target: 5 });
      expect(created.status).toBe(201);
      expect(created.body.data).toMatchObject({ assignee: { type: 'team', id: team.id, name: 'Delivery' }, actual: 3 });
    });

    it('changes a target and removes a goal', async () => {
      const created = await createGoal({ userId: scenario.recruiter.id });
      const id = created.body.data.id;
      const patched = await http.patch(`/goals/${id}`, { body: { target: 25 } });
      expect(patched.status).toBe(200);
      expect(patched.body.data.target).toBe(25);
      expect((await http.delete(`/goals/${id}`)).status).toBe(200);
      expect((await http.get(`/goals/${id}`)).status).toBe(404);
    });
  });

  describe('visibility', () => {
    it('shows a recruiter their own goals only, read-only', async () => {
      await createGoal({ userId: scenario.recruiter.id });
      const adminGoal = await createGoal({ userId: scenario.admin.id });

      await signInAs(scenario.recruiter.email);
      const list = await http.get('/goals');
      expect(list.status).toBe(200);
      expect(list.body.data.items.map((item: { assignee: { id: string } }) => item.assignee.id)).toEqual([scenario.recruiter.id]);
      expect((await http.get(`/goals/${adminGoal.body.data.id}`)).status).toBe(404);
      expect((await createGoal({ userId: scenario.recruiter.id, metricId: 'calls_logged' })).status).toBe(403);
      expect((await http.patch(`/goals/${adminGoal.body.data.id}`, { body: { target: 1 } })).status).toBe(403);
    });

    it('hides revenue goals from callers without report:revenue', async () => {
      await createGoal({ userId: scenario.recruiter.id, metricId: 'placement_fees', target: 5_000_000 });
      await createGoal({ userId: scenario.recruiter.id });

      await signInAs(scenario.recruiter.email);
      const list = await http.get('/goals');
      expect(list.body.data.items).toHaveLength(1);
      expect(list.body.data.hiddenCount).toBe(1);
      const metrics = await http.get('/goals/metrics');
      expect(metrics.body.data.some((option: { id: string }) => option.id === 'placement_fees')).toBe(false);
    });

    it('never shows another workspace’s goals', async () => {
      const other = await createTenantScenario();
      const foreign = new TestHttpClient(testApp.server, testApp.prefix);
      await foreign.login(other.admin.email, TEST_PASSWORD);
      const theirs = await foreign.post('/goals', {
        body: { metricId: 'submissions', period: 'month', date: today, target: 3, userId: other.recruiter.id },
      });
      expect(theirs.status).toBe(201);

      expect((await http.get(`/goals/${theirs.body.data.id}`)).status).toBe(404);
      expect((await http.patch(`/goals/${theirs.body.data.id}`, { body: { target: 1 } })).status).toBe(404);
      expect((await http.get('/goals')).body.data.items).toHaveLength(0);
    });
  });

  describe('bulk and copy-forward', () => {
    it('assigns a goal to everyone in a role, skipping or overwriting existing ones', async () => {
      const tenantId = scenario.tenant.id;
      await createUser({ tenantId, roleKey: 'RECRUITER', firstName: 'Second', lastName: 'Recruiter' });
      const roleId = scenario.roles.get('RECRUITER')!;
      const body = { metricId: 'submissions', period: 'month', date: today, target: 8, roleId };

      const first = await http.post('/goals/bulk', { body });
      expect(first.status).toBe(201);
      expect(first.body.data).toEqual({ created: 2, updated: 0, skipped: 0 });
      expect((await http.post('/goals/bulk', { body })).body.data).toEqual({ created: 0, updated: 0, skipped: 2 });
      expect((await http.post('/goals/bulk', { body: { ...body, target: 12, overwrite: true } })).body.data).toEqual({
        created: 0,
        updated: 2,
        skipped: 0,
      });
      const list = await http.get('/goals');
      expect(list.body.data.items.every((item: { target: number }) => item.target === 12)).toBe(true);
    });

    it('copies a period’s goals into the next one', async () => {
      await createGoal({ userId: scenario.recruiter.id, target: 7 });
      await createGoal({ userId: scenario.admin.id, target: 9 });

      const copied = await http.post('/goals/copy-forward', { body: { period: 'month', date: today } });
      expect(copied.status).toBe(201);
      expect(copied.body.data).toMatchObject({ created: 2, skipped: 0 });

      const nextDay = copied.body.data.periodStart.slice(0, 10);
      const next = await http.get(`/goals?date=${nextDay}`);
      expect(next.body.data.items.map((item: { target: number }) => item.target).sort()).toEqual([7, 9]);
      expect(next.body.data.items.every((item: { status: string }) => item.status === 'not_started')).toBe(true);

      expect((await http.post('/goals/copy-forward', { body: { period: 'month', date: today } })).body.data).toMatchObject({
        created: 0,
        skipped: 2,
      });
    });
  });

  describe('notifications', () => {
    it('warns once when a goal is behind past the halfway point, and summarises once at period end', async () => {
      await submitAs(scenario.recruiter.id);
      const created = await createGoal({ userId: scenario.recruiter.id, period: 'week', target: 20 });
      const start = new Date(created.body.data.periodStart).getTime();
      const end = new Date(created.body.data.periodEnd).getTime();
      const notifier = testApp.app.get(GoalNotifierService);
      const tenantId = scenario.tenant.id;
      const notifications = () =>
        getSystemPrisma().notification.findMany({ where: { tenantId, userId: scenario.recruiter.id }, orderBy: { createdAt: 'asc' } });

      // Before halfway nothing is sent, however far behind.
      expect(await notifier.checkTenant(tenantId, new Date(start + (end - start) * 0.3))).toEqual({ atRisk: 0, summaries: 0 });

      const midway = new Date(start + (end - start) * 0.6);
      expect(await notifier.checkTenant(tenantId, midway)).toEqual({ atRisk: 1, summaries: 0 });
      expect(await notifier.checkTenant(tenantId, midway)).toEqual({ atRisk: 0, summaries: 0 });

      const after = new Date(end + HOUR);
      expect(await notifier.checkTenant(tenantId, after)).toEqual({ atRisk: 0, summaries: 1 });
      expect(await notifier.checkTenant(tenantId, after)).toEqual({ atRisk: 0, summaries: 0 });

      const sent = await notifications();
      expect(sent.map((row) => row.type)).toEqual(['goal.at_risk', 'goal.summary']);
      expect(sent[0]!.title).toContain('Submissions goal is behind');
      expect(sent[1]!.title).toContain('missed');
    });

    it('respects notification preferences', async () => {
      await getSystemPrisma().user.update({
        where: { id: scenario.recruiter.id },
        data: { notificationPreferences: { goal_at_risk: { inApp: false, email: false } } },
      });
      const created = await createGoal({ userId: scenario.recruiter.id, period: 'week', target: 20 });
      const start = new Date(created.body.data.periodStart).getTime();
      const end = new Date(created.body.data.periodEnd).getTime();
      const notifier = testApp.app.get(GoalNotifierService);
      expect(await notifier.checkTenant(scenario.tenant.id, new Date(start + (end - start) * 0.6))).toEqual({ atRisk: 1, summaries: 0 });
      expect(await getSystemPrisma().notification.count({ where: { userId: scenario.recruiter.id } })).toBe(0);
    });
  });
});
