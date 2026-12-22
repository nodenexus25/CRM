import { ForbiddenError, TenantRequiredError } from '@/common/errors/domain-errors';
import { requestContext } from '@/common/request-context';

/**
 * Small request-context accessors shared by the Phase 4 modules. Earlier
 * modules keep private copies of the same three functions; these are the
 * canonical versions.
 */

export function requireTenantId(): string {
  const tenantId = requestContext.tenantId;
  if (!tenantId) throw new TenantRequiredError();
  return tenantId;
}

export function requireUserId(): string {
  const userId = requestContext.userId;
  if (!userId) throw new ForbiddenError('This action requires an authenticated user.');
  return userId;
}

/** Mirrors `PermissionsGuard`: holding `_all` satisfies an `_own` requirement. */
export function grants(granted: readonly string[], required: string): boolean {
  if (granted.includes(required)) return true;
  if (required.endsWith('_own')) {
    return granted.includes(`${required.replace(/_own$/, '')}_all`);
  }
  return false;
}

/** True when the current caller holds `permission` (super admins hold everything). */
export function callerHas(permission: string): boolean {
  const context = requestContext.getOrThrow();
  return context.isSuperAdmin || grants(context.permissions, permission);
}

export function composeName(firstName: string, lastName: string): string {
  return `${firstName} ${lastName}`.trim();
}
