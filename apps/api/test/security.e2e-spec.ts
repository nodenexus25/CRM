import { requestContext } from '@/common/request-context';
import { DataExportService } from '@/modules/compliance/data-export.service';
import { RetentionService } from '@/modules/compliance/retention.service';
import { WorkspaceDeletionService } from '@/modules/compliance/workspace-deletion.service';
import { SecurityPolicyService } from '@/modules/security/security-policy.service';
import { stepAt, totpForStep } from '@/modules/security/totp';

import { createCandidate, createTenantScenario, subscribeTenant, TEST_PASSWORD, type TenantScenario } from './factories';
import { disconnectTestDatabases, getSystemPrisma, resetDatabase } from './utils/db';
import { createTestApp, type TestApp } from './utils/test-app';
import { TestHttpClient } from './utils/test-http';

const DAY = 86_400_000;

/**
 * Phase 5 / Module 4: TOTP 2FA, trusted devices, sessions, the workspace
 * security policy (2FA requirement, IP allowlist, password rules), and data
 * rights — candidate export and erasure, workspace export, audit CSV,
 * retention, and workspace deletion with a verifiable certificate.
 */
describe('Account security & compliance (e2e)', () => {
  let testApp: TestApp;
  let alpha: TenantScenario;
  let beta: TenantScenario;

  beforeAll(async () => {
    testApp = await createTestApp();
  });

  beforeEach(async () => {
    await resetDatabase();
    alpha = await createTenantScenario({ name: 'Alpha Security' });
    beta = await createTenantScenario({ name: 'Beta Security' });
    for (const scenario of [alpha, beta]) {
      await subscribeTenant(scenario.tenant.id, 'GROWTH', {
        status: 'TRIALING',
        trialEndsAt: new Date(Date.now() + 10 * DAY),
        currentPeriodStart: null,
        currentPeriodEnd: null,
      });
    }
  });

  afterAll(async () => {
    await testApp.close();
    await disconnectTestDatabases();
  });

  const client = () => new TestHttpClient(testApp.server, testApp.prefix);
  async function signedIn(email: string): Promise<TestHttpClient> {
    const http = client();
    const response = await http.login(email, TEST_PASSWORD);
    expect(response.status).toBe(200);
    expect(response.body.data.twoFactorRequired).toBeUndefined();
    return http;
  }

  /** Enrols 2FA for the signed-in user; returns the secret, the step used and the recovery codes. */
  async function enrol(http: TestHttpClient) {
    const begin = await http.post('/security/2fa/enroll');
    expect(begin.status).toBe(200);
    const secret: string = begin.body.data.secret;
    expect(begin.body.data.otpauthUri).toContain(`secret=${secret}`);
    const step = stepAt(Date.now());
    const confirm = await http.post('/security/2fa/confirm', { body: { code: totpForStep(secret, step) } });
    expect(confirm.status).toBe(200);
    const recoveryCodes: string[] = confirm.body.data.recoveryCodes;
    expect(recoveryCodes).toHaveLength(10);
    return { secret, step, recoveryCodes };
  }

  describe('two-factor authentication', () => {
    it('enrols, then asks for a code at sign-in and refuses a replayed one', async () => {
      const http = await signedIn(alpha.recruiter.email);
      const { secret, step } = await enrol(http);

      const status = await http.get('/security/2fa');
      expect(status.body.data).toMatchObject({ enabled: true, recoveryCodesRemaining: 10, required: false });
      const stored = await getSystemPrisma().userTwoFactor.findUniqueOrThrow({ where: { userId: alpha.recruiter.id } });
      expect(stored.secretEncrypted).not.toContain(secret);
      expect(JSON.stringify(stored.recoveryCodes)).not.toMatch(/[a-z2-9]{5}-[a-z2-9]{5}/);

      const second = client();
      const login = await second.login(alpha.recruiter.email, TEST_PASSWORD);
      expect(login.status).toBe(200);
      expect(login.body.data).toMatchObject({ twoFactorRequired: true });
      expect(second.accessToken).toBeUndefined();
      const challengeToken: string = login.body.data.challengeToken;

      // The code already used to confirm enrolment cannot be replayed.
      const replay = await second.post('/auth/login/2fa', { body: { challengeToken, code: totpForStep(secret, step) } });
      expect(replay.status).toBe(401);
      expect(replay.body.code).toBe('TWO_FACTOR_INVALID');

      const ok = await second.post('/auth/login/2fa', { body: { challengeToken, code: totpForStep(secret, step + 1) } });
      expect(ok.status).toBe(200);
      expect(ok.body.data.user.email).toBe(alpha.recruiter.email);
      expect((await second.get('/auth/session')).status).toBe(200);

      // The challenge is single use.
      const again = await client().post('/auth/login/2fa', { body: { challengeToken, code: totpForStep(secret, step + 1) } });
      expect(again.status).toBe(401);
    });

    it('accepts each recovery code once', async () => {
      const http = await signedIn(alpha.recruiter.email);
      const { recoveryCodes } = await enrol(http);

      const first = client();
      const login = await first.login(alpha.recruiter.email, TEST_PASSWORD);
      const ok = await first.post('/auth/login/2fa', {
        body: { challengeToken: login.body.data.challengeToken, recoveryCode: recoveryCodes[0]!.toUpperCase() },
      });
      expect(ok.status).toBe(200);
      expect((await first.get('/security/2fa')).body.data.recoveryCodesRemaining).toBe(9);

      const reuse = client();
      const login2 = await reuse.login(alpha.recruiter.email, TEST_PASSWORD);
      const refused = await reuse.post('/auth/login/2fa', {
        body: { challengeToken: login2.body.data.challengeToken, recoveryCode: recoveryCodes[0] },
      });
      expect(refused.status).toBe(401);
    });

    it('remembers a trusted device and skips the code there only', async () => {
      const http = await signedIn(alpha.recruiter.email);
      const { secret, step } = await enrol(http);

      const device = client();
      const login = await device.login(alpha.recruiter.email, TEST_PASSWORD);
      const ok = await device.post('/auth/login/2fa', {
        body: { challengeToken: login.body.data.challengeToken, code: totpForStep(secret, step + 1), rememberDevice: true },
      });
      expect(ok.status).toBe(200);
      expect((await device.get('/security/trusted-devices')).body.data).toHaveLength(1);

      await device.post('/auth/logout');
      const back = await device.login(alpha.recruiter.email, TEST_PASSWORD);
      expect(back.status).toBe(200);
      expect(back.body.data.twoFactorRequired).toBeUndefined();

      const elsewhere = await client().login(alpha.recruiter.email, TEST_PASSWORD);
      expect(elsewhere.body.data.twoFactorRequired).toBe(true);
    });

    it('turns off only with the password and a current code', async () => {
      const http = await signedIn(alpha.recruiter.email);
      const { secret, step } = await enrol(http);
      const wrong = await http.post('/security/2fa/disable', { body: { password: 'not-the-password', code: totpForStep(secret, step + 1) } });
      expect(wrong.status).toBe(422);
      const off = await http.post('/security/2fa/disable', { body: { password: TEST_PASSWORD, code: totpForStep(secret, step + 1) } });
      expect(off.status).toBe(200);
      expect((await http.get('/security/2fa')).body.data.enabled).toBe(false);
    });
  });

  describe('sessions', () => {
    it('lists sessions, marks the current one, and signs another out immediately', async () => {
      const laptop = await signedIn(alpha.recruiter.email);
      const phone = await signedIn(alpha.recruiter.email);

      const list = await laptop.get('/security/sessions');
      expect(list.status).toBe(200);
      expect(list.body.data).toHaveLength(2);
      const other = list.body.data.find((s: { current: boolean }) => !s.current);
      expect(list.body.data.filter((s: { current: boolean }) => s.current)).toHaveLength(1);

      expect((await laptop.delete(`/security/sessions/${other.id}`)).status).toBe(200);
      // The revoked session's access token stops working before it expires.
      expect((await phone.get('/auth/session')).status).toBe(401);
      expect((await phone.post('/auth/refresh')).status).toBe(401);
      expect((await laptop.get('/auth/session')).status).toBe(200);
    });

    it('an admin signs a member out, but not a member of another workspace', async () => {
      const member = await signedIn(alpha.recruiter.email);
      const admin = await signedIn(alpha.admin.email);
      const out = await admin.post(`/security/members/${alpha.recruiter.id}/sign-out`);
      expect(out.status).toBe(200);
      expect(out.body.data.revoked).toBe(1);
      expect((await member.get('/auth/session')).status).toBe(401);

      expect((await admin.post(`/security/members/${beta.recruiter.id}/sign-out`)).status).toBe(404);
      expect((await admin.post(`/security/members/${beta.recruiter.id}/reset-2fa`)).status).toBe(404);
      const viewer = await signedIn(alpha.viewer.email);
      expect((await viewer.post(`/security/members/${alpha.recruiter.id}/sign-out`)).status).toBe(403);
    });
  });

  describe('workspace security policy', () => {
    it('is admin-only and refuses saves that would lock the admin out', async () => {
      const viewer = await signedIn(alpha.viewer.email);
      expect((await viewer.get('/security/policy')).status).toBe(403);

      const admin = await signedIn(alpha.admin.email);
      const view = await admin.get('/security/policy');
      expect(view.status).toBe(200);
      expect(view.body.data).toMatchObject({ require2fa: false, ipAllowlist: [], passwordMinLength: 10 });
      expect(view.body.data.sso.available).toBe(false);

      const lockout = await admin.put('/security/policy', { body: { ipAllowlist: ['203.0.113.0/24'] } });
      expect(lockout.status).toBe(422);
      expect(lockout.body.details).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'self_lockout' })]));

      const no2fa = await admin.put('/security/policy', { body: { require2fa: true } });
      expect(no2fa.status).toBe(422);
      expect(no2fa.body.details).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'self_2fa_missing' })]));

      const sso = await admin.put('/security/policy', { body: { ssoEnforced: true } });
      expect(sso.status).toBe(422);

      const ok = await admin.put('/security/policy', { body: { ipAllowlist: ['127.0.0.1', '::1', '10.0.0.0/8'], passwordMinLength: 14 } });
      expect(ok.status).toBe(200);
      expect(ok.body.data.passwordMinLength).toBe(14);
      expect((await admin.get('/candidates')).status).toBe(200);

      // Beta is untouched.
      const betaAdmin = await signedIn(beta.admin.email);
      expect((await betaAdmin.get('/security/policy')).body.data.passwordMinLength).toBe(10);
    });

    it('refuses sign-in and requests from outside the IP allowlist', async () => {
      const http = await signedIn(alpha.recruiter.email);
      await getSystemPrisma().tenantSecurityPolicy.create({ data: { tenantId: alpha.tenant.id, ipAllowlist: ['203.0.113.0/24'] } });
      await testApp.app.get(SecurityPolicyService).invalidate(alpha.tenant.id);

      const blocked = await http.get('/candidates');
      expect(blocked.status).toBe(403);
      expect(blocked.body.code).toBe('IP_NOT_ALLOWED');
      const login = await client().login(alpha.recruiter.email, TEST_PASSWORD);
      expect(login.status).toBe(403);
      expect(login.body.code).toBe('IP_NOT_ALLOWED');
      // Another workspace's members are unaffected.
      await signedIn(beta.recruiter.email);
    });

    it('sends members without 2FA to set it up when the workspace requires it', async () => {
      const http = await signedIn(alpha.recruiter.email);
      await getSystemPrisma().tenantSecurityPolicy.create({ data: { tenantId: alpha.tenant.id, require2fa: true } });
      await testApp.app.get(SecurityPolicyService).invalidate(alpha.tenant.id);

      const blocked = await http.get('/candidates');
      expect(blocked.status).toBe(403);
      expect(blocked.body.code).toBe('TWO_FACTOR_SETUP_REQUIRED');
      expect(blocked.body.nextAction).toBe('SETUP_TWO_FACTOR');
      expect((await http.get('/security/2fa')).body.data.required).toBe(true);

      await enrol(http);
      expect((await http.get('/candidates')).status).toBe(200);
      // With 2FA required it cannot be switched off.
      const off = await http.post('/security/2fa/disable', { body: { password: TEST_PASSWORD, code: '000000' } });
      expect(off.status).toBeGreaterThanOrEqual(400);
      expect((await http.get('/security/2fa')).body.data.enabled).toBe(true);
    });

    it('enforces password age and minimum length', async () => {
      const http = await signedIn(alpha.recruiter.email);
      const otherDevice = await signedIn(alpha.recruiter.email);
      await getSystemPrisma().tenantSecurityPolicy.create({
        data: { tenantId: alpha.tenant.id, passwordMaxAgeDays: 30, passwordMinLength: 16 },
      });
      await getSystemPrisma().user.update({ where: { id: alpha.recruiter.id }, data: { passwordChangedAt: new Date(Date.now() - 60 * DAY) } });
      await testApp.app.get(SecurityPolicyService).invalidate(alpha.tenant.id);

      const expired = await http.get('/candidates');
      expect(expired.status).toBe(403);
      expect(expired.body.code).toBe('PASSWORD_EXPIRED');

      const short = await http.post('/auth/change-password', {
        body: { currentPassword: TEST_PASSWORD, newPassword: 'Sh0rt-but-ok!', confirmPassword: 'Sh0rt-but-ok!' },
      });
      expect(short.status).toBe(422);
      const changed = await http.post('/auth/change-password', {
        body: { currentPassword: TEST_PASSWORD, newPassword: 'L0nger-Passphrase!', confirmPassword: 'L0nger-Passphrase!' },
      });
      expect(changed.status).toBe(200);
      // The session that changed it stays signed in, and is no longer blocked; the other device is signed out.
      expect((await http.get('/candidates')).status).toBe(200);
      expect((await otherDevice.get('/auth/session')).status).toBe(401);
      const fresh = client();
      expect((await fresh.login(alpha.recruiter.email, 'L0nger-Passphrase!')).status).toBe(200);
      expect((await fresh.get('/candidates')).status).toBe(200);
    });
  });

  describe('candidate data rights', () => {
    it('exports one candidate’s data, and only within the workspace', async () => {
      const candidate = await createCandidate(alpha.tenant.id, { firstName: 'Priya', lastName: 'Rao' });
      const admin = await signedIn(alpha.admin.email);
      const exported = await admin.post(`/compliance/candidates/${candidate.id}/export`);
      expect(exported.status).toBe(200);
      expect(exported.body.data).toMatchObject({ kind: 'CANDIDATE', status: 'READY', subjectId: candidate.id });
      expect(exported.body.data.url).toMatch(/^https?:\/\//);

      const viewer = await signedIn(alpha.viewer.email);
      expect((await viewer.post(`/compliance/candidates/${candidate.id}/export`)).status).toBe(403);
      const betaAdmin = await signedIn(beta.admin.email);
      expect((await betaAdmin.post(`/compliance/candidates/${candidate.id}/export`)).status).toBe(404);
    });

    it('erases a candidate in place, keeps only hashes, and refuses a second erase', async () => {
      const candidate = await createCandidate(alpha.tenant.id, { firstName: 'Priya', lastName: 'Rao', email: 'priya@example.test' });
      await getSystemPrisma().candidateEmail.create({ data: { tenantId: alpha.tenant.id, candidateId: candidate.id, address: 'priya@example.test', isPrimary: true } });
      await getSystemPrisma().note.create({
        data: { tenantId: alpha.tenant.id, entityType: 'CANDIDATE', entityId: candidate.id, candidateId: candidate.id, body: 'Prefers Pune' },
      });
      const admin = await signedIn(alpha.admin.email);

      const wrongName = await admin.post(`/compliance/candidates/${candidate.id}/erase`, { body: { reason: 'Candidate request by email', confirmName: 'Someone Else' } });
      expect(wrongName.status).toBe(422);

      const betaAdmin = await signedIn(beta.admin.email);
      expect((await betaAdmin.post(`/compliance/candidates/${candidate.id}/erase`, { body: { reason: 'x request', confirmName: 'Priya Rao' } })).status).toBe(404);

      const erased = await admin.post(`/compliance/candidates/${candidate.id}/erase`, { body: { reason: 'Candidate request by email', confirmName: 'priya rao' } });
      expect(erased.status).toBe(200);
      expect(erased.body.data.candidateId).toBe(candidate.id);

      const row = await getSystemPrisma().candidate.findUniqueOrThrow({ where: { id: candidate.id } });
      expect(row.status).toBe('ERASED');
      expect(`${row.firstName} ${row.lastName}`).not.toContain('Priya');
      expect(row.email).toBeNull();
      expect(await getSystemPrisma().candidateEmail.count({ where: { candidateId: candidate.id } })).toBe(0);
      expect(await getSystemPrisma().note.count({ where: { candidateId: candidate.id } })).toBe(0);

      const record = await getSystemPrisma().erasureRecord.findFirstOrThrow({ where: { candidateId: candidate.id } });
      expect(record.source).toBe('request');
      expect(JSON.stringify(record)).not.toContain('priya@example.test');
      expect(record.subjectHashes.length).toBeGreaterThan(0);

      expect((await admin.post(`/compliance/candidates/${candidate.id}/erase`, { body: { reason: 'again please', confirmName: 'Erased candidate' } })).status).toBe(422);
      const list = await admin.get('/compliance/erasures');
      expect(list.body.data).toHaveLength(1);
      expect((await betaAdmin.get('/compliance/erasures')).body.data).toHaveLength(0);
    });

    it('erases candidates inactive past the retention period and purges old audit entries', async () => {
      const old = new Date(Date.now() - 800 * DAY);
      const stale = await createCandidate(alpha.tenant.id, { updatedAt: old, createdAt: old });
      const fresh = await createCandidate(alpha.tenant.id);
      const betaStale = await createCandidate(beta.tenant.id, { updatedAt: old, createdAt: old });
      await getSystemPrisma().tenantSecurityPolicy.create({ data: { tenantId: alpha.tenant.id, candidateRetentionMonths: 12, auditRetentionDays: 365 } });
      await getSystemPrisma().auditLog.create({
        data: { tenantId: alpha.tenant.id, action: 'VIEW', entity: 'Candidate', createdAt: new Date(Date.now() - 400 * DAY) },
      });

      const result = await testApp.app.get(RetentionService).sweep();
      expect(result.candidatesErased).toBe(1);
      expect(result.auditEntriesPurged).toBeGreaterThanOrEqual(1);
      expect((await getSystemPrisma().candidate.findUniqueOrThrow({ where: { id: stale.id } })).status).toBe('ERASED');
      expect((await getSystemPrisma().candidate.findUniqueOrThrow({ where: { id: fresh.id } })).status).not.toBe('ERASED');
      // Beta has no retention policy.
      expect((await getSystemPrisma().candidate.findUniqueOrThrow({ where: { id: betaStale.id } })).status).not.toBe('ERASED');
      expect((await getSystemPrisma().erasureRecord.findFirstOrThrow({ where: { candidateId: stale.id } })).source).toBe('retention');
    });
  });

  describe('workspace export and audit CSV', () => {
    it('builds a full workspace export and gives a download link', async () => {
      await createCandidate(alpha.tenant.id, { firstName: 'Zip', lastName: 'Me' });
      const admin = await signedIn(alpha.admin.email);
      const requested = await admin.post('/compliance/exports');
      expect(requested.status).toBe(202);
      expect(requested.body.data.status).toBe('QUEUED');
      expect((await admin.post('/compliance/exports')).status).toBe(409);

      // The worker may already be on it; build it here too (the build is idempotent once READY).
      await requestContext.runInTenant(alpha.tenant.id, () => testApp.app.get(DataExportService).buildWorkspaceExport(requested.body.data.id)).catch(() => undefined);
      let item: { status: string; counts: Record<string, number>; sizeBytes: number } | undefined;
      for (let i = 0; i < 40; i += 1) {
        item = (await admin.get('/compliance/exports')).body.data[0];
        if (item?.status === 'READY') break;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      expect(item?.status).toBe('READY');
      expect(item!.counts.candidate).toBe(1);
      expect(item!.counts.user).toBe(3);
      expect(item!.sizeBytes).toBeGreaterThan(0);

      const download = await admin.get(`/compliance/exports/${requested.body.data.id}/download`);
      expect(download.status).toBe(200);
      expect(download.body.data.url).toMatch(/^https?:\/\//);

      const betaAdmin = await signedIn(beta.admin.email);
      expect((await betaAdmin.get(`/compliance/exports/${requested.body.data.id}/download`)).status).toBe(404);
      expect((await betaAdmin.get('/compliance/exports')).body.data).toHaveLength(0);
      const recruiter = await signedIn(alpha.recruiter.email);
      expect((await recruiter.post('/compliance/exports')).status).toBe(403);
    });

    it('exports the audit trail as CSV for audit readers only', async () => {
      const admin = await signedIn(alpha.admin.email);
      const exported = await admin.post('/compliance/audit-log/export');
      expect(exported.status).toBe(200);
      expect(exported.body.data.rows).toBeGreaterThanOrEqual(1);
      expect(exported.body.data.truncated).toBe(false);
      const viewer = await signedIn(alpha.viewer.email);
      expect((await viewer.post('/compliance/audit-log/export')).status).toBe(403);
    });
  });

  describe('workspace deletion', () => {
    it('needs the typed name and password, can be canceled, and runs after the cooling period', async () => {
      const prisma = getSystemPrisma();
      await createCandidate(alpha.tenant.id);
      const invoice = await prisma.invoice.create({
        data: { tenantId: alpha.tenant.id, number: 'TF/2026-27/000901', status: 'PAID', totalCents: 1180000, currency: 'INR' },
      });
      const admin = await signedIn(alpha.admin.email);
      const recruiter = await signedIn(alpha.recruiter.email);
      expect((await recruiter.post('/compliance/deletion', { body: { confirmName: 'Alpha Security', password: TEST_PASSWORD } })).status).toBe(403);

      expect((await admin.post('/compliance/deletion', { body: { confirmName: 'Alpha', password: TEST_PASSWORD } })).status).toBe(422);
      expect((await admin.post('/compliance/deletion', { body: { confirmName: 'Alpha Security', password: 'wrong-password' } })).status).toBe(422);

      const scheduled = await admin.post('/compliance/deletion', { body: { confirmName: 'Alpha Security', password: TEST_PASSWORD, reason: 'Moving on' } });
      expect(scheduled.status).toBe(200);
      const when = new Date(scheduled.body.data.pending.scheduledFor).getTime();
      expect(when).toBeGreaterThan(Date.now() + 13 * DAY);
      expect((await admin.post('/compliance/deletion', { body: { confirmName: 'Alpha Security', password: TEST_PASSWORD } })).status).toBe(409);
      // The workspace keeps working while the deletion is pending.
      expect((await admin.get('/candidates')).status).toBe(200);

      const canceled = await admin.delete('/compliance/deletion');
      expect(canceled.status).toBe(200);
      expect(canceled.body.data.pending).toBeNull();

      await admin.post('/compliance/deletion', { body: { confirmName: 'Alpha Security', password: TEST_PASSWORD } });
      // Nothing happens before the date.
      expect(await testApp.app.get(WorkspaceDeletionService).executeDue()).toEqual([]);
      await prisma.tenantDeletionRequest.updateMany({ where: { tenantId: alpha.tenant.id }, data: { scheduledFor: new Date(Date.now() - 1000) } });

      const numbers = await testApp.app.get(WorkspaceDeletionService).executeDue();
      expect(numbers).toHaveLength(1);
      expect(numbers[0]).toMatch(/^DC-\d{4}-\d{6}$/);

      expect(await prisma.tenant.findUnique({ where: { id: alpha.tenant.id } })).toBeNull();
      expect(await prisma.candidate.count({ where: { tenantId: alpha.tenant.id } })).toBe(0);
      expect(await prisma.user.count({ where: { tenantId: alpha.tenant.id } })).toBe(0);
      const retained = await prisma.retainedInvoice.findUniqueOrThrow({ where: { originalId: invoice.id } });
      expect(retained.number).toBe('TF/2026-27/000901');
      expect(retained.retainUntil.getTime()).toBeGreaterThan(Date.now() + 7 * 365 * DAY);

      const verify = await client().get(`/deletion-certificates/${numbers[0]}`);
      expect(verify.status).toBe(200);
      expect(verify.body.data).toMatchObject({ tenantName: 'Alpha Security', retained: expect.objectContaining({ invoices: 1 }) });
      expect(verify.body.data.counts.candidates).toBe(1);
      expect(verify.body.data.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect((await client().get('/deletion-certificates/DC-1999-000001')).status).toBe(404);

      // Signed-in sessions of the deleted workspace stop working; beta is untouched.
      expect((await admin.get('/candidates')).status).toBe(401);
      await signedIn(beta.admin.email);
      expect(await prisma.user.count({ where: { tenantId: beta.tenant.id } })).toBe(3);
    });

    it('is scoped to the workspace that asked', async () => {
      const betaAdmin = await signedIn(beta.admin.email);
      expect((await betaAdmin.get('/compliance/deletion')).body.data.pending).toBeNull();
      const admin = await signedIn(alpha.admin.email);
      await admin.post('/compliance/deletion', { body: { confirmName: 'Alpha Security', password: TEST_PASSWORD } });
      expect((await betaAdmin.get('/compliance/deletion')).body.data.pending).toBeNull();
      expect((await betaAdmin.delete('/compliance/deletion')).status).toBe(404);
      expect((await admin.get('/compliance/deletion')).body.data.pending).not.toBeNull();
    });
  });
});
