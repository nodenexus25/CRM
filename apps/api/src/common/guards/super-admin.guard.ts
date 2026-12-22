import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { AppConfig } from '@/config/configuration';
import { ipAllowed } from '@/modules/security/ip-allowlist';

import { isPlatformSession, type AuthenticatedUser } from '../auth/principal';
import { ForbiddenError, IpNotAllowedError, PlatformSessionRequiredError } from '../errors/domain-errors';
import { requestContext } from '../request-context';

/**
 * Platform-only routes. Runs after `JwtAuthGuard`, so the context is populated;
 * tenant roles and permissions never satisfy it, however broad.
 *
 * A super admin also needs a *platform session* — one from the console's own
 * sign-in, which always takes a second factor and lasts a few hours — and,
 * when `PLATFORM_ADMIN_IP_ALLOWLIST` is set, to be on one of its networks.
 */
@Injectable()
export class SuperAdminGuard implements CanActivate {
  constructor(private readonly config: ConfigService<AppConfig, true>) {}

  canActivate(context: ExecutionContext): boolean {
    const current = requestContext.get();
    if (!current?.isSuperAdmin) {
      throw new ForbiddenError('Only platform administrators can do this.');
    }
    const user = context.switchToHttp().getRequest<{ user?: AuthenticatedUser }>().user;
    if (!isPlatformSession(user)) {
      throw new PlatformSessionRequiredError();
    }
    if (!ipAllowed(this.config.get('platform', { infer: true }).adminIpAllowlist, current.ip)) {
      throw new IpNotAllowedError('The platform console only accepts connections from the platform allowlist.');
    }
    return true;
  }
}
