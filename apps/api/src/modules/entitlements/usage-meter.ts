import { Injectable } from '@nestjs/common';
import { LIMIT_KEYS, LIMITS, type LimitKey } from '@talentflow/types';

import { requestContext } from '@/common/request-context';
import { PrismaService } from '@/infra/prisma/prisma.service';

const GB = 1024 ** 3;

/** The counter period a metered key falls in: `2026-12` (month) or `2026-12-22` (day), UTC. */
export function periodFor(key: LimitKey, at: Date = new Date()): string {
  const iso = at.toISOString();
  return LIMITS[key].window === 'day' ? iso.slice(0, 10) : iso.slice(0, 7);
}

/**
 * Reads current usage for every limit.
 *
 * - `level` limits are counted live from the tables they describe (indexed
 *   `count`s, cheap at our scale), so they can never drift from reality.
 * - `day` / `month` limits read `usage_counters`, which `UsageService.record`
 *   maintains from idempotent `usage_events`.
 */
@Injectable()
export class UsageMeter {
  constructor(private readonly prisma: PrismaService) {}

  async usage(tenantId: string, key: LimitKey, at: Date = new Date()): Promise<number> {
    return requestContext.runInTenant(tenantId, () => this.read(key, at));
  }

  async usageAll(tenantId: string, at: Date = new Date()): Promise<Record<LimitKey, number>> {
    return requestContext.runInTenant(tenantId, async () => {
      const values = await Promise.all(LIMIT_KEYS.map((key) => this.read(key, at)));
      return Object.fromEntries(LIMIT_KEYS.map((key, index) => [key, values[index] ?? 0])) as Record<LimitKey, number>;
    });
  }

  private async read(key: LimitKey, at: Date): Promise<number> {
    const db = this.prisma.client;
    switch (key) {
      case 'seats':
        return db.user.count({ where: { deletedAt: null, status: { in: ['ACTIVE', 'INVITED'] } } });
      case 'activeJobs':
        return db.job.count({ where: { deletedAt: null, status: { in: ['OPEN', 'ON_HOLD'] } } });
      case 'candidates':
        return db.candidate.count({ where: { deletedAt: null } });
      case 'scheduledReports':
        return db.reportSchedule.count({ where: { deletedAt: null, status: 'active' } });
      case 'customDashboards':
        return db.dashboard.count({ where: { deletedAt: null } });
      case 'storageGb': {
        const [resumes, attachments, exports] = await Promise.all([
          db.candidateResume.aggregate({ where: { deletedAt: null }, _sum: { sizeBytes: true } }),
          db.attachment.aggregate({ where: { deletedAt: null }, _sum: { sizeBytes: true } }),
          db.exportJob.aggregate({ _sum: { fileSize: true } }),
        ]);
        const bytes = (resumes._sum.sizeBytes ?? 0) + (attachments._sum.sizeBytes ?? 0) + (exports._sum.fileSize ?? 0);
        return Math.round((bytes / GB) * 100) / 100;
      }
      default: {
        const row = await db.usageCounter.findFirst({ where: { key, period: periodFor(key, at) }, select: { quantity: true } });
        return row?.quantity ?? 0;
      }
    }
  }
}
