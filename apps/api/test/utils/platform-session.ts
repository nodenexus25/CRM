import type { User } from '@prisma/client';

import { stepAt, totpForStep } from '@/modules/security/totp';

import { createTenantScenario, createUser, TEST_PASSWORD } from '../factories';
import { TestHttpClient } from './test-http';

export interface PlatformSession {
  http: TestHttpClient;
  staff: User;
  secret: string;
  /** Last TOTP step used; the next code to use is `totpForStep(secret, step + 1)`. */
  step: number;
}

/**
 * A super admin with a platform session, as the console needs since Phase 5 /
 * Module 5: a super admin in the platform workspace enrols 2FA, then signs in
 * through `POST /auth/admin/login` with a code.
 */
export async function platformSession(server: ConstructorParameters<typeof TestHttpClient>[0], prefix: string): Promise<PlatformSession> {
  const platform = await createTenantScenario({ name: 'Platform', isPlatform: true });
  const staff = await createUser({
    tenantId: platform.tenant.id,
    email: `staff-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.test`,
    roleKey: 'TENANT_ADMIN',
    isSuperAdmin: true,
  });
  const http = new TestHttpClient(server, prefix);
  const { secret, step } = await platformLogin(http, staff.email);
  return { http, staff, secret, step };
}

/** Enrols 2FA for `email` (signing in normally first), then opens a platform session on `http`. */
export async function platformLogin(http: TestHttpClient, email: string): Promise<{ secret: string; step: number }> {
  const login = await http.login(email, TEST_PASSWORD);
  if (login.status !== 200) throw new Error(`Sign-in failed: ${login.status} ${JSON.stringify(login.body)}`);
  const begin = await http.post('/security/2fa/enroll');
  if (begin.status !== 200) throw new Error(`2FA enrolment failed: ${begin.status} ${JSON.stringify(begin.body)}`);
  const secret: string = begin.body.data.secret;
  const step = stepAt(Date.now());
  const confirm = await http.post('/security/2fa/confirm', { body: { code: totpForStep(secret, step) } });
  if (confirm.status !== 200) throw new Error(`2FA confirmation failed: ${confirm.status} ${JSON.stringify(confirm.body)}`);

  http.clearCookies();
  const challenge = await http.post('/auth/admin/login', { body: { email, password: TEST_PASSWORD } });
  if (challenge.status !== 200) throw new Error(`Platform sign-in failed: ${challenge.status} ${JSON.stringify(challenge.body)}`);
  const verified = await http.post('/auth/login/2fa', {
    body: { challengeToken: challenge.body.data.challengeToken, code: totpForStep(secret, step + 1) },
  });
  if (verified.status !== 200) throw new Error(`Platform 2FA failed: ${verified.status} ${JSON.stringify(verified.body)}`);
  return { secret, step: step + 1 };
}
