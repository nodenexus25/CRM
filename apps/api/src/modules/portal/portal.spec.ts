import type { ConfigService } from '@nestjs/config';
import { clientFeedbackSchema, updatePortalProfileSchema } from '@talentflow/types';

import type { AuditService } from '@/common/audit/audit.service';
import type { AppConfig } from '@/config/configuration';
import type { PrismaService } from '@/infra/prisma/prisma.service';
import type { EmailQueueService } from '@/infra/queue/email-queue.service';
import { hashOpaqueToken } from '@/modules/auth/token-hash.util';
import type { CareersService } from '@/modules/careers/careers.service';
import type { EntitlementService } from '@/modules/entitlements/entitlement.service';

import { generatePortalToken, PortalAccessService } from './portal-access.service';
import { nextSubmissionStatus, portalState, PortalService } from './portal.service';

const config = {
  get: (key: string) => (key === 'appUrl' ? 'https://app.test' : { encryptionKey: Buffer.alloc(32, 9) }),
} as unknown as ConfigService<AppConfig, true>;

const stage = (type: string, category = 'ACTIVE') => ({ type, category }) as never;

describe('portal: candidate-facing state', () => {
  it('never exposes stage names, only plain states', () => {
    expect(portalState({ status: 'ACTIVE', isRejected: false, stage: stage('SOURCING') })).toBe('RECEIVED');
    expect(portalState({ status: 'ACTIVE', isRejected: false, stage: stage('SCREENING') })).toBe('IN_REVIEW');
    expect(portalState({ status: 'ACTIVE', isRejected: false, stage: stage('CLIENT_REVIEW') })).toBe('IN_REVIEW');
    expect(portalState({ status: 'ACTIVE', isRejected: false, stage: stage('INTERVIEW') })).toBe('INTERVIEWING');
    expect(portalState({ status: 'ACTIVE', isRejected: false, stage: stage('OFFER') })).toBe('OFFER');
    expect(portalState({ status: 'PLACED', isRejected: false, stage: stage('PLACEMENT', 'HIRED') })).toBe('HIRED');
    expect(portalState({ status: 'ACTIVE', isRejected: true, stage: stage('INTERVIEW') })).toBe('NOT_SELECTED');
    expect(portalState({ status: 'REJECTED', isRejected: false, stage: stage('REJECTED', 'REJECTED') })).toBe('NOT_SELECTED');
    expect(portalState({ status: 'WITHDRAWN', isRejected: false, stage: stage('WITHDRAWN', 'WITHDRAWN') })).toBe('WITHDRAWN');
    expect(portalState({ status: 'ON_HOLD', isRejected: false, stage: stage('SCREENING') })).toBe('ON_HOLD');
  });
});

describe('portal: client feedback', () => {
  it('moves the client-facing status forward, never backwards past an offer', () => {
    expect(nextSubmissionStatus('SUBMITTED', 'INTERESTED')).toBe('SHORTLISTED');
    expect(nextSubmissionStatus('CLIENT_VIEWED', 'INTERVIEW_REQUESTED')).toBe('SHORTLISTED');
    expect(nextSubmissionStatus('INTERVIEWING', 'INTERESTED')).toBe('INTERVIEWING');
    expect(nextSubmissionStatus('SHORTLISTED', 'NOT_INTERESTED')).toBe('REJECTED');
    expect(nextSubmissionStatus('OFFERED', 'NOT_INTERESTED')).toBe('OFFERED');
    expect(nextSubmissionStatus('SUBMITTED', 'QUESTION')).toBe('CLIENT_VIEWED');
    expect(nextSubmissionStatus('SHORTLISTED', 'QUESTION')).toBe('SHORTLISTED');
  });

  it('asks for a reason when saying no, and for the question itself', () => {
    expect(clientFeedbackSchema.safeParse({ decision: 'INTERESTED' }).success).toBe(true);
    expect(clientFeedbackSchema.safeParse({ decision: 'NOT_INTERESTED' }).success).toBe(false);
    expect(clientFeedbackSchema.safeParse({ decision: 'QUESTION', comment: '' }).success).toBe(false);
    expect(clientFeedbackSchema.safeParse({ decision: 'NOT_INTERESTED', comment: 'Needs more Go' }).success).toBe(true);
    expect(clientFeedbackSchema.safeParse({ decision: 'APPROVE' }).success).toBe(false);
  });

  it('accepts only the profile fields a candidate may change, and a real LinkedIn URL', () => {
    const parsed = updatePortalProfileSchema.parse({ phone: '', currentTitle: 'Engineer', email: 'evil@x.test', tenantId: 'other' });
    expect(parsed).toEqual({ phone: null, currentTitle: 'Engineer' });
    expect(updatePortalProfileSchema.safeParse({ linkedinUrl: 'https://www.linkedin.com/in/ada' }).success).toBe(true);
    expect(updatePortalProfileSchema.safeParse({ linkedinUrl: 'javascript:alert(1)' }).success).toBe(false);
    expect(updatePortalProfileSchema.safeParse({ linkedinUrl: 'https://linkedin.com.evil.test/in/ada' }).success).toBe(false);
  });
});

describe('portal: tokens', () => {
  const future = new Date(Date.now() + 3_600_000);
  const base = {
    id: 'tok1',
    tenantId: 't1',
    kind: 'CANDIDATE',
    email: 'ada@example.test',
    candidateId: 'c1',
    clientContactId: null,
    clientId: null,
    expiresAt: future,
    revokedAt: null,
    lastUsedAt: null,
    tenant: { status: 'ACTIVE', deletedAt: null },
  };

  function service(row: Record<string, unknown> | null, candidate: unknown = { id: 'c1' }) {
    const lookups: unknown[] = [];
    const updates: unknown[] = [];
    const prisma = {
      asSystem: (fn: () => unknown) => fn(),
      client: {
        portalAccessToken: {
          findUnique: async (args: unknown) => {
            lookups.push(args);
            return row;
          },
          update: async (args: unknown) => updates.push(args),
        },
        candidate: { findFirst: async () => candidate },
      },
    } as unknown as PrismaService;
    const access = new PortalAccessService(prisma, {} as EmailQueueService, {} as EntitlementService, {} as CareersService, {} as AuditService, config);
    return { access, lookups, updates };
  }

  it('generates long prefixed tokens and stores only their hash', async () => {
    const token = generatePortalToken();
    expect(token).toMatch(/^tfp_[A-Za-z0-9_-]{43}$/);
    expect(generatePortalToken()).not.toBe(token);

    const { access, lookups } = service(base);
    await access.authenticate(token, 'CANDIDATE', '203.0.113.9');
    expect(lookups[0]).toMatchObject({ where: { tokenHash: hashOpaqueToken(token) } });
    expect(JSON.stringify(lookups[0])).not.toContain(token);
  });

  it('refuses malformed tokens without a lookup', async () => {
    const { access, lookups } = service(base);
    await expect(access.authenticate(undefined, 'CANDIDATE', null)).rejects.toMatchObject({ status: 401 });
    await expect(access.authenticate('tf_live_abc', 'CANDIDATE', null)).rejects.toMatchObject({ status: 401 });
    await expect(access.authenticate(`tfp_${'a'.repeat(200)}`, 'CANDIDATE', null)).rejects.toMatchObject({ status: 401 });
    expect(lookups).toHaveLength(0);
  });

  it('refuses unknown, revoked, expired, suspended and wrong-portal tokens', async () => {
    const token = generatePortalToken();
    await expect(service(null).access.authenticate(token, 'CANDIDATE', null)).rejects.toMatchObject({ status: 401 });
    await expect(service({ ...base, revokedAt: new Date() }).access.authenticate(token, 'CANDIDATE', null)).rejects.toMatchObject({ status: 401 });
    await expect(service({ ...base, expiresAt: new Date(Date.now() - 1) }).access.authenticate(token, 'CANDIDATE', null)).rejects.toMatchObject({ status: 401 });
    await expect(service({ ...base, tenant: { status: 'SUSPENDED', deletedAt: null } }).access.authenticate(token, 'CANDIDATE', null)).rejects.toMatchObject({ status: 401 });
    await expect(service(base).access.authenticate(token, 'CLIENT', null)).rejects.toMatchObject({ status: 403 });
    await expect(service(base, null).access.authenticate(token, 'CANDIDATE', null)).rejects.toMatchObject({ status: 401 });
  });

  it('records use at most once a minute', async () => {
    const token = generatePortalToken();
    const fresh = service(base);
    const principal = await fresh.access.authenticate(token, null, '203.0.113.9');
    expect(principal).toMatchObject({ tenantId: 't1', kind: 'CANDIDATE', candidateId: 'c1' });
    expect(fresh.updates).toHaveLength(1);

    const recent = service({ ...base, lastUsedAt: new Date(Date.now() - 10_000) });
    await recent.access.authenticate(token, 'CANDIDATE', null);
    expect(recent.updates).toHaveLength(0);
  });

  it('binds résumé upload tokens to the workspace, candidate and résumé', () => {
    const portal = new PortalService({} as PrismaService, {} as never, {} as never, {} as never, {} as AuditService, config) as unknown as {
      signUpload(t: string, c: string, r: string): string;
      verifyUpload(token: string): unknown;
    };
    const token = portal.signUpload('t1', 'c1', 'r1');
    expect(portal.verifyUpload(token)).toEqual({ tenantId: 't1', candidateId: 'c1', resumeId: 'r1' });
    const [payload, mac] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ t: 't1', c: 'c2', r: 'r1', e: Date.now() + 60_000 })).toString('base64url');
    expect(portal.verifyUpload(`${forged}.${mac}`)).toBeNull();
    expect(portal.verifyUpload(`${payload}.${mac}.x`)).toBeNull();
    expect(portal.verifyUpload('nonsense')).toBeNull();
  });
});
