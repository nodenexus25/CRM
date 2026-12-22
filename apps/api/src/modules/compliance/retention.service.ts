import { Injectable, Logger } from '@nestjs/common';

import { requestContext } from '@/common/request-context';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { EntitlementService } from '@/modules/entitlements/entitlement.service';

import { DataExportService } from './data-export.service';
import { ErasureService } from './erasure.service';

/** Candidates erased per workspace per run, so one sweep cannot run for hours. */
const ERASE_BATCH = 200;
/** A workspace cannot shorten its audit trail below this (a plan with less keeps its own period). */
export const MIN_AUDIT_RETENTION_DAYS = 90;
const DAY_MS = 86_400_000;

export interface RetentionResult {
  tenants: number;
  candidatesErased: number;
  auditEntriesPurged: number;
  exportsExpired: number;
}

/**
 * The daily retention sweep, per workspace and inside its tenant scope:
 *  - candidates with no activity for `candidateRetentionMonths` are erased
 *    (anonymised, source `retention`) — off unless the workspace sets it;
 *  - audit entries older than the plan's retention (or the workspace's
 *    shorter choice, never under 90 days) are deleted;
 *  - workspace and candidate export files past their 7 days are deleted.
 */
@Injectable()
export class RetentionService {
  private readonly logger = new Logger(RetentionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly erasure: ErasureService,
    private readonly exports: DataExportService,
    private readonly entitlements: EntitlementService,
  ) {}

  /**
   * The plan sets how long the audit log is kept; a workspace may shorten it,
   * but never below 90 days (or the plan's period, if that is shorter).
   */
  async auditRetentionDays(tenantId: string, chosen: number | null): Promise<number> {
    const plan = (await this.entitlements.get(tenantId)).auditRetentionDays;
    if (!chosen) return plan;
    return Math.min(plan, Math.max(MIN_AUDIT_RETENTION_DAYS, chosen));
  }

  async sweep(now = new Date()): Promise<RetentionResult> {
    // Listing the workspaces is the only cross-tenant read; each one's work runs in its own scope.
    const tenants = await this.prisma.asSystem(() =>
      this.prisma.client.tenant.findMany({
        where: { deletedAt: null },
        select: { id: true, securityPolicy: { select: { candidateRetentionMonths: true, auditRetentionDays: true } } },
      }),
    );
    const result: RetentionResult = { tenants: tenants.length, candidatesErased: 0, auditEntriesPurged: 0, exportsExpired: 0 };
    for (const tenant of tenants) {
      try {
        await requestContext.runInTenant(tenant.id, async () => {
          const months = tenant.securityPolicy?.candidateRetentionMonths ?? null;
          if (months && months > 0) result.candidatesErased += await this.eraseInactive(months, now);
          const days = await this.auditRetentionDays(tenant.id, tenant.securityPolicy?.auditRetentionDays ?? null);
          result.auditEntriesPurged += await this.purgeAudit(days, now);
          result.exportsExpired += await this.exports.expireOld(now);
        });
      } catch (error) {
        this.logger.error(`Retention sweep failed for tenant ${tenant.id}: ${(error as Error).message}`);
      }
    }
    return result;
  }

  /** Inactive = no edit, contact, application change or timeline activity since the cutoff. */
  async eraseInactive(months: number, now = new Date()): Promise<number> {
    const cutoff = new Date(now);
    cutoff.setUTCMonth(cutoff.getUTCMonth() - months);
    const stale = await this.prisma.client.candidate.findMany({
      where: {
        status: { not: 'ERASED' },
        updatedAt: { lt: cutoff },
        OR: [{ lastContactedAt: null }, { lastContactedAt: { lt: cutoff } }],
        applications: { none: { updatedAt: { gte: cutoff } } },
        activities: { none: { occurredAt: { gte: cutoff } } },
      },
      select: { id: true },
      take: ERASE_BATCH,
      orderBy: { updatedAt: 'asc' },
    });
    let erased = 0;
    for (const { id } of stale) {
      try {
        await this.erasure.eraseCandidate(id, { reason: `No activity for ${months} months (workspace retention policy)` }, 'retention');
        erased += 1;
      } catch (error) {
        this.logger.warn(`Retention erase of candidate ${id} failed: ${(error as Error).message}`);
      }
    }
    return erased;
  }

  async purgeAudit(days: number, now = new Date()): Promise<number> {
    const cutoff = new Date(now.getTime() - days * DAY_MS);
    const { count } = await this.prisma.client.auditLog.deleteMany({ where: { createdAt: { lt: cutoff } } });
    return count;
  }
}
