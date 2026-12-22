import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FeatureKey } from '@talentflow/types';

import { ALLOW_WHEN_READ_ONLY_KEY, ALLOW_WHEN_SUSPENDED_KEY, REQUIRES_FEATURE_KEY } from '../decorators/entitlements.decorator';
import { NO_TENANT_KEY } from '../decorators/allow-no-tenant.decorator';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { TenantSuspendedError, WorkspaceReadOnlyError } from '../errors/domain-errors';
import { requestContext } from '../request-context';
import { EntitlementService } from '@/modules/entitlements/entitlement.service';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Plan enforcement at the edge (Phase 5 / Module 1). Runs after
 * `PermissionsGuard`, so a 402 is only ever shown to someone allowed to act.
 *
 * 1. Read-only workspaces (trial ended, unpaid): every non-GET answers 402
 *    `WORKSPACE_READ_ONLY` unless the route is `@AllowWhenReadOnly()`.
 * 2. Workspaces suspended for non-payment: every route, reads included,
 *    answers 402 `TENANT_SUSPENDED` unless it is `@AllowWhenSuspended()`
 *    (auth, billing, entitlements, own profile), so admins can still pay.
 * 3. `@RequiresFeature(key)`: 402 `FEATURE_NOT_IN_PLAN` without the feature.
 *
 * Limits (seats, jobs, candidates…) are checked in services just before the
 * write, where the quantity being added is known.
 *
 * Platform super admins acting in a workspace are not blocked: their writes are
 * audited by `TenantGuard`, and support sometimes has to fix data in a lapsed
 * workspace.
 */
@Injectable()
export class EntitlementsGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly entitlements: EntitlementService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, targets)) return true;
    if (this.reflector.getAllAndOverride<boolean>(NO_TENANT_KEY, targets)) return true;

    const current = requestContext.get();
    const tenantId = current?.tenantId;
    if (!tenantId || current?.isSuperAdmin) return true;

    const request = context.switchToHttp().getRequest<{ method: string }>();
    const feature = this.reflector.getAllAndOverride<FeatureKey | undefined>(REQUIRES_FEATURE_KEY, targets);
    const mutating = !SAFE_METHODS.has(request.method.toUpperCase());
    const entitlements = await this.entitlements.get(tenantId);

    if (entitlements.access === 'suspended' && !this.reflector.getAllAndOverride<boolean>(ALLOW_WHEN_SUSPENDED_KEY, targets)) {
      throw new TenantSuspendedError(entitlements.accessReason ?? undefined);
    }
    if (!feature && !mutating) return true;

    if (mutating && !this.reflector.getAllAndOverride<boolean>(ALLOW_WHEN_READ_ONLY_KEY, targets)) {
      if (entitlements.access !== 'full') {
        throw new WorkspaceReadOnlyError(entitlements.accessReason ?? 'This workspace is read-only.', {
          reason: 'read_only',
          key: null,
        });
      }
    }
    if (feature) await this.entitlements.assertFeature(tenantId, feature);
    return true;
  }
}
