import { EmailQueueService } from '@/infra/queue/email-queue.service';
import { stepAt, totpForStep } from '@/modules/security/totp';

import { createTenantScenario, TEST_PASSWORD, type TenantScenario } from './factories';
import { disconnectTestDatabases, resetDatabase } from './utils/db';
import { createTestApp, type TestApp } from './utils/test-app';
import { TestHttpClient } from './utils/test-http';

const WINDOWS_CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const WINDOWS_CHROME_NEXT = WINDOWS_CHROME.replace('131.0.0.0', '132.0.0.0');
const IPHONE_SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';

/** Phase 5 / Module 8: security emails to the account owner. */
describe('Security notices (e2e)', () => {
  let testApp: TestApp;
  let scenario: TenantScenario;
  let enqueue: jest.SpyInstance;

  beforeAll(async () => {
    testApp = await createTestApp();
  });

  beforeEach(async () => {
    await resetDatabase();
    scenario = await createTenantScenario({ name: 'Notice Staffing' });
    enqueue = jest.spyOn(testApp.app.get(EmailQueueService), 'enqueue').mockResolvedValue();
  });

  afterEach(() => enqueue.mockRestore());

  afterAll(async () => {
    await testApp.close();
    await disconnectTestDatabases();
  });

  const alerts = () =>
    enqueue.mock.calls.map((call) => call[0] as { template: string; subject: string; to: string }).filter((job) => job.template === 'security-alert');

  async function loginWith(userAgent: string): Promise<TestHttpClient> {
    const http = new TestHttpClient(testApp.server, testApp.prefix);
    const response = await http.post('/auth/login', { body: { email: scenario.admin.email, password: TEST_PASSWORD }, headers: { 'user-agent': userAgent } });
    expect(response.status).toBe(200);
    return http;
  }

  it('emails a sign-in from a new kind of browser, not the first sign-in or a browser update', async () => {
    await loginWith(WINDOWS_CHROME);
    expect(alerts()).toHaveLength(0);
    await loginWith(WINDOWS_CHROME_NEXT);
    expect(alerts()).toHaveLength(0);
    await loginWith(IPHONE_SAFARI);
    expect(alerts()).toEqual([expect.objectContaining({ to: scenario.admin.email, subject: 'New sign-in to your account' })]);
    await loginWith(IPHONE_SAFARI);
    expect(alerts()).toHaveLength(1);
  });

  it('emails when two-factor sign-in is turned on and when recovery codes are renewed', async () => {
    const http = await loginWith(WINDOWS_CHROME);
    const begin = await http.post('/security/2fa/enroll');
    expect(begin.status).toBe(200);
    const step = stepAt(Date.now());
    expect((await http.post('/security/2fa/confirm', { body: { code: totpForStep(begin.body.data.secret, step) } })).status).toBe(200);
    expect(alerts().map((alert) => alert.subject)).toEqual(['Two-factor sign-in is on']);

    const renewed = await http.post('/security/2fa/recovery-codes', { body: { code: totpForStep(begin.body.data.secret, step + 1) } });
    expect(renewed.status).toBe(200);
    expect(alerts().map((alert) => alert.subject)).toEqual(['Two-factor sign-in is on', 'New recovery codes were generated']);
  });
});
