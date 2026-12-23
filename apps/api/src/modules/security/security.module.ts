import { Global, Module } from '@nestjs/common';

import { PasswordService } from '@/modules/auth/password.service';

import { PasswordPolicyService } from './password-policy.service';
import { SecurityAdminController, SecurityController } from './security.controller';
import { SecurityNoticesService } from './security-notices.service';
import { SecurityPolicyService } from './security-policy.service';
import { SessionsService } from './sessions.service';
import { TurnstileService } from './turnstile.service';
import { TwoFactorService } from './two-factor.service';

/**
 * Account security (Phase 5 / Module 4): TOTP two-factor, sessions and
 * remembered devices, and the workspace security policy (2FA requirement, IP
 * allowlist, password rules, session lifetime, SSO settings).
 *
 * Global because the auth flow and the global JWT guard consult it on every
 * request. It owns `PasswordService` too: the 2FA flow needs it, and keeping it
 * here (not in `AuthModule`) means neither module has to import the other.
 */
@Global()
@Module({
  controllers: [SecurityController, SecurityAdminController],
  providers: [PasswordService, SecurityPolicyService, PasswordPolicyService, TwoFactorService, SessionsService, TurnstileService, SecurityNoticesService],
  exports: [PasswordService, SecurityPolicyService, PasswordPolicyService, TwoFactorService, SessionsService, TurnstileService, SecurityNoticesService],
})
export class SecurityModule {}
