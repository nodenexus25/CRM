import { Injectable } from '@nestjs/common';

import { ForbiddenError } from '@/common/errors/domain-errors';
import { createRequestContext, requestContext } from '@/common/request-context';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { RbacService } from '@/modules/rbac/rbac.service';

/** The user a background job acts for is gone or deactivated. */
export class ActorUnavailableError extends ForbiddenError {
  constructor() {
    super('The person this runs as is no longer an active user of the workspace.');
  }
}

/**
 * Runs background work **as a user**: same tenant, same permissions (resolved
 * now, not when the job was queued), same request-context shape the HTTP
 * pipeline builds. Exports and scheduled reports use it so a worker can never
 * see more than the person it acts for could see at that moment.
 */
@Injectable()
export class ActAsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rbac: RbacService,
  ) {}

  async run<T>(tenantId: string, userId: string, label: string, work: () => Promise<T>): Promise<T> {
    const user = await this.prisma.asSystem(() =>
      this.prisma.client.user.findFirst({
        where: { id: userId, tenantId, deletedAt: null, status: 'ACTIVE' },
        select: { id: true, isSuperAdmin: true },
      }),
    );
    if (!user) throw new ActorUnavailableError();
    const permissions = await requestContext.runInTenant(tenantId, () =>
      this.rbac.resolvePermissionKeys(user.id, tenantId, user.isSuperAdmin),
    );
    return requestContext.run(
      createRequestContext({ requestId: label, tenantId, userId: user.id, permissions, isSuperAdmin: user.isSuperAdmin }),
      work,
    );
  }
}
