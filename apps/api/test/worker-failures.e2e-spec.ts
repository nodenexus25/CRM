import { getQueueToken } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { Queue } from 'bullmq';

import { QUEUE_NAMES, type EmailJob } from '@/infra/queue/queue.constants';

import { createTenantScenario, createUser, TEST_PASSWORD, type TenantScenario } from './factories';
import { disconnectTestDatabases, getSystemPrisma, resetDatabase } from './utils/db';
import { createTestApp, type TestApp } from './utils/test-app';
import { TestHttpClient } from './utils/test-http';

/**
 * Background worker failures (Phase 4 close-out).
 *
 * The real `email` worker runs in-process. A job naming a template that does not
 * exist throws on every attempt, which is what a poison job looks like: each
 * retry is logged as a warning, the last attempt as an error, and the job lands
 * in `dead_letter_jobs`, which only platform super admins can read and resolve.
 */

interface DeadLetterShape {
  id: string;
  queue: string;
  jobId: string;
  jobName: string;
  tenant: { id: string; name: string } | null;
  attemptsMade: number;
  maxAttempts: number;
  errorName: string;
  errorMessage: string;
  resolvedAt: string | null;
}

const RECIPIENT = 'poison-recipient@example.test';

describe('Worker failures (e2e)', () => {
  let testApp: TestApp;
  let http: TestHttpClient;
  let scenario: TenantScenario;
  let queue: Queue<EmailJob>;

  beforeAll(async () => {
    testApp = await createTestApp();
    queue = testApp.app.get(getQueueToken(QUEUE_NAMES.email));
  });

  beforeEach(async () => {
    await resetDatabase();
    scenario = await createTenantScenario();
    http = new TestHttpClient(testApp.server, testApp.prefix);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await testApp.close();
    await disconnectTestDatabases();
  });

  async function waitForDeadLetter(jobId: string, timeoutMs = 20_000) {
    const prisma = getSystemPrisma();
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const row = await prisma.deadLetterJob.findFirst({ where: { queue: QUEUE_NAMES.email, jobId } });
      if (row) return row;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`Job ${jobId} was never dead-lettered`);
  }

  /** A job that throws on every attempt (the template file does not exist). */
  async function addPoisonJob(attempts: number): Promise<string> {
    const jobId = `poison-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    await queue.add(
      'send',
      {
        to: RECIPIENT,
        subject: 'Never delivered',
        template: 'no-such-template' as EmailJob['template'],
        tenantId: scenario.tenant.id,
      },
      { jobId, attempts, backoff: { type: 'fixed', delay: 10 } },
    );
    return jobId;
  }

  it('logs each retry, dead-letters after the last attempt, and keeps PII out of both', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn');
    const error = jest.spyOn(Logger.prototype, 'error');

    const jobId = await addPoisonJob(3);
    const row = await waitForDeadLetter(jobId);

    expect(row).toMatchObject({
      queue: 'email',
      jobId,
      jobName: 'send',
      tenantId: scenario.tenant.id,
      attemptsMade: 3,
      maxAttempts: 3,
      resolvedAt: null,
    });
    expect(row.errorMessage.length).toBeGreaterThan(0);

    const retries = warn.mock.calls.map((call) => String(call[0])).filter((line) => line.includes(jobId));
    expect(retries).toHaveLength(2);
    expect(retries[0]).toContain('will retry');
    expect(retries[0]).toContain('attempt=1/3');

    const finals = error.mock.calls.map((call) => String(call[0])).filter((line) => line.includes(jobId));
    expect(finals).toHaveLength(1);
    expect(finals[0]).toContain('dead-lettered');
    expect(finals[0]).toContain(`queue=email job=${jobId} name=send tenant=${scenario.tenant.id} attempt=3/3`);

    // No payload in the logs or on the row: the recipient never appears.
    for (const line of [...retries, ...finals, row.errorMessage]) {
      expect(line).not.toContain(RECIPIENT);
    }
  });

  it('dead-letters a single-attempt job on its first failure', async () => {
    const jobId = await addPoisonJob(1);
    const row = await waitForDeadLetter(jobId);
    expect(row.attemptsMade).toBe(1);
    expect(row.maxAttempts).toBe(1);
  });

  it('shows dead letters to super admins only, across workspaces, and lets them resolve one', async () => {
    const jobId = await addPoisonJob(1);
    const row = await waitForDeadLetter(jobId);

    // A tenant admin holds every workspace permission, but this is platform data.
    await http.login(scenario.admin.email, TEST_PASSWORD);
    expect((await http.get('/admin/dead-letters')).status).toBe(403);
    expect((await http.post(`/admin/dead-letters/${row.id}/resolve`, { body: {} })).status).toBe(403);
    http.clearCookies();

    const other = await createTenantScenario();
    const platform = await createUser({
      tenantId: other.tenant.id,
      email: 'platform-admin@example.test',
      roleKey: 'TENANT_ADMIN',
      isSuperAdmin: true,
    });
    await http.login(platform.email, TEST_PASSWORD);

    const open = await http.get('/admin/dead-letters');
    expect(open.status).toBe(200);
    const items = (open.body.data as { items: DeadLetterShape[] }).items;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: row.id,
      queue: 'email',
      jobId,
      tenant: { id: scenario.tenant.id, name: scenario.tenant.name },
      attemptsMade: 1,
      maxAttempts: 1,
      resolvedAt: null,
    });

    const resolved = await http.post(`/admin/dead-letters/${row.id}/resolve`, { body: {} });
    expect(resolved.status).toBe(200);
    expect(((await http.get('/admin/dead-letters')).body.data as { items: unknown[] }).items).toHaveLength(0);
    const history = await http.get('/admin/dead-letters?status=resolved');
    expect((history.body.data as { items: DeadLetterShape[] }).items[0]?.resolvedAt).not.toBeNull();

    expect((await http.post('/admin/dead-letters/missing-id/resolve', { body: {} })).status).toBe(404);
  });
});
