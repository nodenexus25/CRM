import { createTenantScenario, createUser, TEST_PASSWORD, type TenantScenario } from './factories';
import { disconnectTestDatabases, getSystemPrisma, resetDatabase } from './utils/db';
import { createTestApp, type TestApp } from './utils/test-app';
import { TestHttpClient } from './utils/test-http';

/**
 * Dashboards (Phase 4, Module 2).
 *
 * Four system dashboards ship in code; custom ones are private until a
 * dashboard manager shares them with roles or teams. A dashboard the caller
 * cannot see is a 404, exactly like a record in another workspace. Role
 * defaults decide where each role lands.
 */

const KPI = {
  id: 'calls',
  type: 'kpi',
  title: 'Calls',
  metrics: ['calls_logged'],
  layout: { x: 0, y: 0, w: 3, h: 2 },
};

describe('Dashboards (e2e)', () => {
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

  function roleId(key: 'RECRUITER' | 'TENANT_ADMIN' | 'VIEWER' | 'ACCOUNT_MANAGER' | 'RECRUITER_MANAGER'): string {
    const id = scenario.roles.get(key);
    if (!id) throw new Error(`No ${key} role`);
    return id;
  }

  async function createDashboard(body: Record<string, unknown> = {}) {
    const response = await http.post('/dashboards', { body: { name: 'My board', widgets: [KPI], ...body } });
    expect(response.status).toBe(201);
    return response.body.data as { id: string; visibility: string; canEdit: boolean };
  }

  it('lists the four system dashboards and lands each role on its own', async () => {
    const list = await http.get('/dashboards');
    expect(list.status).toBe(200);
    expect(list.body.data.filter((item: { system: boolean }) => item.system).map((item: { id: string }) => item.id)).toEqual([
      'system:recruiter',
      'system:recruiter_manager',
      'system:account_manager',
      'system:executive',
    ]);

    expect((await http.get('/dashboards/home')).body.data.id).toBe('system:executive');
    const detail = await http.get(`/dashboards/${encodeURIComponent('system:recruiter')}`);
    expect(detail.status).toBe(200);
    expect(detail.body.data.widgets.length).toBeGreaterThan(3);
    expect(detail.body.data.canEdit).toBe(false);

    await signInAs(scenario.recruiter.email);
    expect((await http.get('/dashboards/home')).body.data.id).toBe('system:recruiter');
  });

  it('refuses to change a system dashboard but lets anyone duplicate it', async () => {
    const id = encodeURIComponent('system:executive');
    expect((await http.patch(`/dashboards/${id}`, { body: { name: 'Mine now' } })).status).toBe(403);
    expect((await http.delete(`/dashboards/${id}`)).status).toBe(403);

    await signInAs(scenario.recruiter.email);
    const copy = await http.post(`/dashboards/${id}/duplicate`, { body: {} });
    expect(copy.status).toBe(201);
    expect(copy.body.data).toMatchObject({ name: 'Executive (copy)', system: false, visibility: 'private', canEdit: true });
    expect(copy.body.data.widgets.length).toBeGreaterThan(5);
  });

  it('validates widgets: breakdowns, units and counts', async () => {
    const bad = await http.post('/dashboards', {
      body: { name: 'Bad', widgets: [{ ...KPI, type: 'leaderboard', groupBy: 'source' }] },
    });
    expect(bad.status).toBe(422);

    const mixed = await http.post('/dashboards', {
      body: {
        name: 'Mixed',
        widgets: [{ ...KPI, type: 'trend', metrics: ['placements', 'placement_fees'], layout: { x: 0, y: 0, w: 6, h: 4 } }],
      },
    });
    expect(mixed.status).toBe(422);

    const duplicateIds = await http.post('/dashboards', { body: { name: 'Dupes', widgets: [KPI, KPI] } });
    expect(duplicateIds.status).toBe(422);

    expect((await http.post('/dashboards', { body: { name: 'x', widgets: [{ ...KPI, metrics: ['nope'] }] } })).status).toBe(422);
  });

  it('keeps a private dashboard to its owner until it is shared', async () => {
    await signInAs(scenario.recruiter.email);
    const board = await createDashboard();

    // A second recruiter cannot see it, edit it or delete it.
    const other = await createUser({ tenantId: scenario.tenant.id, roleKey: 'RECRUITER', firstName: 'Ola' });
    await signInAs(other.email);
    expect((await http.get(`/dashboards/${board.id}`)).status).toBe(404);
    expect((await http.patch(`/dashboards/${board.id}`, { body: { name: 'x' } })).status).toBe(404);
    expect((await http.get('/dashboards')).body.data.some((item: { id: string }) => item.id === board.id)).toBe(false);

    // Recruiters cannot share; dashboard managers can.
    await signInAs(scenario.recruiter.email);
    expect(
      (await http.put(`/dashboards/${board.id}/publish`, { body: { visibility: 'shared', roleIds: [roleId('RECRUITER')] } })).status,
    ).toBe(403);

    await signInAs(scenario.admin.email);
    expect(
      (await http.put(`/dashboards/${board.id}/publish`, { body: { visibility: 'shared', roleIds: [] } })).status,
    ).toBe(422);
    const shared = await http.put(`/dashboards/${board.id}/publish`, {
      body: { visibility: 'shared', roleIds: [roleId('RECRUITER')] },
    });
    expect(shared.status).toBe(200);
    expect(shared.body.data.publishedToRoles).toEqual([roleId('RECRUITER')]);

    await signInAs(other.email);
    const seen = await http.get(`/dashboards/${board.id}`);
    expect(seen.status).toBe(200);
    expect(seen.body.data.canEdit).toBe(false);
    expect((await http.patch(`/dashboards/${board.id}`, { body: { name: 'x' } })).status).toBe(403);

    // The owner can still edit their own.
    await signInAs(scenario.recruiter.email);
    const renamed = await http.patch(`/dashboards/${board.id}`, { body: { name: 'Renamed' } });
    expect(renamed.status).toBe(200);
    expect(renamed.body.data.name).toBe('Renamed');
  });

  it('shares with a team', async () => {
    const prisma = getSystemPrisma();
    const team = await prisma.team.create({ data: { tenantId: scenario.tenant.id, name: 'North' } });
    await prisma.teamMember.create({ data: { tenantId: scenario.tenant.id, teamId: team.id, userId: scenario.recruiter.id } });
    const board = await createDashboard();
    await http.put(`/dashboards/${board.id}/publish`, { body: { visibility: 'shared', teamIds: [team.id] } });

    await signInAs(scenario.recruiter.email);
    expect((await http.get(`/dashboards/${board.id}`)).status).toBe(200);
    const other = await createUser({ tenantId: scenario.tenant.id, roleKey: 'RECRUITER' });
    await signInAs(other.email);
    expect((await http.get(`/dashboards/${board.id}`)).status).toBe(404);
  });

  it('sets role home dashboards, custom or system', async () => {
    const board = await createDashboard({ name: 'Recruiter home' });
    // Not shared with recruiters yet, so it cannot be their default.
    expect(
      (await http.put(`/dashboards/${board.id}/role-defaults`, { body: { roleIds: [roleId('RECRUITER')] } })).status,
    ).toBe(422);
    await http.put(`/dashboards/${board.id}/publish`, { body: { visibility: 'shared', roleIds: [roleId('RECRUITER')] } });
    const set = await http.put(`/dashboards/${board.id}/role-defaults`, { body: { roleIds: [roleId('RECRUITER')] } });
    expect(set.status).toBe(200);
    expect(set.body.data.defaultForRoles).toEqual([roleId('RECRUITER')]);

    await signInAs(scenario.recruiter.email);
    expect((await http.get('/dashboards/home')).body.data.id).toBe(board.id);

    // A system dashboard can be a role's home too; it replaces the custom one.
    await signInAs(scenario.admin.email);
    const system = encodeURIComponent('system:recruiter_manager');
    expect((await http.put(`/dashboards/${system}/role-defaults`, { body: { roleIds: [roleId('RECRUITER')] } })).status).toBe(200);
    await signInAs(scenario.recruiter.email);
    expect((await http.get('/dashboards/home')).body.data.id).toBe('system:recruiter_manager');

    // Deleting a custom default sends its roles back to their system dashboard.
    await signInAs(scenario.admin.email);
    await http.put(`/dashboards/${board.id}/role-defaults`, { body: { roleIds: [roleId('RECRUITER')] } });
    expect((await http.delete(`/dashboards/${board.id}`)).status).toBe(200);
    await signInAs(scenario.recruiter.email);
    expect((await http.get('/dashboards/home')).body.data.id).toBe('system:recruiter');
  });

  it('returns 404 for a dashboard in another workspace, and rejects foreign roles', async () => {
    const other = await createTenantScenario();
    const foreign = await getSystemPrisma().dashboard.create({
      data: { tenantId: other.tenant.id, name: 'Theirs', ownerId: other.admin.id, widgets: [KPI] },
    });
    expect((await http.get(`/dashboards/${foreign.id}`)).status).toBe(404);
    expect((await http.patch(`/dashboards/${foreign.id}`, { body: { name: 'x' } })).status).toBe(404);
    expect((await http.delete(`/dashboards/${foreign.id}`)).status).toBe(404);
    expect((await http.post(`/dashboards/${foreign.id}/duplicate`, { body: {} })).status).toBe(404);
    expect((await http.get('/dashboards')).body.data.some((item: { id: string }) => item.id === foreign.id)).toBe(false);

    const mine = await createDashboard();
    const foreignRole = other.roles.get('RECRUITER')!;
    expect(
      (await http.put(`/dashboards/${mine.id}/publish`, { body: { visibility: 'shared', roleIds: [foreignRole] } })).status,
    ).toBe(404);
  });

  it('is unavailable without any report permission', async () => {
    const prisma = getSystemPrisma();
    const role = await prisma.role.create({
      data: { tenantId: scenario.tenant.id, name: 'No reports', isSystem: false, priority: 1 },
    });
    const user = await createUser({ tenantId: scenario.tenant.id });
    await prisma.userRole.create({ data: { tenantId: scenario.tenant.id, userId: user.id, roleId: role.id } });
    await signInAs(user.email);
    expect((await http.get('/dashboards')).status).toBe(403);
    expect((await http.get('/dashboards/home')).status).toBe(403);
  });
});
