import { zonedDayKey } from '@talentflow/types';

import { requestContext } from '@/common/request-context';
import { MetricsRollupService, addDaysKey } from '@/modules/metrics/metrics-rollup.service';
import { MetricsService, type Evaluation } from '@/modules/metrics/metrics.service';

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
 * The metrics layer (Phase 4, Module 1).
 *
 * Every number on a dashboard, report or goal comes through one query
 * endpoint. These specs pin down what that number may contain:
 *
 * - **Scope.** `report:view_own` sees the caller's own facts,
 *   `report:view_team` adds the teams the caller leads, and `report:view_all`
 *   sees the whole workspace. Asking for more than you hold is a 403.
 * - **Isolation.** Another workspace's facts never appear in a total.
 * - **Revenue.** Money metrics also need `report:revenue`.
 * - **Consistency.** The live query, the daily rollup and the drill-down list
 *   agree with each other, because all three wrap the same fact SQL.
 */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

describe('Metrics (e2e)', () => {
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

  async function logCall(
    tenantId: string,
    userId: string,
    at: Date,
    candidateId: string,
  ): Promise<void> {
    await getSystemPrisma().activity.create({
      data: {
        tenantId,
        type: 'CALL',
        subject: 'Call',
        occurredAt: at,
        entityType: 'CANDIDATE',
        entityId: candidateId,
        candidateId,
        createdById: userId,
      },
    });
  }

  async function value(query: string): Promise<number | null> {
    const response = await http.get(`/metrics/query?${query}`);
    expect(response.status).toBe(200);
    return response.body.data.results[0].value as number | null;
  }

  /**
   * Account manager Ann leads a team with member Max. Calls: recruiter ×2,
   * admin ×1, Ann ×1, Max ×1, plus one in another workspace.
   */
  async function seedCalls() {
    const tenantId = scenario.tenant.id;
    const [ann, max] = await Promise.all([
      createUser({ tenantId, roleKey: 'ACCOUNT_MANAGER', firstName: 'Ann', lastName: 'Lead' }),
      createUser({ tenantId, roleKey: 'RECRUITER', firstName: 'Max', lastName: 'Member' }),
    ]);
    const prisma = getSystemPrisma();
    const team = await prisma.team.create({
      data: { tenantId, name: 'Delivery', leaderId: ann.id },
    });
    await prisma.teamMember.create({ data: { tenantId, teamId: team.id, userId: max.id } });

    const candidate = await createCandidate(tenantId);
    const now = Date.now();
    await logCall(tenantId, scenario.recruiter.id, new Date(now - HOUR), candidate.id);
    await logCall(tenantId, scenario.recruiter.id, new Date(now - 2 * DAY), candidate.id);
    await logCall(tenantId, scenario.admin.id, new Date(now - 3 * DAY), candidate.id);
    await logCall(tenantId, ann.id, new Date(now - 4 * DAY), candidate.id);
    await logCall(tenantId, max.id, new Date(now - 5 * DAY), candidate.id);

    const other = await createTenantScenario();
    const foreignCandidate = await createCandidate(other.tenant.id);
    await logCall(other.tenant.id, other.admin.id, new Date(now - HOUR), foreignCandidate.id);

    return { ann, max, team, other };
  }

  describe('scope', () => {
    it('gives each caller the widest scope they hold, and no wider', async () => {
      const { ann, max, team } = await seedCalls();

      const tenant = await http.get('/metrics/query?metrics=calls_logged&period=last_30_days');
      expect(tenant.body.data.scope).toBe('tenant');
      expect(tenant.body.data.results[0].value).toBe(5);

      // Filters narrow inside the scope.
      expect(await value(`metrics=calls_logged&period=last_30_days&teamIds=${team.id}`)).toBe(1);
      expect(
        await value(`metrics=calls_logged&period=last_30_days&userIds=${scenario.recruiter.id}`),
      ).toBe(2);

      await signInAs(scenario.recruiter.email);
      const own = await http.get('/metrics/query?metrics=calls_logged&period=last_30_days');
      expect(own.body.data.scope).toBe('own');
      expect(own.body.data.results[0].value).toBe(2);
      expect((await http.get('/metrics/query?metrics=calls_logged&scope=team')).status).toBe(403);
      expect((await http.get('/metrics/query?metrics=calls_logged&scope=tenant')).status).toBe(403);
      expect(
        (await http.get(`/metrics/query?metrics=calls_logged&userIds=${scenario.admin.id}`)).status,
      ).toBe(403);

      const annUser = await getSystemPrisma().user.findUniqueOrThrow({ where: { id: ann.id } });
      await signInAs(annUser.email);
      const teamScope = await http.get('/metrics/query?metrics=calls_logged&period=last_30_days');
      expect(teamScope.body.data.scope).toBe('team');
      expect(teamScope.body.data.results[0].value).toBe(2);
      expect(await value('metrics=calls_logged&period=last_30_days&scope=own')).toBe(1);
      expect(await value(`metrics=calls_logged&period=last_30_days&userIds=${max.id}`)).toBe(1);
      expect((await http.get('/metrics/query?metrics=calls_logged&scope=tenant')).status).toBe(403);
    });

    it('applies the same scope to drill-down records', async () => {
      await seedCalls();
      await signInAs(scenario.recruiter.email);
      const records = await http.get('/metrics/calls_logged/records?period=last_30_days');
      expect(records.status).toBe(200);
      expect(records.body.data.meta.total).toBe(2);
      expect(
        records.body.data.items.every(
          (row: { user: { id: string } }) => row.user.id === scenario.recruiter.id,
        ),
      ).toBe(true);
    });

    it('never counts another workspace, even when filtered to its ids', async () => {
      const { other } = await seedCalls();
      expect(
        await value(`metrics=calls_logged&period=last_30_days&userIds=${other.admin.id}`),
      ).toBe(0);
      const records = await http.get(
        `/metrics/calls_logged/records?period=last_30_days&userIds=${other.admin.id}`,
      );
      expect(records.body.data.meta.total).toBe(0);
    });

    it('404s an unknown metric and 422s a malformed query', async () => {
      expect((await http.get('/metrics/not_a_metric/records')).status).toBe(404);
      expect((await http.get('/metrics/query?metrics=not_a_metric')).status).toBe(422);
      expect((await http.get('/metrics/query')).status).toBe(422);
    });
  });

  describe('revenue', () => {
    async function seedPlacement(currency: string, feeCents: number, startDate: Date) {
      const tenantId = scenario.tenant.id;
      const client = await createClient(tenantId, { name: `Client ${currency}` });
      const job = await createJob(tenantId, { clientId: client.id, status: 'OPEN' });
      const candidate = await createCandidate(tenantId);
      const application = await createApplication({
        tenantId,
        jobId: job.id,
        candidateId: candidate.id,
        stageId: scenario.stages[0]!,
      });
      return getSystemPrisma().placement.create({
        data: {
          tenantId,
          applicationId: application.id,
          clientId: client.id,
          jobId: job.id,
          recruiterId: scenario.recruiter.id,
          status: 'ACTIVE',
          startDate,
          feeCents,
          currency,
          ratePeriod: 'ANNUAL',
        },
      });
    }

    it('converts fees into the reporting currency and flags a missing rate', async () => {
      const startDate = new Date(Date.now() - 3 * DAY);
      await seedPlacement('USD', 2_000_000, startDate);
      await seedPlacement('EUR', 1_000_000, startDate);

      // No EUR rate yet: 1.0 is used and the drill-down says so.
      expect(await value('metrics=placement_fees&period=last_30_days')).toBe(3_000_000);
      const before = await http.get('/metrics/placement_fees/records?period=last_30_days');
      const eur = before.body.data.items.find(
        (row: { originalCurrency: string }) => row.originalCurrency === 'EUR',
      );
      expect(eur.missingRate).toBe(true);

      const month = zonedDayKey(startDate, 'UTC').slice(0, 7);
      expect(
        (await http.put('/exchange-rates', { body: { month, fromCurrency: 'EUR', rate: 1.1 } }))
          .status,
      ).toBe(200);
      expect(await value('metrics=placement_fees&period=last_30_days')).toBe(3_100_000);
      const after = await http.get('/metrics/placement_fees/records?period=last_30_days');
      expect(after.body.data.totalValue).toBe(3_100_000);
      expect(after.body.data.items.every((row: { missingRate: boolean }) => !row.missingRate)).toBe(
        true,
      );
    });

    it('withholds money metrics from callers without report:revenue', async () => {
      await seedPlacement('USD', 2_000_000, new Date(Date.now() - DAY));
      await signInAs(scenario.recruiter.email);

      expect((await http.get('/metrics/query?metrics=placement_fees')).status).toBe(403);
      expect((await http.get('/metrics/query?metrics=placements,placement_fees')).status).toBe(403);
      expect((await http.get('/metrics/placement_fees/records')).status).toBe(403);
      // The count of placements is not money.
      expect(await value('metrics=placements&period=last_30_days')).toBe(1);

      const catalogue = await http.get('/metrics/catalogue');
      const fees = catalogue.body.data.find((item: { id: string }) => item.id === 'placement_fees');
      expect(fees.available).toBe(false);
    });
  });

  describe('consistency', () => {
    it('returns the same numbers live, from the rollup and from the drill-down', async () => {
      const { team } = await seedCalls();
      const tenantId = scenario.tenant.id;
      const prisma = getSystemPrisma();
      await prisma.deal.create({
        data: { tenantId, name: 'Deal', ownerId: scenario.admin.id, valueCents: 10_000 },
      });

      const metrics = testApp.app.get(MetricsService);
      const rollups = testApp.app.get(MetricsRollupService);
      // Service calls outside HTTP need the tenant context a request would set.
      await requestContext.runInTenant(tenantId, async () => {
        const { calendar, settings } = await metrics.calendarFor(tenantId, 'tenant');
        const today = zonedDayKey(new Date(), calendar.timezone);
        await rollups.refresh(tenantId, addDaysKey(today, -40, calendar.timezone), today);
        const coverage = await rollups.coverage(tenantId);
        expect(coverage?.coveredTo).toBeDefined();

        const metricIds = ['calls_logged', 'deals_created', 'candidates_contacted'];
        const base: Evaluation = {
          tenantId,
          metricIds,
          range: metrics.range('last_30_days', calendar),
          comparison: null,
          calendar,
          settings,
          scope: { userIds: null },
          filters: {},
          granularity: 'day',
          groupBy: null,
          limit: 20,
        };

        for (const variant of [
          {},
          { groupBy: 'user' as const, granularity: null },
          { filters: { teamIds: [team.id] } },
          { scope: { userIds: [scenario.recruiter.id] } },
        ]) {
          const live = await metrics.evaluate({ ...base, ...variant, path: 'live' });
          const rolled = await metrics.evaluate({ ...base, ...variant, path: 'rollup' });
          expect(live.source).toBe('live');
          expect(rolled.source).not.toBe('live');
          expect(rolled.results).toEqual(live.results);
        }

        const live = await metrics.evaluate({ ...base, path: 'live' });
        expect(live.results.map((result) => result.value)).toEqual([5, 1, 1]);
        const series = live.results[0]!.series ?? [];
        expect(series.reduce((sum, point) => sum + (point.value ?? 0), 0)).toBe(5);

        for (const result of live.results) {
          const records = await http.get(
            `/metrics/${result.metricId}/records?period=last_30_days&pageSize=200`,
          );
          expect(records.body.data.meta.total).toBe(result.value);
        }
      });
    });

    it('serves the HTTP query from the cache until a write bumps the version', async () => {
      await seedCalls();
      const first = await http.get('/metrics/query?metrics=calls_logged&period=last_30_days');
      expect(first.body.data.cached).toBe(false);
      const second = await http.get('/metrics/query?metrics=calls_logged&period=last_30_days');
      expect(second.body.data.cached).toBe(true);

      // A write through the API (not the raw test client) invalidates.
      const candidate = await createCandidate(scenario.tenant.id);
      const created = await http.post('/activities', {
        body: {
          type: 'CALL',
          subject: 'Follow-up',
          entityType: 'CANDIDATE',
          entityId: candidate.id,
        },
      });
      expect(created.status).toBe(201);
      const third = await http.get('/metrics/query?metrics=calls_logged&period=last_30_days');
      expect(third.body.data.cached).toBe(false);
      expect(third.body.data.results[0].value).toBe(6);
    });
  });

  describe('rollup administration', () => {
    it('reports coverage and accepts a backfill from an admin only', async () => {
      expect((await http.get('/metrics/rollups')).status).toBe(200);
      expect((await http.post('/metrics/backfill', { body: {} })).status).toBe(202);

      // Wait for the worker: a backfill still running when this suite's app
      // shuts down leaves an orphaned transaction that blocks the next suite's
      // TRUNCATE until the transaction times out.
      let covered: { coveredTo: string | null } | null = null;
      for (let attempt = 0; attempt < 120 && !covered?.coveredTo; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        covered = (await http.get('/metrics/rollups')).body.data;
      }
      expect(covered?.coveredTo).toBeTruthy();

      await signInAs(scenario.recruiter.email);
      expect((await http.get('/metrics/rollups')).status).toBe(403);
      expect((await http.post('/metrics/backfill', { body: {} })).status).toBe(403);
    });
  });
});
