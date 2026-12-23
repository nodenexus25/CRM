import { EmailQueueService } from '@/infra/queue/email-queue.service';

import { createTenantScenario, TEST_PASSWORD, type TenantScenario } from './factories';
import { disconnectTestDatabases, getSystemPrisma, resetDatabase } from './utils/db';
import { platformSession } from './utils/platform-session';
import { createTestApp, type TestApp } from './utils/test-app';
import { TestHttpClient } from './utils/test-http';

/**
 * Phase 5 / Module 8: support conversations. A workspace reads and replies to
 * its own requests; TalentFlow staff work every workspace's requests from the
 * console with a platform session. Internal notes never reach the workspace,
 * and nothing crosses between workspaces.
 */
describe('Support threads and console (e2e)', () => {
  let testApp: TestApp;
  let alpha: TenantScenario;
  let beta: TenantScenario;
  let enqueue: jest.SpyInstance;

  beforeAll(async () => {
    testApp = await createTestApp();
  });

  beforeEach(async () => {
    await resetDatabase();
    alpha = await createTenantScenario({ name: 'Alpha Support' });
    beta = await createTenantScenario({ name: 'Beta Support' });
    enqueue = jest.spyOn(testApp.app.get(EmailQueueService), 'enqueue').mockResolvedValue();
  });

  afterEach(() => enqueue.mockRestore());

  afterAll(async () => {
    await testApp.close();
    await disconnectTestDatabases();
  });

  async function signedIn(email: string): Promise<TestHttpClient> {
    const http = new TestHttpClient(testApp.server, testApp.prefix);
    expect((await http.login(email, TEST_PASSWORD)).status).toBe(200);
    return http;
  }

  async function openProblem(http: TestHttpClient): Promise<{ id: string; reference: string }> {
    const created = await http.post('/support/tickets', {
      body: {
        category: 'PROBLEM',
        subject: 'Import stops at row 500',
        body: 'The candidate import stops halfway with an error.',
        details: { pageUrl: 'http://localhost:3000/settings/imports', requestId: 'req-abc123', lastError: '500 INTERNAL_ERROR on /imports' },
      },
    });
    expect(created.status).toBe(201);
    return created.body.data;
  }

  it('runs a whole conversation: report, staff reply, customer reply, note, resolve', async () => {
    const customer = await signedIn(alpha.admin.email);
    const ticket = await openProblem(customer);
    expect(ticket.reference).toMatch(/^TF-\d{6}$/);
    enqueue.mockClear();

    const { http: staff } = await platformSession(testApp.server, testApp.prefix);

    // The console lists it as waiting on us, with the workspace and diagnostics.
    const list = await staff.get('/admin/support/tickets?state=active');
    expect(list.status).toBe(200);
    expect(list.body.data.items).toHaveLength(1);
    expect(list.body.data.items[0]).toMatchObject({ id: ticket.id, awaitingStaff: true, tenant: { name: 'Alpha Support' } });
    expect((await staff.get(`/admin/support/tickets?q=${ticket.reference}`)).body.data.items).toHaveLength(1);
    expect((await staff.get('/admin/support/tickets?q=alpha')).body.data.items).toHaveLength(1);
    expect((await staff.get('/admin/support/tickets?state=closed')).body.data.items).toHaveLength(0);
    const detail = await staff.get(`/admin/support/tickets/${ticket.id}`);
    expect(detail.body.data.details).toMatchObject({ requestId: 'req-abc123', lastError: '500 INTERNAL_ERROR on /imports' });

    // Staff reply: emailed to the requester, status → waiting on customer.
    const reply = await staff.post(`/admin/support/tickets/${ticket.id}/messages`, { body: { body: 'Row 501 has a date in the email column. Fix it and retry?' } });
    expect(reply.status).toBe(201);
    expect(reply.body.data).toMatchObject({ status: 'WAITING_ON_CUSTOMER', awaitingStaff: false });
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue.mock.calls[0]?.[0]).toMatchObject({
      to: alpha.admin.email,
      template: 'support-ticket',
      subject: `Re: [${ticket.reference}] Import stops at row 500`,
    });

    // Internal note: not emailed, invisible to the workspace.
    enqueue.mockClear();
    const note = await staff.post(`/admin/support/tickets/${ticket.id}/messages`, { body: { body: 'Customer is on Starter; offer a call.', internal: true } });
    expect(note.status).toBe(201);
    expect(note.body.data.messages).toHaveLength(2);
    expect(enqueue).not.toHaveBeenCalled();

    const seen = await customer.get(`/support/tickets/${ticket.id}`);
    expect(seen.status).toBe(200);
    expect(seen.body.data.status).toBe('WAITING_ON_CUSTOMER');
    expect(seen.body.data.messages).toHaveLength(1);
    expect(seen.body.data.messages[0]).toMatchObject({ authorType: 'STAFF', internal: false });
    expect(JSON.stringify(seen.body.data)).not.toContain('offer a call');

    // Customer reply: reopens, goes to the support inbox.
    const answer = await customer.post(`/support/tickets/${ticket.id}/messages`, { body: { body: 'Fixed the row, it imports now. Thanks!' } });
    expect(answer.status).toBe(201);
    expect(answer.body.data.status).toBe('OPEN');
    expect(answer.body.data.messages.map((message: { authorType: string }) => message.authorType)).toEqual(['STAFF', 'CUSTOMER']);
    expect(enqueue.mock.calls.at(-1)?.[0]).toMatchObject({ replyTo: alpha.admin.email, subject: expect.stringContaining(`[${ticket.reference}]`) });
    expect((await staff.get(`/admin/support/tickets/${ticket.id}`)).body.data.awaitingStaff).toBe(true);

    // Resolve: emailed; then close: no more customer replies.
    enqueue.mockClear();
    const resolved = await staff.patch(`/admin/support/tickets/${ticket.id}`, { body: { status: 'RESOLVED' } });
    expect(resolved.status).toBe(200);
    expect(resolved.body.data.resolvedAt).not.toBeNull();
    expect(enqueue.mock.calls[0]?.[0]).toMatchObject({ subject: `Resolved: [${ticket.reference}] Import stops at row 500` });
    expect((await staff.patch(`/admin/support/tickets/${ticket.id}`, { body: { status: 'CLOSED' } })).status).toBe(200);
    const late = await customer.post(`/support/tickets/${ticket.id}/messages`, { body: { body: 'One more thing' } });
    expect(late.status).toBe(409);

    // Every staff action is in the workspace's own audit log.
    const audits = await getSystemPrisma().auditLog.findMany({ where: { tenantId: alpha.tenant.id, entity: 'SupportTicket' } });
    expect(audits.map((entry) => entry.description)).toEqual(
      expect.arrayContaining([`Staff replied on ${ticket.reference}`, `Staff note on ${ticket.reference}`, `Replied on ${ticket.reference}`]),
    );
  });

  it('keeps conversations inside their workspace', async () => {
    const owner = await signedIn(alpha.admin.email);
    const ticket = await openProblem(owner);
    const stranger = await signedIn(beta.admin.email);
    expect((await stranger.get(`/support/tickets/${ticket.id}`)).status).toBe(404);
    expect((await stranger.post(`/support/tickets/${ticket.id}/messages`, { body: { body: 'Hello from Beta' } })).status).toBe(404);
    expect(await getSystemPrisma().supportTicketMessage.count()).toBe(0);
  });

  it('opens the console only to a platform session', async () => {
    const owner = await signedIn(alpha.admin.email);
    const ticket = await openProblem(owner);
    expect((await owner.get('/admin/support/tickets')).status).toBe(403);
    expect((await owner.post(`/admin/support/tickets/${ticket.id}/messages`, { body: { body: 'I am staff now' } })).status).toBe(403);
    expect((await new TestHttpClient(testApp.server, testApp.prefix).get('/admin/support/tickets')).status).toBe(401);

    const { http: staff } = await platformSession(testApp.server, testApp.prefix);
    expect((await staff.get('/admin/support/tickets/does-not-exist')).status).toBe(404);
    expect((await staff.post(`/admin/support/tickets/${ticket.id}/messages`, { body: { body: '' } })).status).toBe(422);
    expect((await staff.patch(`/admin/support/tickets/${ticket.id}`, { body: { status: 'NOPE' } })).status).toBe(422);
  });

  it('renders every transactional email for the console, without sending any', async () => {
    const { http: staff } = await platformSession(testApp.server, testApp.prefix);
    const list = await staff.get('/admin/emails');
    expect(list.status).toBe(200);
    expect(list.body.data.length).toBeGreaterThanOrEqual(14);
    enqueue.mockClear();
    for (const email of list.body.data as { template: string; workspaceBranded: boolean }[]) {
      const preview = await staff.get(`/admin/emails/${email.template}`);
      expect(preview.status).toBe(200);
      expect(preview.body.data.html).toMatch(/^<!doctype html>/i);
      expect(preview.body.data.text.length).toBeGreaterThan(40);
      expect(preview.body.data.html.includes('via TalentFlow')).toBe(email.workspaceBranded);
    }
    expect(enqueue).not.toHaveBeenCalled();
    expect((await staff.get('/admin/emails/not-a-template')).status).toBe(404);
    const owner = await signedIn(alpha.admin.email);
    expect((await owner.get('/admin/emails')).status).toBe(403);
  });
});
