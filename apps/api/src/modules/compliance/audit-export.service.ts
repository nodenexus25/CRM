import { Injectable } from '@nestjs/common';

import { AuditService } from '@/common/audit/audit.service';
import { ForbiddenError } from '@/common/errors/domain-errors';
import { requestContext } from '@/common/request-context';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { StorageService } from '@/infra/storage/storage.service';

import { toCsv } from './data-export.service';

const PAGE = 5000;
/** One file at most this many entries; narrow the dates for more. */
export const AUDIT_EXPORT_MAX_ROWS = 200_000;

/** The workspace audit trail as CSV, for an auditor or a SIEM import. */
@Injectable()
export class AuditExportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
  ) {}

  async export(range: { from?: Date; to?: Date }): Promise<{ url: string; rows: number; truncated: boolean }> {
    const tenantId = requestContext.tenantId;
    if (!tenantId) throw new ForbiddenError('This action must run inside a workspace.');
    const where = {
      ...(range.from || range.to ? { createdAt: { ...(range.from ? { gte: range.from } : {}), ...(range.to ? { lte: range.to } : {}) } } : {}),
    };

    const rows: Record<string, unknown>[] = [];
    let cursor: string | undefined;
    for (;;) {
      const page = await this.prisma.client.auditLog.findMany({
        where,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: PAGE,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        select: {
          id: true,
          createdAt: true,
          action: true,
          entity: true,
          entityId: true,
          description: true,
          actorId: true,
          actorEmail: true,
          actorName: true,
          ipAddress: true,
          userAgent: true,
          requestId: true,
          isImpersonated: true,
          changes: true,
        },
      });
      rows.push(...page);
      if (page.length < PAGE || rows.length > AUDIT_EXPORT_MAX_ROWS) break;
      cursor = page[page.length - 1]!.id;
    }
    const truncated = rows.length > AUDIT_EXPORT_MAX_ROWS;
    const kept = rows.slice(0, AUDIT_EXPORT_MAX_ROWS);
    const body = kept.length ? toCsv(kept) : 'id,createdAt,action,entity,entityId,description\r\n';
    const stamp = new Date().toISOString().slice(0, 10);
    const key = this.storage.buildKey('exports', tenantId, `audit-log-${stamp}.csv`);
    await this.storage.upload({ key, body, contentType: 'text/csv; charset=utf-8' });
    await this.audit.record({ action: 'EXPORT', entity: 'AuditLog', description: `Exported ${kept.length} audit entries as CSV` });
    return { url: await this.storage.getSignedUrl(key, 15 * 60), rows: kept.length, truncated };
  }
}
