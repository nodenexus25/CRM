import { createTenantScenario, TEST_PASSWORD } from './factories';
import { disconnectTestDatabases, getSystemPrisma, resetDatabase } from './utils/db';
import { platformSession } from './utils/platform-session';
import { createTestApp, type TestApp } from './utils/test-app';
import { TestHttpClient } from './utils/test-http';

/**
 * Phase 5 / Module 7: the marketing site's demo form → `leads`, and the
 * console's Leads page. Leads belong to no workspace: a workspace admin (even a
 * super admin without a platform session) never sees them.
 */
describe('Marketing leads (e2e)', () => {
  let testApp: TestApp;
  let anonymous: TestHttpClient;

  const request = (overrides: Record<string, unknown> = {}) => ({
    kind: 'DEMO',
    name: 'Priya Raman',
    email: `priya-${Math.random().toString(36).slice(2, 8)}@northstar-talent.example`,
    company: 'Northstar Talent',
    phone: '+91 98450 12345',
    country: 'in',
    teamSize: '6-15',
    currentSystem: 'spreadsheets',
    message: 'We place engineers in Bengaluru and Pune.',
    marketingConsent: false,
    utm: { source: 'google', medium: 'cpc', campaign: 'ats-india' },
    page: '/demo',
    ...overrides,
  });

  beforeAll(async () => {
    testApp = await createTestApp();
  });

  beforeEach(async () => {
    await resetDatabase();
    anonymous = new TestHttpClient(testApp.server, testApp.prefix);
  });

  afterAll(async () => {
    await testApp.close();
    await disconnectTestDatabases();
  });

  it('stores a demo request without a session and normalises it', async () => {
    const body = request();
    const response = await anonymous.post('/public/demo-requests', { body });
    expect(response.status).toBe(202);
    expect(response.body).toEqual({ data: { received: true } });

    const leads = await getSystemPrisma().lead.findMany();
    expect(leads).toHaveLength(1);
    expect(leads[0]).toMatchObject({
      kind: 'DEMO',
      status: 'NEW',
      email: body.email,
      country: 'IN',
      teamSize: '6-15',
      currentSystem: 'spreadsheets',
      utm: { source: 'google', medium: 'cpc', campaign: 'ats-india' },
      page: '/demo',
    });
    expect(leads[0]?.ipHash).toMatch(/^[0-9a-f]{32}$/);
  });

  it('keeps one lead for a quick resend, nothing for the honeypot, and refuses bad input', async () => {
    const body = request();
    expect((await anonymous.post('/public/demo-requests', { body })).status).toBe(202);
    expect((await anonymous.post('/public/demo-requests', { body })).status).toBe(202);
    expect(await getSystemPrisma().lead.count()).toBe(1);

    const bot = await anonymous.post('/public/demo-requests', { body: request({ website: 'https://spam.example' }) });
    expect(bot.status).toBe(202);
    expect(await getSystemPrisma().lead.count()).toBe(1);

    const disposable = await anonymous.post('/public/demo-requests', { body: request({ email: 'someone@mailinator.com' }) });
    expect(disposable.status).toBe(422);
    const invalid = await anonymous.post('/public/demo-requests', { body: request({ teamSize: 'lots', email: 'not-an-email' }) });
    expect(invalid.status).toBe(422);
    expect(Object.keys(invalid.body.details.fieldErrors)).toEqual(expect.arrayContaining(['teamSize', 'email']));
    expect(await getSystemPrisma().lead.count()).toBe(1);
  });

  it('shows leads only to a platform session; staff can qualify and annotate them', async () => {
    await anonymous.post('/public/demo-requests', { body: request({ company: 'Northstar Talent' }) });
    await anonymous.post('/public/demo-requests', { body: request({ company: 'Kaveri Staffing', kind: 'MIGRATION', currentSystem: 'bullhorn' }) });

    // A workspace admin of an ordinary workspace: 403, never the data.
    const customer = await createTenantScenario({ name: 'Acme Staffing' });
    const member = new TestHttpClient(testApp.server, testApp.prefix);
    expect((await member.login(customer.admin.email, TEST_PASSWORD)).status).toBe(200);
    expect((await member.get('/admin/leads')).status).toBe(403);
    expect((await anonymous.get('/admin/leads')).status).toBe(401);

    const { http } = await platformSession(testApp.server, testApp.prefix);
    const list = await http.get('/admin/leads');
    expect(list.status).toBe(200);
    expect(list.body.data.items.map((lead: { company: string }) => lead.company)).toEqual(['Kaveri Staffing', 'Northstar Talent']);
    expect((await http.get('/admin/leads?kind=MIGRATION')).body.data.items).toHaveLength(1);
    expect((await http.get('/admin/leads?q=kaveri')).body.data.items).toHaveLength(1);

    const id = list.body.data.items[1].id as string;
    const updated = await http.patch(`/admin/leads/${id}`, { body: { status: 'QUALIFIED', notes: 'Call booked for Tuesday' } });
    expect(updated.status).toBe(200);
    expect(updated.body.data).toMatchObject({ status: 'QUALIFIED', notes: 'Call booked for Tuesday' });
    expect((await http.get('/admin/leads?status=QUALIFIED')).body.data.items).toHaveLength(1);
    expect((await http.patch(`/admin/leads/${id}`, { body: {} })).status).toBe(422);
    expect((await http.get('/admin/leads/does-not-exist')).status).toBe(404);
    expect((await http.patch('/admin/leads/does-not-exist', { body: { status: 'CONTACTED' } })).status).toBe(404);
  });
});
