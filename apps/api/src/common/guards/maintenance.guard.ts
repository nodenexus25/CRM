import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { isPlatformSession, type AuthenticatedUser } from '../auth/principal';
import { ALLOW_DURING_MAINTENANCE_KEY } from '../decorators/maintenance.decorator';
import { MaintenanceError } from '../errors/domain-errors';
import { MaintenanceService } from '@/modules/platform/maintenance.service';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Platform maintenance (Phase 5 / Module 5). Runs right after `JwtAuthGuard`
 * so it knows whether the caller is platform staff.
 *
 * - `read_only`: writes answer 503 `MAINTENANCE`; reads keep working.
 * - `full`: everything answers 503 `MAINTENANCE`.
 *
 * `@AllowDuringMaintenance()` routes and platform sessions are never blocked.
 */
@Injectable()
export class MaintenanceGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly maintenance: MaintenanceService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    if (this.reflector.getAllAndOverride<boolean>(ALLOW_DURING_MAINTENANCE_KEY, [context.getHandler(), context.getClass()])) return true;

    const state = await this.maintenance.state();
    if (state.mode === 'off') return true;

    const request = context.switchToHttp().getRequest<{ method: string; user?: AuthenticatedUser }>();
    if (request.user && isPlatformSession(request.user)) return true;
    if (state.mode === 'read_only' && SAFE_METHODS.has(request.method.toUpperCase())) return true;

    throw new MaintenanceError(
      state.message ||
        (state.mode === 'read_only'
          ? 'TalentFlow is in read-only maintenance. You can view everything, but changes are paused for a few minutes.'
          : 'TalentFlow is down for scheduled maintenance. Please try again shortly.'),
      { mode: state.mode, until: state.until },
    );
  }
}
