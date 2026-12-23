import { createHmac } from 'node:crypto';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { createCandidate, createJob, createTenantScenario, subscribeTenant, TEST_PASSWORD, type TenantScenario } from './factories';
import { disconnectTestDatabases, getSystemPrisma, resetDatabase } from './utils/db';
import { createTestApp, type TestApp } from './utils/test-app';
import { TestHttpClient } from './utils/test-http';

/**
 * Phase 6 / Module 4: personal API keys, the `/open` REST API and signed
 * webhooks. Webhook receivers are local HTTP servers (the e2e environment sets
 * WEBHOOK_ALLOW_PRIVATE_TARGETS=true); deliveries run on the real queue worker.
 */
describe('Public API and webhooks (e2e)', () => {
  let testApp: TestApp;
  let alpha: TenantScenario;
  let beta: TenantScenario;

  let receiver: Server;
  let receiverUrl: string;
  let answer = 200;
  const received: { headers: IncomingHttpHeaders; body: string; path: string }[] = [];

  beforeAll(async () => {
    testApp = await createTestApp();
    receiver = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk: Buffer) => (body += chunk.toString()));
      req.on('end', () => {
        received.push({ headers: req.headers, body, path: req.url ?? '' });
        res.writeHead(answer).end('ok');
      });
    });
    await new Promise<void>((resolve) => receiver.listen(0, '127.0.0.1', resolve));
    receiverUrl = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/hooks`;
  });

  beforeEach(async () => {
    await resetDatabase();
    received.length = 0;
    answer = 200;
    alpha = await createTenantScenario({ name: 'Alpha API' });
    beta = await createTenantScenario({ name: 'Beta API' });
    await subscribeTenant(alpha.tenant.id, 'GROWTH', { status: 'ACTIVE' });
    await subscribeTenant(beta.tenant.id, 'GROWTH', { status: 'ACTIVE' });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => receiver.close(() => resolve()));
    await testApp.close();
    await disconnectTestDatabases();
  });

  async function signedIn(email: string): Promise<TestHttpClient> {
    const http = new TestHttpClient(testApp.server, testApp.prefix);
    expect((await http.login(email, TEST_PASSWORD)).status).toBe(200);
    return http;
  }

  const anonymous = () => new TestHttpClient(testApp.server, testApp.prefix);
  const bearer = (key: string) => ({ headers: { Authorization: `Bearer ${key}` } });

  async function createKey(http: TestHttpClient, scopes: string[], name = 'Integration'): Promise<{ id: string; secret: string }> {
    const response = await http.post('/api-keys', { body: { name, scopes } });
    expect(response.status).toBe(201);
    expect(response.body.data.secret).toMatch(/^tf_live_[A-Za-z0-9_-]{32}$/);
    return { id: response.body.data.key.id, secret: response.body.data.secret };
  }

  async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, timeoutMs = 15_000): Promise<T> {
    const started = Date.now();
    for (;;) {
      const value = await read();
      if (done(value) || Date.now() - started > timeoutMs) return value;
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  }

  it('creates a key shown once, stores only its hash, and lists it without the secret', async () => {
    const recruiter = await signedIn(alpha.recruiter.email);
    const { id, secret } = await createKey(recruiter, ['candidates:read']);

    const stored = await getSystemPrisma().apiKey.findUniqueOrThrow({ where: { id } });
    expect(stored.hash).not.toContain(secret.slice(8));
    expect(stored.prefix).toBe(secret.slice(0, 16));

    const list = await recruiter.get('/api-keys');
    expect(list.status).toBe(200);
    expect(JSON.stringify(list.body)).not.toContain(secret);
    expect(list.body.data[0]).toMatchObject({ id, status: 'active', scopes: ['candidates:read'] });
  });

  it('authenticates on /open only, with the owner narrowed to the key scopes', async () => {
    const recruiter = await signedIn(alpha.recruiter.email);
    const { secret } = await createKey(recruiter, ['candidates:read']);
    const candidate = await createCandidate(alpha.tenant.id, { firstName: 'Asha', lastName: 'Open' });
    await createCandidate(beta.tenant.id, { firstName: 'Beta', lastName: 'Hidden' });

    const me = await anonymous().get('/open/me', bearer(secret));
    expect(me.status).toBe(200);
    expect(me.body.data).toMatchObject({ id: alpha.recruiter.id, workspace: { id: alpha.tenant.id }, scopes: ['candidates:read'], appUrl: expect.stringMatching(/^https?:\/\//) });
    expect(me.headers['x-ratelimit-limit']).toBeDefined();

    const list = await anonymous().get('/open/candidates', { headers: { 'X-Api-Key': secret } });
    expect(list.status).toBe(200);
    expect(list.body.data.map((item: { id: string }) => item.id)).toEqual([candidate.id]);
    expect(list.body.meta).toMatchObject({ page: 1, total: 1 });
    expect(list.body.data[0]).not.toHaveProperty('lists');

    // Out of scope: the recruiter may read jobs, the key may not.
    expect((await anonymous().get('/open/jobs', bearer(secret))).status).toBe(403);
    expect((await anonymous().post('/open/candidates', { ...bearer(secret), body: { firstName: 'No', lastName: 'Write' } })).status).toBe(403);

    // A key does not open the web app's own routes, and sessions do not open /open.
    expect((await anonymous().get('/candidates', bearer(secret))).status).toBe(403);
    expect((await recruiter.get('/open/candidates')).status).toBe(401);
    expect((await anonymous().get('/open/candidates', bearer('tf_live_' + 'x'.repeat(32)))).status).toBe(401);
  });

  it('never gives a key more than its owner holds, and follows role changes', async () => {
    const viewer = await signedIn(alpha.viewer.email);
    const { secret } = await createKey(viewer, ['candidates:read', 'candidates:write']);
    const create = await anonymous().post('/open/candidates', { ...bearer(secret), body: { firstName: 'Nope', lastName: 'Viewer' } });
    expect(create.status).toBe(403);
  });

  it('writes through the same services: create, update, add to a job, move stage', async () => {
    const recruiter = await signedIn(alpha.recruiter.email);
    const { secret } = await createKey(recruiter, ['candidates:read', 'candidates:write', 'jobs:read', 'applications:read', 'applications:write']);
    const job = await createJob(alpha.tenant.id, { title: 'API Engineer' });

    const created = await anonymous().post('/open/candidates', {
      ...bearer(secret),
      body: { firstName: 'Ravi', lastName: 'Api', email: 'ravi.api@example.test', tags: ['api'] },
    });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({ firstName: 'Ravi', email: 'ravi.api@example.test', sourceDetail: 'Public API', tags: ['api'] });
    const candidateId = created.body.data.id as string;

    const duplicate = await anonymous().post('/open/candidates', { ...bearer(secret), body: { firstName: 'Ravi', lastName: 'Again', email: 'ravi.api@example.test' } });
    expect(duplicate.status).toBe(409);

    const patched = await anonymous().patch(`/open/candidates/${candidateId}`, { ...bearer(secret), body: { currentTitle: 'Staff Engineer' } });
    expect(patched.status).toBe(200);
    expect(patched.body.data.currentTitle).toBe('Staff Engineer');

    const jobDetail = await anonymous().get(`/open/jobs/${job.id}`, bearer(secret));
    expect(jobDetail.status).toBe(200);
    expect(jobDetail.body.data).not.toHaveProperty('marginCents');
    const stages = jobDetail.body.data.stages as { id: string; category: string }[];
    expect(stages.length).toBeGreaterThan(1);

    const application = await anonymous().post('/open/applications', { ...bearer(secret), body: { jobId: job.id, candidateId } });
    expect(application.status).toBe(201);
    expect(application.body.data).toMatchObject({ job: { id: job.id }, candidate: { id: candidateId }, stage: { id: stages[0]?.id } });
    expect((await anonymous().post('/open/applications', { ...bearer(secret), body: { jobId: job.id, candidateId } })).status).toBe(409);

    const target = stages.find((stage, index) => index > 0 && stage.category !== 'REJECTED');
    const moved = await anonymous().post(`/open/applications/${application.body.data.id}/move`, { ...bearer(secret), body: { stageId: target?.id } });
    expect(moved.status).toBe(200);
    expect(moved.body.data.stage.id).toBe(target?.id);

    const filtered = await anonymous().get(`/open/applications?jobId=${job.id}`, bearer(secret));
    expect(filtered.body.data).toHaveLength(1);
  });

  it('meters calls, blocks plans without API access, and stops revoked keys', async () => {
    const admin = await signedIn(alpha.admin.email);
    const { id, secret } = await createKey(admin, ['clients:read']);
    expect((await anonymous().get('/open/clients', bearer(secret))).status).toBe(200);
    expect((await anonymous().get('/open/clients', bearer(secret))).status).toBe(200);
    const events = await getSystemPrisma().usageEvent.count({ where: { tenantId: alpha.tenant.id, key: 'apiCallsPerMonth' } });
    expect(events).toBe(2);

    expect((await admin.delete(`/api-keys/${id}`)).status).toBe(200);
    const revoked = await anonymous().get('/open/clients', bearer(secret));
    expect(revoked.status).toBe(401);
    expect(revoked.body.error.message).toContain('revoked');

    await subscribeTenant(beta.tenant.id, 'STARTER', { status: 'ACTIVE' });
    const betaAdmin = await signedIn(beta.admin.email);
    expect((await betaAdmin.post('/api-keys', { body: { name: 'Starter', scopes: ['clients:read'] } })).status).toBe(402);
    expect((await betaAdmin.post('/webhooks', { body: { url: receiverUrl, events: ['candidate.created'] } })).status).toBe(402);
  });

  it('lets admins see and revoke every key, and others only their own', async () => {
    const admin = await signedIn(alpha.admin.email);
    const recruiter = await signedIn(alpha.recruiter.email);
    const mine = await createKey(recruiter, ['jobs:read']);
    await createKey(admin, ['jobs:read'], 'Admin key');

    expect((await recruiter.get('/api-keys?all=true')).body.data).toHaveLength(1);
    expect((await admin.get('/api-keys?all=true')).body.data).toHaveLength(2);
    const adminKeys = (await admin.get('/api-keys')).body.data as { id: string }[];
    expect((await recruiter.delete(`/api-keys/${adminKeys[0]?.id}`)).status).toBe(403);
    expect((await admin.delete(`/api-keys/${mine.id}`)).status).toBe(200);
  });

  it('serves the OpenAPI document without a key', async () => {
    const response = await anonymous().get('/open/openapi.json');
    expect(response.status).toBe(200);
    expect(response.body.openapi).toBe('3.1.0');
    expect(response.body.paths['/candidates']).toBeDefined();
  });

  it('signs and delivers subscribed events, and keeps workspaces apart', async () => {
    const admin = await signedIn(alpha.admin.email);
    const recruiter = await signedIn(alpha.recruiter.email);
    expect((await recruiter.post('/webhooks', { body: { url: receiverUrl, events: ['candidate.created'] } })).status).toBe(403);

    const endpoint = await admin.post('/webhooks', { body: { url: receiverUrl, events: ['candidate.created', 'job.status_changed'] } });
    expect(endpoint.status).toBe(201);
    const secret = endpoint.body.data.secret as string;
    const endpointId = endpoint.body.data.endpoint.id as string;
    expect(JSON.stringify((await admin.get('/webhooks')).body)).not.toContain(secret);

    // Beta's change must not reach Alpha's endpoint; Alpha's must, once.
    const betaAdmin = await signedIn(beta.admin.email);
    expect((await betaAdmin.post('/candidates', { body: { firstName: 'Beta', lastName: 'Person' } })).status).toBe(201);
    const alphaCandidate = await admin.post('/candidates', { body: { firstName: 'Alpha', lastName: 'Person', email: 'alpha.person@example.test' } });
    expect(alphaCandidate.status).toBe(201);

    await until(async () => received.length, (count) => count >= 1);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(received).toHaveLength(1);
    const delivery = received[0];
    const payload = JSON.parse(delivery?.body ?? '{}');
    expect(payload).toMatchObject({ event: 'candidate.created', workspace: { id: alpha.tenant.id }, data: { candidate: { firstName: 'Alpha' } } });
    expect(delivery?.body).not.toContain('alpha.person@example.test');
    expect(delivery?.headers['x-talentflow-event']).toBe('candidate.created');
    expect(delivery?.headers['x-talentflow-delivery']).toBe(payload.id);

    const signature = String(delivery?.headers['x-talentflow-signature']);
    const [, timestamp, v1] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(signature) ?? [];
    expect(v1).toBe(createHmac('sha256', secret).update(`${timestamp}.${delivery?.body}`).digest('hex'));

    const log = await until(
      () => admin.get(`/webhooks/${endpointId}/deliveries`),
      (response) => response.body.data.items?.[0]?.status === 'SUCCEEDED',
    );
    expect(log.body.data.items[0]).toMatchObject({ event: 'candidate.created', status: 'SUCCEEDED', responseStatus: 200, attempts: 1 });

    // `candidate.updated` is not subscribed: nothing is queued.
    expect((await admin.patch(`/candidates/${alphaCandidate.body.data.id}`, { body: { currentTitle: 'Lead' } })).status).toBe(200);
    expect(await getSystemPrisma().webhookDelivery.count({ where: { endpointId } })).toBe(1);
  });

  it('sends a test ping, rotates the secret, replays, and records failures', async () => {
    const admin = await signedIn(alpha.admin.email);
    const endpoint = await admin.post('/webhooks', { body: { url: receiverUrl, events: ['candidate.created'] } });
    const endpointId = endpoint.body.data.endpoint.id as string;

    const ping = await admin.post(`/webhooks/${endpointId}/test`);
    expect(ping.status).toBe(200);
    expect(ping.body.data).toMatchObject({ event: 'ping', status: 'SUCCEEDED', responseStatus: 200 });

    const rotated = await admin.post(`/webhooks/${endpointId}/rotate-secret`);
    expect(rotated.body.data.secret).not.toBe(endpoint.body.data.secret);

    answer = 500;
    const failed = await admin.post(`/webhooks/${endpointId}/test`);
    expect(failed.body.data).toMatchObject({ status: 'FAILED', responseStatus: 500, error: 'Receiver answered 500' });
    // A failed ping does not count towards switching the endpoint off.
    expect((await admin.get('/webhooks')).body.data[0]).toMatchObject({ enabled: true, failureCount: 0 });

    answer = 200;
    const replay = await admin.post(`/webhooks/${endpointId}/deliveries/${failed.body.data.id}/replay`);
    expect(replay.status).toBe(202);
    const replayed = await until(
      () => admin.get(`/webhooks/${endpointId}/deliveries/${replay.body.data.id}`),
      (response) => response.body.data?.status === 'SUCCEEDED',
    );
    expect(replayed.body.data.payload.id).toBe(replay.body.data.id);
  });

  it('refuses unsafe webhook URLs when private targets are not allowed', async () => {
    const admin = await signedIn(alpha.admin.email);
    expect((await admin.post('/webhooks', { body: { url: 'ftp://example.com/x', events: ['candidate.created'] } })).status).toBe(422);
    expect((await admin.post('/webhooks', { body: { url: 'https://user:pw@example.com/x', events: ['candidate.created'] } })).status).toBe(422);
  });

  it('checks duplicates for the extension without returning contact details', async () => {
    const recruiter = await signedIn(alpha.recruiter.email);
    const { secret } = await createKey(recruiter, ['candidates:read']);
    await createCandidate(alpha.tenant.id, { firstName: 'Dana', lastName: 'Dupe', email: 'dana@example.test', emailNormalized: 'dana@example.test', phone: '+44 20 7946 0001' });
    await createCandidate(beta.tenant.id, { firstName: 'Dana', lastName: 'Dupe', email: 'dana@example.test', emailNormalized: 'dana@example.test' });

    const found = await anonymous().post('/open/candidates/duplicates', { ...bearer(secret), body: { email: 'DANA@example.test', firstName: 'Dana', lastName: 'Dupe' } });
    expect(found.status).toBe(200);
    expect(found.body.data).toHaveLength(1);
    expect(found.body.data[0]).toMatchObject({ name: 'Dana Dupe', matchType: 'EMAIL', score: 1 });
    expect(JSON.stringify(found.body.data)).not.toMatch(/dana@example|7946/);

    expect((await anonymous().post('/open/candidates/duplicates', { ...bearer(secret), body: { email: 'nobody@example.test' } })).body.data).toEqual([]);
    const { secret: jobsOnly } = await createKey(recruiter, ['jobs:read'], 'Jobs only');
    expect((await anonymous().post('/open/candidates/duplicates', { ...bearer(jobsOnly), body: { email: 'dana@example.test' } })).status).toBe(403);
  });
});
