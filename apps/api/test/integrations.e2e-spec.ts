import { fakeMailboxStore } from '@/modules/integrations/fake.provider';

import { createApplication, createCandidate, createJob, createTenantScenario, TEST_PASSWORD, type TenantScenario } from './factories';
import { disconnectTestDatabases, getSystemPrisma, resetDatabase } from './utils/db';
import { createTestApp, type TestApp } from './utils/test-app';
import { TestHttpClient } from './utils/test-http';

/**
 * Phase 6 / Module 5: Gmail / Outlook and calendar sync, through the fake
 * providers (no Google or Microsoft credentials in the e2e environment). The
 * fake authorize URL points straight back at our OAuth callback, so a
 * "consent" is one GET; sync and calendar pushes run on the real queue worker.
 */
describe('Mailbox and calendar sync (e2e)', () => {
  let testApp: TestApp;
  let scenario: TenantScenario;
  let http: TestHttpClient;

  beforeAll(async () => {
    testApp = await createTestApp();
  });

  beforeEach(async () => {
    await resetDatabase();
    fakeMailboxStore.reset();
    scenario = await createTenantScenario({ name: 'Sync Agency' });
    http = await signedIn(scenario.recruiter.email);
  });

  afterAll(async () => {
    await testApp.close();
    await disconnectTestDatabases();
  });

  async function signedIn(email: string): Promise<TestHttpClient> {
    const client = new TestHttpClient(testApp.server, testApp.prefix);
    expect((await client.login(email, TEST_PASSWORD)).status).toBe(200);
    return client;
  }

  async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, timeoutMs = 15_000): Promise<T> {
    const started = Date.now();
    for (;;) {
      const value = await read();
      if (done(value) || Date.now() - started > timeoutMs) return value;
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  }

  /** Starts a connect, then follows the fake authorize URL to our callback. */
  async function connect(client: TestHttpClient, provider = 'google'): Promise<{ id: string; emailAddress: string }> {
    const start = await client.post(`/integrations/mailboxes/${provider}/connect`);
    expect(start.status).toBe(200);
    const authorize = new URL(start.body.data.url as string);
    const callback = await new TestHttpClient(testApp.server, testApp.prefix).get(
      `/integrations/oauth/callback?code=${encodeURIComponent(authorize.searchParams.get('code') ?? '')}&state=${encodeURIComponent(authorize.searchParams.get('state') ?? '')}`,
    );
    expect(callback.status).toBe(303);
    expect(callback.headers.location).toContain('/settings/integrations?integration=connected');

    const overview = await client.get('/integrations/mailboxes');
    const connection = (overview.body.data.connections as { id: string; emailAddress: string; provider: string; status: string }[]).find(
      (entry) => entry.provider === provider.toUpperCase(),
    );
    expect(connection?.status).toBe('ACTIVE');
    return connection as { id: string; emailAddress: string };
  }

  const linkedMessages = (connectionId: string) => getSystemPrisma().emailMessage.findMany({ where: { mailboxConnectionId: connectionId, direction: 'INBOUND' } });

  it('lists both providers as available through the fakes, and connects with a signed state', async () => {
    const overview = await http.get('/integrations/mailboxes');
    expect(overview.status).toBe(200);
    expect(overview.body.data.providers).toEqual(
      expect.arrayContaining([expect.objectContaining({ provider: 'GOOGLE', mode: 'fake' }), expect.objectContaining({ provider: 'MICROSOFT', mode: 'fake' })]),
    );
    expect(overview.body.data.connections).toEqual([]);

    const connection = await connect(http);
    expect(connection.emailAddress).toBe(scenario.recruiter.email.toLowerCase());

    const stored = await getSystemPrisma().mailboxConnection.findUniqueOrThrow({ where: { id: connection.id } });
    expect(stored.tenantId).toBe(scenario.tenant.id);
    expect(stored.userId).toBe(scenario.recruiter.id);
    expect(stored.accessTokenSealed).not.toContain('fake-token');
  });

  it('refuses a tampered or missing state and an unknown provider', async () => {
    const start = await http.post('/integrations/mailboxes/google/connect');
    const authorize = new URL(start.body.data.url as string);
    const anonymous = new TestHttpClient(testApp.server, testApp.prefix);

    const tampered = await anonymous.get(`/integrations/oauth/callback?code=${authorize.searchParams.get('code')}&state=${authorize.searchParams.get('state')}x`);
    expect(tampered.status).toBe(303);
    expect(tampered.headers.location).toContain('integration=expired');

    const denied = await anonymous.get('/integrations/oauth/callback?error=access_denied');
    expect(denied.headers.location).toMatch(/integration=(denied|expired)/);

    expect((await http.post('/integrations/mailboxes/yahoo/connect')).status).toBe(400);
    expect(await getSystemPrisma().mailboxConnection.count()).toBe(0);
  });

  it('links only mail from known candidates, once, with a timeline activity', async () => {
    const candidate = await createCandidate(scenario.tenant.id, { email: 'ada@example.test', emailNormalized: 'ada@example.test' });
    const connection = await connect(http);

    fakeMailboxStore.deliver(connection.emailAddress, { from: { address: 'Ada@Example.test', name: 'Ada' }, subject: 'Re: the role', text: 'Sounds great' });
    fakeMailboxStore.deliver(connection.emailAddress, { from: { address: 'newsletter@vendor.test', name: null }, subject: 'Weekly deals', text: 'Buy' });

    expect((await http.post(`/integrations/mailboxes/${connection.id}/sync`)).status).toBe(202);
    const linked = await until(() => linkedMessages(connection.id), (rows) => rows.length >= 1);
    expect(linked).toHaveLength(1);
    expect(linked[0]).toMatchObject({ candidateId: candidate.id, subject: 'Re: the role' });

    const activities = await getSystemPrisma().activity.findMany({ where: { candidateId: candidate.id, type: 'EMAIL' } });
    expect(activities).toHaveLength(1);

    // A second sync, and a sync that re-reads the same page, store nothing new.
    await getSystemPrisma().mailboxConnection.update({ where: { id: connection.id }, data: { mailCursor: null } });
    await http.post(`/integrations/mailboxes/${connection.id}/sync`);
    await until(
      () => getSystemPrisma().mailboxConnection.findUniqueOrThrow({ where: { id: connection.id } }),
      (row) => row.mailCursor !== null,
    );
    expect(await linkedMessages(connection.id)).toHaveLength(1);
    expect(await getSystemPrisma().emailMessage.count({ where: { subject: 'Weekly deals' } })).toBe(0);
  });

  it('sends through the connected mailbox when enabled, and through the platform when not', async () => {
    const connection = await connect(http);
    const account = fakeMailboxStore.account(connection.emailAddress);

    expect((await http.post('/email/send', { body: { to: ['ada@example.test'], subject: 'Via Gmail', body: 'Hello' } })).status).toBe(201);
    await until(async () => account.sent.length, (count) => count >= 1);
    expect(account.sent[0]).toMatchObject({ subject: 'Via Gmail', from: { address: connection.emailAddress } });
    const message = await until(
      () => getSystemPrisma().emailMessage.findFirstOrThrow({ where: { subject: 'Via Gmail' } }),
      (row) => row.status === 'SENT',
    );
    expect(message.mailboxConnectionId).toBe(connection.id);

    expect((await http.patch(`/integrations/mailboxes/${connection.id}`, { body: { sendViaMailbox: false } })).status).toBe(200);
    await http.post('/email/send', { body: { to: ['ada@example.test'], subject: 'Via platform', body: 'Hello' } });
    const platform = await until(
      () => getSystemPrisma().emailMessage.findFirstOrThrow({ where: { subject: 'Via platform' } }),
      (row) => row.status === 'SENT',
    );
    expect(platform.mailboxConnectionId).toBeNull();
    expect(account.sent).toHaveLength(1);
  });

  it('puts interviews on the interviewer calendar and takes them off when cancelled', async () => {
    const connection = await connect(http);
    const account = fakeMailboxStore.account(connection.emailAddress);
    const job = await createJob(scenario.tenant.id, { status: 'OPEN' });
    const candidate = await createCandidate(scenario.tenant.id);
    const application = await createApplication({ tenantId: scenario.tenant.id, jobId: job.id, candidateId: candidate.id, stageId: scenario.stages[0] as string });

    const created = await http.post('/interviews', {
      body: { applicationId: application.id, scheduledStart: new Date(Date.now() + 86_400_000).toISOString(), interviewerIds: [scenario.recruiter.id] },
    });
    expect(created.status).toBe(201);
    const interviewId = created.body.data.id as string;

    await until(async () => account.events.size, (size) => size === 1);
    expect(account.events.size).toBe(1);
    const link = await getSystemPrisma().calendarEventLink.findFirstOrThrow({ where: { interviewId } });
    expect(account.events.has(link.externalEventId)).toBe(true);

    // Switching calendar sync off takes the event down; on again puts it back.
    await http.patch(`/integrations/mailboxes/${connection.id}`, { body: { calendarSyncEnabled: false } });
    await until(async () => account.events.size, (size) => size === 0);
    expect(account.events.size).toBe(0);
    await http.patch(`/integrations/mailboxes/${connection.id}`, { body: { calendarSyncEnabled: true } });
    await until(async () => account.events.size, (size) => size === 1);
    expect(account.events.size).toBe(1);

    const admin = await signedIn(scenario.admin.email);
    expect((await admin.delete(`/interviews/${interviewId}`)).status).toBe(200);
    await until(async () => account.events.size, (size) => size === 0);
    expect(account.events.size).toBe(0);
    expect(await getSystemPrisma().calendarEventLink.count({ where: { interviewId } })).toBe(0);
  });

  it('keeps connections personal, and disconnect revokes and removes everything', async () => {
    const connection = await connect(http);
    const other = await signedIn(scenario.admin.email);
    expect((await other.get('/integrations/mailboxes')).body.data.connections).toEqual([]);
    expect((await other.patch(`/integrations/mailboxes/${connection.id}`, { body: { mailSyncEnabled: false } })).status).toBe(404);
    expect((await other.delete(`/integrations/mailboxes/${connection.id}`)).status).toBe(404);

    expect((await http.delete(`/integrations/mailboxes/${connection.id}`)).status).toBe(200);
    expect(fakeMailboxStore.account(connection.emailAddress).revoked).toBe(true);
    expect(await getSystemPrisma().mailboxConnection.count()).toBe(0);
  });

  it('marks a revoked grant as needing reconnect instead of failing the sweep', async () => {
    const connection = await connect(http);
    fakeMailboxStore.account(connection.emailAddress).revoked = true;
    await http.post(`/integrations/mailboxes/${connection.id}/sync`);
    const row = await until(
      () => getSystemPrisma().mailboxConnection.findUniqueOrThrow({ where: { id: connection.id } }),
      (value) => value.status === 'NEEDS_RECONNECT',
    );
    expect(row.status).toBe('NEEDS_RECONNECT');
    expect(row.lastError).toBeTruthy();
  });
});
