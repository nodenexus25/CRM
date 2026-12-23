import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';

import {
  ForbiddenError,
  IpNotAllowedError,
  PasswordExpiredError,
  TwoFactorSetupRequiredError,
  UnauthorizedError,
} from '../errors/domain-errors';
import { ALLOW_DURING_SECURITY_SETUP_KEY } from '../decorators/security.decorator';
import { API_KEY_ROUTE_KEY } from '../decorators/api-key.decorator';
import type { AuthenticatedUser } from '../auth/principal';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { requestContext } from '../request-context';
import { readCookie } from '../http/cookies';
import type { AppConfig } from '@/config/configuration';
import { SessionService } from '@/modules/auth/session.service';
import { TokenService } from '@/modules/auth/token.service';
import { ApiKeysService } from '@/modules/open-api/api-keys.service';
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
    private readonly apiKeys: ApiKeysService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;

    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();

    // Phase 6 / Module 4: the public API takes API keys and nothing else, and
    // API keys work nowhere else.
    const apiRoute = this.reflector.getAllAndOverride<boolean>(API_KEY_ROUTE_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const apiKey = this.extractApiKey(request);
    if (apiRoute || apiKey) {
      if (!apiRoute) {
        throw new ForbiddenError('API keys only work on the public API (/api/v1/open).');
      }
      if (!apiKey) {
        throw new UnauthorizedError('Send an API key: "Authorization: Bearer tf_live_…" or "X-Api-Key".');
      }
      await this.authenticateApiKey(request, apiKey);
      return true;
    }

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

  private async authenticateApiKey(request: AuthenticatedRequest, apiKey: string): Promise<void> {
    const ip = requestContext.get()?.ip;
    const user = await this.apiKeys.authenticate(apiKey, ip);
    // The workspace IP allowlist binds integrations too; 2FA and password age do not (no person signs in).
    const policy = await this.policies.get(user.tenantId);
    if (!ipAllowed(policy.ipAllowlist, ip)) {
      throw new IpNotAllowedError();
    }
    request.user = user;
    requestContext.patch({
      tenantId: user.tenantId,
      userId: user.id,
      permissions: user.permissions,
      isSuperAdmin: false,
      isImpersonating: false,
      authMethod: 'apikey',
      apiKeyId: user.apiKey?.id,
    });
  }

  /** `X-Api-Key: tf_live_…`, or a bearer token that is an API key rather than a JWT. */
  private extractApiKey(request: AuthenticatedRequest): string | null {
    const header = request.headers['x-api-key'];
    const value = Array.isArray(header) ? header[0] : header;
    if (value?.trim()) return value.trim();
    const authorization = request.headers.authorization;
    if (authorization?.startsWith('Bearer tf_')) return authorization.slice('Bearer '.length).trim();
    return null;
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
