import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { DeliverabilityReport } from '@talentflow/types';
import type { Queue } from 'bullmq';

import { PrismaService } from '@/infra/prisma/prisma.service';
import { QUEUE_NAMES } from '@/infra/queue/queue.constants';

const DAY_MS = 86_400_000;

/**
 * Outbound email health across every workspace, for the last N days: what was
 * sent, what bounced or failed, opt-outs, and the backlog on the system email
 * queue. Aggregates only; no addresses or bodies leave the database.
 */
@Injectable()
export class DeliverabilityService {
  constructor(
    private readonly prisma: PrismaService,
    @InjectQueue(QUEUE_NAMES.email) private readonly emailQueue: Queue,
  ) {}

  async report(windowDays = 30, now = new Date()): Promise<DeliverabilityReport> {
    const since = new Date(now.getTime() - windowDays * DAY_MS);
    const outbound = Prisma.sql`direction = 'OUTBOUND' AND "createdAt" >= ${since} AND status IN ('SENT', 'DELIVERED', 'FAILED', 'BOUNCED')`;

    const { daily, byTenant, optOuts } = await this.prisma.asSystem(async () => {
      const db = this.prisma.client;
      const [daily, byTenant, optOuts] = await Promise.all([
        db.$queryRaw<Array<{ day: Date; sent: bigint; bounced: bigint; failed: bigint }>>`
          SELECT date_trunc('day', "createdAt") AS day,
                 COUNT(*) FILTER (WHERE status IN ('SENT', 'DELIVERED', 'BOUNCED')) AS sent,
                 COUNT(*) FILTER (WHERE status = 'BOUNCED') AS bounced,
                 COUNT(*) FILTER (WHERE status = 'FAILED') AS failed
          FROM email_messages WHERE ${outbound}
          GROUP BY 1 ORDER BY 1`,
        db.$queryRaw<Array<{ tenant_id: string; tenant_name: string; sent: bigint; bounced: bigint }>>`
          SELECT m."tenantId" AS tenant_id, t.name AS tenant_name,
                 COUNT(*) FILTER (WHERE m.status IN ('SENT', 'DELIVERED', 'BOUNCED')) AS sent,
                 COUNT(*) FILTER (WHERE m.status = 'BOUNCED') AS bounced
          FROM email_messages m JOIN tenants t ON t.id = m."tenantId"
          WHERE m.direction = 'OUTBOUND' AND m."createdAt" >= ${since} AND m.status IN ('SENT', 'DELIVERED', 'BOUNCED')
          GROUP BY m."tenantId", t.name
          ORDER BY COUNT(*) FILTER (WHERE m.status = 'BOUNCED') DESC, COUNT(*) DESC
          LIMIT 20`,
        db.emailOptOut.count({ where: { createdAt: { gte: since } } }),
      ]);
      return { daily, byTenant, optOuts };
    });

    const totals = daily.reduce(
      (sum, row) => ({ sent: sum.sent + Number(row.sent), bounced: sum.bounced + Number(row.bounced), failed: sum.failed + Number(row.failed) }),
      { sent: 0, bounced: 0, failed: 0 },
    );
    const counts = await this.emailQueue.getJobCounts('waiting', 'failed').catch(() => ({ waiting: 0, failed: 0 }));

    return {
      windowDays,
      totals: { ...totals, optOuts },
      bounceRate: totals.sent ? Math.round((totals.bounced / totals.sent) * 10_000) / 10_000 : null,
      daily: daily.map((row) => ({
        day: row.day.toISOString().slice(0, 10),
        sent: Number(row.sent),
        bounced: Number(row.bounced),
        failed: Number(row.failed),
      })),
      topTenants: byTenant.map((row) => {
        const sent = Number(row.sent);
        const bounced = Number(row.bounced);
        return { tenantId: row.tenant_id, tenantName: row.tenant_name, sent, bounced, bounceRate: sent ? Math.round((bounced / sent) * 10_000) / 10_000 : 0 };
      }),
      emailQueue: { waiting: counts.waiting ?? 0, failed: counts.failed ?? 0 },
    };
  }
}
