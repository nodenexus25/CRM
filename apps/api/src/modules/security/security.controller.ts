import { Controller, Delete, Get, HttpCode, Post, Put } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  sessionIdParamSchema,
  twoFactorConfirmSchema,
  twoFactorDisableSchema,
  updateSecurityPolicySchema,
  type SecurityPolicyView,
  type SessionItem,
  type TrustedDeviceItem,
  type TwoFactorEnrollment,
  type TwoFactorRecoveryCodes,
  type TwoFactorStatus,
  type UpdateSecurityPolicyRequest,
} from '@talentflow/types';
import { z } from 'zod';

import type { AuthenticatedUser } from '@/common/auth/principal';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { AllowWhenReadOnly, AllowWhenSuspended } from '@/common/decorators/entitlements.decorator';
import { RequirePermissions } from '@/common/decorators/require-permissions.decorator';
import { AllowDuringSecuritySetup } from '@/common/decorators/security.decorator';
import { ZodBody, ZodParam } from '@/common/decorators/zod.decorator';

import { SecurityPolicyService } from './security-policy.service';
import { SessionsService } from './sessions.service';
import { TwoFactorService } from './two-factor.service';

const memberParamSchema = z.object({ id: z.string().trim().min(1).max(64) });

/**
 * The signed-in user's own security: second factor, sessions and remembered
 * devices. Reachable before the workspace policy is met (that is how a member
 * enrols 2FA when it becomes required) and while the workspace is read-only.
 */
@ApiTags('security')
@Controller('security')
@AllowDuringSecuritySetup()
@AllowWhenReadOnly()
@AllowWhenSuspended()
export class SecurityController {
  constructor(
    private readonly twoFactor: TwoFactorService,
    private readonly sessions: SessionsService,
  ) {}

  @Get('2fa')
  @ApiOperation({ summary: 'Whether 2FA is on, recovery codes left, and whether the workspace requires it' })
  status(@CurrentUser() user: AuthenticatedUser): Promise<TwoFactorStatus> {
    return this.twoFactor.status(user.id, user.tenantId);
  }

  @Post('2fa/enroll')
  @HttpCode(200)
  @ApiOperation({ summary: 'Start enrolment: a new secret and its otpauth:// URI (not active until confirmed)' })
  enroll(@CurrentUser() user: AuthenticatedUser): Promise<TwoFactorEnrollment> {
    return this.twoFactor.begin(user.id, user.tenantId, user.email);
  }

  @Post('2fa/confirm')
  @HttpCode(200)
  @ApiOperation({ summary: 'Confirm enrolment with a code; returns the recovery codes once' })
  confirm(
    @CurrentUser() user: AuthenticatedUser,
    @ZodBody(twoFactorConfirmSchema) body: { code: string },
  ): Promise<TwoFactorRecoveryCodes> {
    return this.twoFactor.confirm(user.id, body.code);
  }

  @Post('2fa/recovery-codes')
  @HttpCode(200)
  @ApiOperation({ summary: 'Replace the recovery codes (needs a current code)' })
  recoveryCodes(
    @CurrentUser() user: AuthenticatedUser,
    @ZodBody(twoFactorConfirmSchema) body: { code: string },
  ): Promise<TwoFactorRecoveryCodes> {
    return this.twoFactor.regenerateRecoveryCodes(user.id, body.code);
  }

  @Post('2fa/disable')
  @HttpCode(200)
  @ApiOperation({ summary: 'Turn 2FA off (password + current code); refused when the workspace requires it' })
  disable(
    @CurrentUser() user: AuthenticatedUser,
    @ZodBody(twoFactorDisableSchema) body: { password: string; code: string },
  ): Promise<TwoFactorStatus> {
    return this.twoFactor.disable(user.id, user.tenantId, body.password, body.code);
  }

  @Get('sessions')
  @ApiOperation({ summary: 'Signed-in sessions of the current user' })
  listSessions(@CurrentUser() user: AuthenticatedUser): Promise<SessionItem[]> {
    return this.sessions.list(user.id, user.sessionId);
  }

  @Delete('sessions/:id')
  @ApiOperation({ summary: 'Sign one session out' })
  async revokeSession(
    @CurrentUser() user: AuthenticatedUser,
    @ZodParam(sessionIdParamSchema) params: { id: string },
  ): Promise<{ revoked: true }> {
    await this.sessions.revoke(user.id, params.id);
    return { revoked: true };
  }

  @Post('sessions/revoke-others')
  @HttpCode(200)
  @ApiOperation({ summary: 'Sign out every other session' })
  async revokeOthers(@CurrentUser() user: AuthenticatedUser): Promise<{ revoked: number }> {
    return { revoked: await this.sessions.revokeOthers(user.id, user.sessionId) };
  }

  @Get('trusted-devices')
  @ApiOperation({ summary: 'Browsers remembered after a second factor' })
  trustedDevices(@CurrentUser() user: AuthenticatedUser): Promise<TrustedDeviceItem[]> {
    return this.sessions.listTrustedDevices(user.id);
  }

  @Delete('trusted-devices/:id')
  @ApiOperation({ summary: 'Forget a remembered browser (it will ask for a code again)' })
  async forgetDevice(
    @CurrentUser() user: AuthenticatedUser,
    @ZodParam(sessionIdParamSchema) params: { id: string },
  ): Promise<{ revoked: true }> {
    await this.sessions.revokeTrustedDevice(user.id, params.id);
    return { revoked: true };
  }
}

/** Workspace-wide security settings and member actions for administrators. */
@ApiTags('security')
@Controller('security')
@AllowWhenReadOnly()
export class SecurityAdminController {
  constructor(
    private readonly policies: SecurityPolicyService,
    private readonly twoFactor: TwoFactorService,
    private readonly sessions: SessionsService,
  ) {}

  @Get('policy')
  @RequirePermissions('tenant:manage_settings')
  @ApiOperation({ summary: 'The workspace security policy (2FA, IP allowlist, passwords, sessions, SSO, retention)' })
  policy(@CurrentUser() user: AuthenticatedUser): Promise<SecurityPolicyView> {
    return this.policies.view(user.tenantId);
  }

  @Put('policy')
  @RequirePermissions('tenant:manage_settings')
  @ApiOperation({ summary: 'Update the workspace security policy' })
  update(
    @CurrentUser() user: AuthenticatedUser,
    @ZodBody(updateSecurityPolicySchema) body: UpdateSecurityPolicyRequest,
  ): Promise<SecurityPolicyView> {
    return this.policies.update(user.tenantId, body);
  }

  @Post('members/:id/reset-2fa')
  @HttpCode(200)
  @RequirePermissions('user:update')
  @ApiOperation({ summary: 'Remove a member’s 2FA (lost device); they enrol again at next sign-in' })
  async reset2fa(@ZodParam(memberParamSchema) params: { id: string }): Promise<{ reset: true }> {
    await this.twoFactor.resetForUser(params.id);
    await this.sessions.revokeAll(params.id);
    return { reset: true };
  }

  @Post('members/:id/sign-out')
  @HttpCode(200)
  @RequirePermissions('user:update')
  @ApiOperation({ summary: 'Sign a member out of every session' })
  async signOutMember(@ZodParam(memberParamSchema) params: { id: string }): Promise<{ revoked: number }> {
    return { revoked: await this.sessions.signOutMember(params.id) };
  }
}
