import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';

import {
  IpNotAllowedError,
  PasswordExpiredError,
  TwoFactorSetupRequiredError,
  UnauthorizedError,
} from '../errors/domain-errors';
import { ALLOW_DURING_SECURITY_SETUP_KEY } from '../decorators/security.decorator';
import type { AuthenticatedUser } from '../auth/principal';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { requestContext } from '../request-context';
import { readCookie } from '../http/cookies';
import type { AppConfig } from '@/config/configuration';
import { SessionService } from '@/modules/auth/session.service';
import { TokenService } from '@/modules/auth/token.service';
import { ipAllowed } from '@/modules/security/ip-allowlist';
import { SecurityPolicyService } from '@/modules/security/security-policy.service';
import { SessionsService } from '@/modules/security/sessions.service';

export type AuthenticatedRequest = Request & { user?: AuthenticatedUser };

interface ExtractedToken {
  token: string;
  method: 'cookie' | 'bearer';
}

/**
 * Layer 1 of authentication: turns a credential into a principal.
 *
 * The access token is read from the `tf_at` httpOnly cookie (browsers) or an
 * `Authorization: Bearer` header (server-to-server and tests). It is verified
 * against the access secret, then the database is consulted so a token issued
 * before a role change or a suspension cannot keep working.
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly config: ConfigService<AppConfig, true>,
    private readonly tokens: TokenService,
    private readonly session: SessionService,
    private readonly sessions: SessionsService,
    private readonly policies: SecurityPolicyService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;

    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const extracted = this.extractToken(request);
    if (!extracted) {
      throw new UnauthorizedError();
    }

    const payload = await this.tokens.verifyAccessToken(extracted.token);

    // Pin the tenant *before* any scoped read, so the tenancy extension can
    // scope the principal lookup itself.
    requestContext.patch({
      tenantId: payload.tid,
      userId: payload.sub,
      isSuperAdmin: Boolean(payload.sad),
      authMethod: extracted.method,
    });

    const user = await this.session.resolveAuthenticatedUser(payload);

    // A session signed out from another device stops at once, not when its
    // 15-minute access token runs out.
    if (await this.sessions.isRevoked(payload.sid)) {
      throw new UnauthorizedError('This session was signed out. Sign in again.');
    }
    await this.enforcePolicy(context, user);

    request.user = user;
    requestContext.patch({
      tenantId: user.tenantId,
      userId: user.id,
      permissions: user.permissions,
      isSuperAdmin: user.isSuperAdmin,
      isImpersonating: user.isImpersonating,
    });

    return true;
  }

  /**
   * The workspace security policy, on every request. Platform staff acting
   * inside a workspace (impersonation) are governed by the platform's own
   * rules instead, so a customer's allowlist cannot lock out support.
   */
  private async enforcePolicy(context: ExecutionContext, user: AuthenticatedUser): Promise<void> {
    if (user.isImpersonating) return;
    const policy = await this.policies.get(user.tenantId);

    if (!ipAllowed(policy.ipAllowlist, requestContext.get()?.ip)) {
      throw new IpNotAllowedError();
    }

    const allowSetup = this.reflector.getAllAndOverride<boolean>(ALLOW_DURING_SECURITY_SETUP_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (allowSetup) return;

    if (policy.require2fa && !user.twoFactorEnabled) {
      throw new TwoFactorSetupRequiredError();
    }
    if (
      policy.passwordMaxAgeDays &&
      user.passwordSetAt &&
      user.passwordSetAt.getTime() + policy.passwordMaxAgeDays * 86_400_000 <= Date.now()
    ) {
      throw new PasswordExpiredError();
    }
  }

  private extractToken(request: AuthenticatedRequest): ExtractedToken | null {
    const authorization = request.headers.authorization;
    if (authorization?.startsWith('Bearer ')) {
      const token = authorization.slice('Bearer '.length).trim();
      if (token) return { token, method: 'bearer' };
    }

    const cookie = readCookie(request, this.config.get('cookie', { infer: true }).accessName);
    return cookie ? { token: cookie, method: 'cookie' } : null;
  }
}
