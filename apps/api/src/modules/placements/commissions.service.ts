import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type {
  CommissionSplitItem,
  CommissionSplitSet,
  ReplaceCommissionSplitsRequest,
} from '@talentflow/types';

import { composeName, requireTenantId, requireUserId } from '@/common/auth/context-helpers';
import { AuditService } from '@/common/audit/audit.service';
import { NotFoundError, ValidationError } from '@/common/errors/domain-errors';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { MetricsInvalidationService } from '@/modules/metrics/metrics-invalidation.service';

const SPLIT_INCLUDE = {
  user: { select: { id: true, firstName: true, lastName: true } },
} satisfies Prisma.CommissionSplitInclude;

type SplitRow = Prisma.CommissionSplitGetPayload<{ include: typeof SPLIT_INCLUDE }>;

/**
 * Commission splits on a placement. The set is replaced atomically, so a
 * reader never sees a half-written split that sums to the wrong total.
 */
@Injectable()
export class CommissionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly invalidation: MetricsInvalidationService,
  ) {}

  async get(placementId: string): Promise<CommissionSplitSet> {
    await this.loadPlacement(placementId);
    const rows = await this.prisma.client.commissionSplit.findMany({
      where: { placementId },
      include: SPLIT_INCLUDE,
      orderBy: [{ percentage: 'desc' }, { createdAt: 'asc' }],
    });
    return toSet(placementId, rows);
  }

  async replace(placementId: string, input: ReplaceCommissionSplitsRequest): Promise<CommissionSplitSet> {
    const tenantId = requireTenantId();
    const userId = requireUserId();
    const placement = await this.loadPlacement(placementId);

    const fieldErrors: Record<string, string[]> = {};
    const seen = new Set<string>();
    input.splits.forEach((split, index) => {
      const key = `${split.userId}:${split.role}`;
      if (seen.has(key)) {
        fieldErrors[`splits.${index}.userId`] = ['This user already holds that role on the placement'];
      }
      seen.add(key);
    });
    const total = input.splits.reduce((sum, split) => sum + split.percentage, 0);
    if (Math.round(total * 100) > 100 * 100) {
      fieldErrors.splits = [`Splits add up to ${round2(total)}% — they may not exceed 100%`];
    }
    if (Object.keys(fieldErrors).length > 0) {
      throw new ValidationError('The commission splits are invalid.', { fieldErrors });
    }

    const userIds = [...new Set(input.splits.map((split) => split.userId))];
    if (userIds.length > 0) {
      const users = await this.prisma.client.user.findMany({
        where: { id: { in: userIds }, deletedAt: null },
        select: { id: true },
      });
      const found = new Set(users.map((user) => user.id));
      const missing = userIds.find((id) => !found.has(id));
      if (missing) throw new NotFoundError('User', missing);
    }

    await this.prisma.client.$transaction(async (tx) => {
      await tx.commissionSplit.deleteMany({ where: { placementId, tenantId } });
      if (input.splits.length > 0) {
        await tx.commissionSplit.createMany({
          data: input.splits.map((split) => ({
            tenantId,
            placementId,
            userId: split.userId,
            role: split.role,
            percentage: split.percentage,
            createdById: userId,
            updatedById: userId,
          })),
        });
      }
    });

    await this.audit.record({
      action: 'UPDATE',
      entity: 'Placement',
      entityId: placementId,
      description: `Set ${input.splits.length} commission split(s) totalling ${round2(total)}%`,
      changes: { commissionSplits: input.splits },
    });
    await this.invalidation.touchRange(tenantId, placement.startDate ?? placement.createdAt, placement.endDate);

    return this.get(placementId);
  }

  private async loadPlacement(id: string) {
    const placement = await this.prisma.client.placement.findFirst({
      where: { id, deletedAt: null },
      select: { id: true, startDate: true, endDate: true, createdAt: true },
    });
    if (!placement) throw new NotFoundError('Placement', id);
    return placement;
  }
}

function toSet(placementId: string, rows: SplitRow[]): CommissionSplitSet {
  const splits: CommissionSplitItem[] = rows.map((row) => ({
    id: row.id,
    placementId: row.placementId,
    user: { id: row.user.id, fullName: composeName(row.user.firstName, row.user.lastName) },
    role: row.role,
    percentage: row.percentage.toNumber(),
  }));
  return {
    placementId,
    splits,
    totalPercentage: round2(splits.reduce((sum, split) => sum + split.percentage, 0)),
  };
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}
