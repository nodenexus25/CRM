import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { MetricScope } from '@talentflow/types';

import { callerHas, requireTenantId, requireUserId } from '@/common/auth/context-helpers';
import { ForbiddenError } from '@/common/errors/domain-errors';
import { PrismaService } from '@/infra/prisma/prisma.service';

export interface ResolvedScope {
  level: MetricScope;
  /** `null` = the whole tenant. */
  userIds: string[] | null;
}

const RANK: Record<MetricScope, number> = { own: 0, team: 1, tenant: 2 };

/**
 * Turns the caller's report permissions into the set of attribution users a
 * metric may aggregate over:
 *
 *  - `report:view_all`  → tenant (every row)
 *  - `report:view_team` → members of every team the caller leads (and their
 *                          descendant teams), plus the caller
 *  - `report:view_own`  → the caller
 *
 * A caller may ask for a narrower scope than they hold, never a wider one.
 */
@Injectable()
export class MetricsScopeService {
  constructor(private readonly prisma: PrismaService) {}

  /** The widest scope the caller holds, or null when they hold none. */
  widestAllowed(): MetricScope | null {
    if (callerHas('report:view_all')) return 'tenant';
    if (callerHas('report:view_team')) return 'team';
    if (callerHas('report:view_own')) return 'own';
    return null;
  }

  async resolve(requested?: MetricScope): Promise<ResolvedScope> {
    const allowed = this.widestAllowed();
    if (!allowed) throw new ForbiddenError('You do not have access to reports.');
    const level = requested ?? allowed;
    if (RANK[level] > RANK[allowed]) {
      throw new ForbiddenError(`Your role can see ${allowed === 'own' ? 'your own' : allowed} metrics, not ${level}.`);
    }

    const userId = requireUserId();
    if (level === 'tenant') return { level, userIds: null };
    if (level === 'own') return { level, userIds: [userId] };
    return { level, userIds: await this.teamUserIds(requireTenantId(), userId) };
  }

  /** Members of the teams `userId` leads, including descendant teams, plus `userId`. */
  async teamUserIds(tenantId: string, userId: string): Promise<string[]> {
    const rows = await this.prisma.client.$queryRaw<{ userId: string }[]>(Prisma.sql`
      WITH RECURSIVE led AS (
        SELECT t."id" FROM "teams" t
        WHERE t."tenantId" = ${tenantId} AND t."deletedAt" IS NULL
          AND (t."leaderId" = ${userId} OR EXISTS (
            SELECT 1 FROM "team_members" m
            WHERE m."teamId" = t."id" AND m."userId" = ${userId} AND m."isLead" = true))
        UNION
        SELECT child."id" FROM "teams" child
        JOIN led ON child."parentId" = led."id"
        WHERE child."tenantId" = ${tenantId} AND child."deletedAt" IS NULL
      )
      SELECT DISTINCT m."userId" FROM "team_members" m
      JOIN led ON led."id" = m."teamId"
      WHERE m."tenantId" = ${tenantId}`);
    return [...new Set([userId, ...rows.map((row) => row.userId)])];
  }

  /** Requested user filters must lie inside the scope. */
  assertUsersInScope(scope: ResolvedScope, userIds: readonly string[] | undefined): void {
    if (!userIds?.length || scope.userIds === null) return;
    const allowed = new Set(scope.userIds);
    if (userIds.some((id) => !allowed.has(id))) {
      throw new ForbiddenError('You can only report on users inside your reporting scope.');
    }
  }
}
