import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { buildPaginationMeta, type Paginated, type PlatformAuditItem, type PlatformAuditQuery } from '@talentflow/types';

import { PrismaService } from '@/infra/prisma/prisma.service';

import { toAuditItem } from './tenant-directory.service';

/**
 * The audit log across every workspace. `staff` (the default) is what
 * platform staff did: impersonated actions inside customer workspaces and
 * anything done by a super admin (console actions are filed in the target
 * workspace's log, or the platform workspace's). `all` is every entry.
 */
@Injectable()
export class PlatformAuditService {
  constructor(private readonly prisma: PrismaService) {}

  async list(query: PlatformAuditQuery): Promise<Paginated<PlatformAuditItem>> {
    const where: Prisma.AuditLogWhereInput = {
      ...(query.tenantId ? { tenantId: query.tenantId } : {}),
      ...(query.actorEmail ? { actorEmail: { contains: query.actorEmail.toLowerCase(), mode: 'insensitive' } } : {}),
      ...(query.from || query.to ? { createdAt: { ...(query.from ? { gte: query.from } : {}), ...(query.to ? { lte: query.to } : {}) } } : {}),
      ...(query.scope === 'staff' ? { OR: [{ isImpersonated: true }, { actor: { isSuperAdmin: true } }] } : {}),
    };
    const [total, rows] = await this.prisma.asSystem(() =>
      Promise.all([
        this.prisma.client.auditLog.count({ where }),
        this.prisma.client.auditLog.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip: (query.page - 1) * query.pageSize,
          take: query.pageSize,
          include: { tenant: { select: { id: true, name: true } } },
        }),
      ]),
    );
    return {
      items: rows.map((row) => toAuditItem(row, row.tenant)),
      meta: buildPaginationMeta(total, query.page, query.pageSize),
    };
  }
}
