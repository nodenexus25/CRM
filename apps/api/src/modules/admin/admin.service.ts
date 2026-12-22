import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  buildPaginationMeta,
  toSkipTake,
  type DeadLetterItem,
  type DeadLetterQuery,
  type Paginated,
} from '@talentflow/types';

import { requireUserId } from '@/common/auth/context-helpers';
import { NotFoundError } from '@/common/errors/domain-errors';
import { PrismaService } from '@/infra/prisma/prisma.service';

/** Super-admin reads over platform tables (cross-workspace by design). */
@Injectable()
export class AdminService {
  constructor(private readonly prisma: PrismaService) {}

  async listDeadLetters(query: DeadLetterQuery): Promise<Paginated<DeadLetterItem>> {
    const where: Prisma.DeadLetterJobWhereInput = {};
    if (query.status === 'open') where.resolvedAt = null;
    if (query.status === 'resolved') where.resolvedAt = { not: null };
    if (query.queue) where.queue = query.queue;

    return this.prisma.asSystem(async () => {
      const [rows, total] = await Promise.all([
        this.prisma.client.deadLetterJob.findMany({
          where,
          orderBy: { failedAt: 'desc' },
          ...toSkipTake(query),
        }),
        this.prisma.client.deadLetterJob.count({ where }),
      ]);

      const tenantIds = [...new Set(rows.map((row) => row.tenantId).filter((id): id is string => !!id))];
      const tenants = tenantIds.length
        ? await this.prisma.client.tenant.findMany({
            where: { id: { in: tenantIds } },
            select: { id: true, name: true },
          })
        : [];
      const names = new Map(tenants.map((tenant) => [tenant.id, tenant.name]));

      return {
        items: rows.map((row) => ({
          id: row.id,
          queue: row.queue,
          jobId: row.jobId,
          jobName: row.jobName,
          tenant: row.tenantId ? { id: row.tenantId, name: names.get(row.tenantId) ?? 'Deleted workspace' } : null,
          attemptsMade: row.attemptsMade,
          maxAttempts: row.maxAttempts,
          errorName: row.errorName,
          errorMessage: row.errorMessage,
          failedAt: row.failedAt.toISOString(),
          resolvedAt: row.resolvedAt?.toISOString() ?? null,
        })),
        meta: buildPaginationMeta(total, query.page, query.pageSize),
      };
    });
  }

  /** Marks a dead letter handled. Idempotent: resolving twice keeps the first stamp. */
  async resolveDeadLetter(id: string): Promise<{ resolved: true }> {
    const userId = requireUserId();
    await this.prisma.asSystem(async () => {
      const row = await this.prisma.client.deadLetterJob.findUnique({ where: { id } });
      if (!row) throw new NotFoundError('Failed job', id);
      if (!row.resolvedAt) {
        await this.prisma.client.deadLetterJob.update({
          where: { id },
          data: { resolvedAt: new Date(), resolvedById: userId },
        });
      }
    });
    return { resolved: true };
  }
}
