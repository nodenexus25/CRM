import { type CanActivate, Injectable } from '@nestjs/common';

import { ForbiddenError } from '../errors/domain-errors';
import { requestContext } from '../request-context';

/**
 * Platform-only routes. Runs after `JwtAuthGuard`, so the context is populated;
 * tenant roles and permissions never satisfy it, however broad.
 */
@Injectable()
export class SuperAdminGuard implements CanActivate {
  canActivate(): boolean {
    if (!requestContext.get()?.isSuperAdmin) {
      throw new ForbiddenError('Only platform administrators can do this.');
    }
    return true;
  }
}
