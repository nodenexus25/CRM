import { AiService } from '@/modules/ai/ai.service';

import { createTenantScenario, TEST_PASSWORD, type TenantScenario } from './factories';
import { disconnectTestDatabases, resetDatabase } from './utils/db';
import { createTestApp, type TestApp } from './utils/test-app';
import { TestHttpClient } from './utils/test-http';

/**
 * Phase 6 / Module 0: the AI foundation. With no model configured (the test
 * environment), features answer offline and cost nothing; every call is logged
 * in its own workspace; the workspace switch turns everything off.
 */
describe('AI foundation (e2e)', () => {
  let testApp: TestApp;
  let alpha: TenantScenario;
  let beta: TenantScenario;

  beforeAll(async () => {
    testApp = await createTestApp();
  });

  beforeEach(async () => {
    await resetDatabase();
    alpha = await createTenantScenario({ name: 'Alpha AI' });
    beta = await createTenantScenario({ name: 'Beta AI' });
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

  it('reports the offline provider and logs offline answers for free', async () => {
    const admin = await signedIn(alpha.admin.email);
    const status = await admin.get('/ai/status');
    expect(status.status).toBe(200);
    expect(status.body.data).toMatchObject({
      enabled: true,
      workspaceEnabled: true,
      provider: 'heuristic',
      model: null,
      embeddings: { provider: 'local', model: 'local-hash-v1' },
      credits: { used: 0 },
      costs: { job_description: 5, candidate_summary: 2 },
    });

    const ai = testApp.app.get(AiService);
    const result = await ai.run({
      tenantId: alpha.tenant.id,
      feature: 'candidate_summary',
      model: async () => ({ data: 'never' }),
      heuristic: async () => 'offline answer',
    });
    expect(result).toMatchObject({ data: 'offline answer', provenance: { mode: 'heuristic', credits: 0 } });

    const requests = await admin.get('/ai/requests');
    expect(requests.status).toBe(200);
    expect(requests.body.data.items).toHaveLength(1);
    expect(requests.body.data.items[0]).toMatchObject({ feature: 'candidate_summary', mode: 'heuristic', credits: 0, status: 'ok' });

    // Another workspace sees none of it.
    const other = await signedIn(beta.admin.email);
    expect((await other.get('/ai/requests')).body.data.items).toHaveLength(0);
  });

  it('lets only admins read the log, and the switch turns AI off', async () => {
    const recruiter = await signedIn(alpha.recruiter.email);
    expect((await recruiter.get('/ai/status')).status).toBe(200);
    expect((await recruiter.get('/ai/requests')).status).toBe(403);

    const admin = await signedIn(alpha.admin.email);
    expect((await admin.patch('/workspace', { body: { settings: { aiEnabled: false } } })).status).toBe(200);
    expect((await admin.get('/ai/status')).body.data).toMatchObject({ enabled: false, workspaceEnabled: false });

    const ai = testApp.app.get(AiService);
    await expect(
      ai.run({ tenantId: alpha.tenant.id, feature: 'job_description', heuristic: async () => 'x' }),
    ).rejects.toThrow('turned off for this workspace');
    // The other workspace is unaffected.
    await expect(ai.run({ tenantId: beta.tenant.id, feature: 'job_description', heuristic: async () => 'y' })).resolves.toMatchObject({ data: 'y' });
  });
});
