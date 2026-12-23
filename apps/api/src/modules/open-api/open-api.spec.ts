import { createHmac } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import type { ConfigService } from '@nestjs/config';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { RequestMethod } from '@nestjs/common';
import { apiKeyPermissions, type JobDetail } from '@talentflow/types';

import { UnauthorizedError } from '@/common/errors/domain-errors';
import { createRequestContext, requestContext } from '@/common/request-context';
import type { AppConfig } from '@/config/configuration';
import type { PrismaService } from '@/infra/prisma/prisma.service';
import type { RedisService } from '@/infra/redis/redis.service';
import type { SessionService } from '@/modules/auth/session.service';
import type { EntitlementService } from '@/modules/entitlements/entitlement.service';
import { sendWebhook, signWebhook } from '@/modules/webhooks/webhook-sender';
import { isBlockedAddress, parseWebhookUrl, safeLookup, WebhookTargetError } from '@/modules/webhooks/webhook-target';

import { ApiKeysService } from './api-keys.service';
import { OpenApiController } from './open-api.controller';
import { openJobDetail } from './open-mappers';
import { buildOpenApiDocument } from './openapi-document';

describe('API key permissions', () => {
  it('keeps only the owner permissions the scopes allow', () => {
    const owner = ['candidate:read_all', 'candidate:create', 'job:read_all', 'tenant:manage_settings', 'candidate:delete'];
    expect(apiKeyPermissions(owner, ['candidates:read']).sort()).toEqual(['candidate:read_all']);
    expect(apiKeyPermissions(owner, ['candidates:read', 'candidates:write', 'jobs:read']).sort()).toEqual([
      'candidate:create',
      'candidate:read_all',
      'job:read_all',
    ]);
  });

  it('never grants what the owner lacks, and never workspace or delete powers', () => {
    expect(apiKeyPermissions(['candidate:read_own'], ['candidates:read', 'candidates:write'])).toEqual(['candidate:read_own']);
    expect(apiKeyPermissions(['tenant:manage_settings', 'candidate:delete', 'role:manage'], ['candidates:write'])).toEqual([]);
    expect(apiKeyPermissions(['candidate:read_all'], ['not-a-scope'])).toEqual([]);
  });
});

describe('ApiKeysService.authenticate', () => {
  const config = {
    get: (key: string) => (key === 'security' ? { encryptionKey: Buffer.alloc(32, 7) } : undefined),
  } as unknown as ConfigService<AppConfig, true>;
  const goodKey = `tf_live_${'a'.repeat(32)}`;

  function setup(row: Record<string, unknown> | null) {
    const findUnique = jest.fn().mockResolvedValue(row);
    const update = jest.fn().mockResolvedValue({});
    const prisma = {
      client: { apiKey: { findUnique, update } },
      asSystem: (fn: () => unknown) => fn(),
    } as unknown as PrismaService;
    const session = {
      resolveAuthenticatedUser: jest.fn().mockResolvedValue({
        id: 'user_1',
        tenantId: 'tenant_1',
        sessionId: 'apikey:key_1',
        email: 'owner@example.test',
        firstName: 'Olive',
        lastName: 'Owner',
        isSuperAdmin: true,
        isImpersonating: false,
        roles: [],
        permissions: ['candidate:read_all', 'candidate:create', 'tenant:manage_settings'],
      }),
    } as unknown as SessionService;
    const redis = { client: { multi: () => ({ incr: () => ({ expire: () => ({ exec: async () => [[null, 1]] }) }) }) } } as unknown as RedisService;
    const service = new ApiKeysService(prisma, session, {} as EntitlementService, redis, config);
    return { service, findUnique, update, session };
  }

  const run = <T>(fn: () => Promise<T>): Promise<T> => requestContext.run(createRequestContext({ requestId: 't' }), fn);

  it('rejects malformed and unknown keys', async () => {
    const { service, findUnique } = setup(null);
    await expect(run(() => service.authenticate('nope', '1.2.3.4'))).rejects.toBeInstanceOf(UnauthorizedError);
    expect(findUnique).not.toHaveBeenCalled();
    await expect(run(() => service.authenticate(goodKey, '1.2.3.4'))).rejects.toThrow('Invalid API key.');
    expect(findUnique).toHaveBeenCalledWith({ where: { hash: service.hash(goodKey) } });
  });

  it('stores an HMAC, not the key, and the hash is case-sensitive', () => {
    const { service } = setup(null);
    const hash = service.hash(goodKey);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toContain('aaaa');
    expect(service.hash(goodKey.toUpperCase().replace('TF_LIVE_', 'tf_live_'))).not.toEqual(hash);
  });

  it('refuses revoked and expired keys', async () => {
    const base = { id: 'key_1', tenantId: 'tenant_1', userId: 'user_1', scopes: ['candidates:read'], lastUsedAt: null, lastUsedIp: null };
    await expect(run(() => setup({ ...base, revokedAt: new Date(), expiresAt: null }).service.authenticate(goodKey, undefined))).rejects.toThrow(
      'revoked',
    );
    await expect(
      run(() => setup({ ...base, revokedAt: null, expiresAt: new Date(Date.now() - 1000) }).service.authenticate(goodKey, undefined)),
    ).rejects.toThrow('expired');
  });

  it('acts as the owner, narrowed to the scopes, never as a super admin', async () => {
    const { service, update, session } = setup({
      id: 'key_1',
      tenantId: 'tenant_1',
      userId: 'user_1',
      scopes: ['candidates:read'],
      revokedAt: null,
      expiresAt: null,
      lastUsedAt: null,
      lastUsedIp: null,
    });
    const user = await run(() => service.authenticate(goodKey, '9.9.9.9'));
    expect(session.resolveAuthenticatedUser).toHaveBeenCalledWith(expect.objectContaining({ sub: 'user_1', tid: 'tenant_1', sid: 'apikey:key_1' }));
    expect(user.permissions).toEqual(['candidate:read_all']);
    expect(user.isSuperAdmin).toBe(false);
    expect(user.apiKey).toEqual({ id: 'key_1', scopes: ['candidates:read'] });
    expect(update).toHaveBeenCalledWith({ where: { id: 'key_1' }, data: { lastUsedAt: expect.any(Date), lastUsedIp: '9.9.9.9' } });
  });
});

describe('webhook targets (SSRF)', () => {
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.9',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '::1',
    '::',
    'fe80::1',
    'fd00::1',
    '::ffff:127.0.0.1',
    '::ffff:a9fe:a9fe',
    'not-an-ip',
  ])('blocks %s', (address) => {
    expect(isBlockedAddress(address)).toBe(true);
  });

  it.each(['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '172.32.0.1'])('allows %s', (address) => {
    expect(isBlockedAddress(address)).toBe(false);
  });

  it('accepts public https URLs only', () => {
    expect(parseWebhookUrl('https://hooks.example.com/talentflow', false).hostname).toBe('hooks.example.com');
    for (const url of [
      'http://hooks.example.com/x',
      'ftp://hooks.example.com/x',
      'https://user:pass@hooks.example.com/x',
      'https://localhost/x',
      'https://api.internal/x',
      'https://127.0.0.1/x',
      'https://[::1]/x',
      'https://169.254.169.254/latest/meta-data',
      'not a url',
    ]) {
      expect(() => parseWebhookUrl(url, false)).toThrow(WebhookTargetError);
    }
    expect(parseWebhookUrl('http://127.0.0.1:9000/x', true).port).toBe('9000');
  });
});

describe('webhook delivery', () => {
  let server: Server;
  let port: number;
  const received: { headers: Record<string, unknown>; body: string }[] = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk: Buffer) => (body += chunk.toString()));
      req.on('end', () => {
        received.push({ headers: req.headers, body });
        if (req.url === '/redirect') {
          res.writeHead(302, { Location: 'http://127.0.0.1/elsewhere' }).end();
          return;
        }
        res.writeHead(req.url === '/fail' ? 500 : 200, { 'Content-Type': 'text/plain' }).end('x'.repeat(5000));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  it('signs like t=<ts>,v1=<hmac of "ts.body">', () => {
    const header = signWebhook('whsec_test', 1_700_000_000, '{"a":1}');
    const expected = createHmac('sha256', 'whsec_test').update('1700000000.{"a":1}').digest('hex');
    expect(header).toBe(`t=1700000000,v1=${expected}`);
  });

  it('posts the body with headers and caps the stored answer', async () => {
    const result = await sendWebhook(`http://127.0.0.1:${port}/ok`, '{"hello":"world"}', { 'X-Test': 'yes' }, { timeoutMs: 5000, allowPrivate: true });
    expect(result.status).toBe(200);
    expect(result.body.length).toBe(2048);
    const last = received.at(-1);
    expect(last?.body).toBe('{"hello":"world"}');
    expect(last?.headers['x-test']).toBe('yes');
    expect(last?.headers['content-type']).toBe('application/json');
  });

  it('does not follow redirects', async () => {
    const result = await sendWebhook(`http://127.0.0.1:${port}/redirect`, '{}', {}, { timeoutMs: 5000, allowPrivate: true });
    expect(result.status).toBe(302);
  });

  it('refuses loopback when private targets are not allowed', async () => {
    await expect(sendWebhook(`http://127.0.0.1:${port}/ok`, '{}', {}, { timeoutMs: 5000, allowPrivate: false })).rejects.toThrow('https');
    await expect(sendWebhook(`https://localhost:${port}/ok`, '{}', {}, { timeoutMs: 5000, allowPrivate: false })).rejects.toThrow(
      'public address',
    );
  });
});

describe('connect-time DNS check', () => {
  const resolve = (allowPrivate: boolean, all: boolean) =>
    new Promise<{ error: Error | null; address: unknown }>((done) =>
      safeLookup(allowPrivate)('localhost', { all }, (error, address) => done({ error, address })),
    );

  it('refuses a name that resolves to loopback (DNS rebinding)', async () => {
    for (const all of [false, true]) {
      const { error } = await resolve(false, all);
      expect(error?.message).toContain('internal address');
    }
  });

  it('resolves normally where private targets are allowed', async () => {
    expect((await resolve(true, false)).error).toBeNull();
    const { address } = await resolve(true, true);
    expect(Array.isArray(address)).toBe(true);
  });
});

describe('public shapes', () => {
  it('never exposes bill rates or margins on jobs', () => {
    const detail = {
      id: 'job_1',
      title: 'Engineer',
      referenceCode: 'JOB-1',
      status: 'OPEN',
      priority: 'HIGH',
      jobType: 'FULL_TIME',
      remoteType: 'REMOTE',
      client: { id: 'c1', name: 'Acme' },
      owner: { id: 'u1', fullName: 'Owner One', avatarUrl: null },
      location: 'Pune',
      openings: 2,
      filledCount: 0,
      currency: 'INR',
      payRateMinCents: 1,
      payRateMaxCents: 2,
      rateType: 'ANNUAL',
      isHot: false,
      applicantCount: 3,
      newApplicantCount: 1,
      skills: [{ id: 's1', name: 'React', required: true, weight: 1, minYears: null }],
      openedAt: null,
      targetFillAt: null,
      closedAt: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      contact: { id: 'ct', fullName: 'Contact', email: 'c@example.test' },
      teamId: null,
      description: 'Build things',
      requirements: null,
      responsibilities: null,
      locationCity: 'Pune',
      locationState: null,
      locationCountry: 'India',
      billRateCents: 999,
      billRateType: 'HOURLY',
      marginCents: 500,
      marginPercentage: 50,
      minExperienceYears: null,
      maxExperienceYears: null,
      educationLevel: null,
      workAuthorizations: [],
      visaSponsorship: null,
      source: null,
      externalId: null,
      closedReason: null,
      customFields: { secret: 'x' },
      assignments: [],
      pipeline: [{ id: 'st1', key: 'new', name: 'New', type: 'NEW', category: 'ACTIVE', color: '#000', order: 1, isTerminal: false, slaDays: null, applicationCount: 3 }],
      hasCustomPipeline: false,
    } as unknown as JobDetail;
    const open = openJobDetail(detail);
    const json = JSON.stringify(open);
    for (const leak of ['billRate', 'margin', 'customFields', 'contact', 'applicantCount', 'payRate']) {
      expect(json).not.toContain(leak);
    }
    expect(open.stages).toEqual([{ id: 'st1', name: 'New', category: 'ACTIVE', order: 1 }]);
    expect(open.owner).toEqual({ id: 'u1', name: 'Owner One' });
  });

  it('documents every public route in the OpenAPI document', () => {
    const document = buildOpenApiDocument('https://api.example.test/api/v1/open') as { paths: Record<string, Record<string, unknown>> };
    const prototype = OpenApiController.prototype as unknown as Record<string, unknown>;
    const routes = Object.getOwnPropertyNames(prototype)
      .filter((name) => name !== 'constructor')
      .map((name) => {
        const handler = prototype[name] as object;
        const path = Reflect.getMetadata(PATH_METADATA, handler) as string;
        const method = String(RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler) as number]).toLowerCase();
        return { path: `/${path.replace(/:(\w+)/g, '{$1}')}`, method };
      });
    expect(routes.length).toBeGreaterThanOrEqual(13);
    for (const route of routes) {
      expect(document.paths[route.path]?.[route.method]).toBeDefined();
    }
  });
});
