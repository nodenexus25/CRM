import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LIMITS, USAGE_WARNING_THRESHOLDS, type LimitKey, type UsageHistoryResponse } from '@talentflow/types';
import { Prisma } from '@prisma/client';

import { requestContext } from '@/common/request-context';
import type { AppConfig } from '@/config/configuration';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { EmailQueueService } from '@/infra/queue/email-queue.service';

import { EntitlementService } from './entitlement.service';
import { periodFor, UsageMeter } from './usage-meter';

export interface RecordUsageInput {
  tenantId: string;
  key: LimitKey;
  quantity?: number;
  /** Stable per unit of work (e.g. `parse:{resumeId}:{attempt}`) so retries never double-count. */
  idempotencyKey: string;
  occurredAt?: Date;
  metadata?: Prisma.InputJsonValue;
}

/**
 * Usage metering (Phase 5 / Module 1).
 *
 * `record` writes one `usage_events` row per unit of work. The row is unique on
 * `(tenantId, idempotencyKey)`, so a retried job is free. In the same
 * transaction it bumps the period counter that limits read. Warnings at 80 %
 * and 100 % are claimed once per key and period (`usage_alerts`) and go to
 * everyone who can manage billing, in-app and by email.
 */
@Injectable()
export class UsageService {
  private readonly logger = new Logger(UsageService.name);
  private readonly appUrl: string;
  private readonly appName: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly entitlements: EntitlementService,
    private readonly meter: UsageMeter,
    private readonly email: EmailQueueService,
    config: ConfigService<AppConfig, true>,
  ) {
    this.appUrl = config.get('appUrl', { infer: true });
    this.appName = 'TalentFlow';
  }

  /** Returns `true` when the event was new (not a retry). */
  async record(input: RecordUsageInput): Promise<boolean> {
    const quantity = input.quantity ?? 1;
    const occurredAt = input.occurredAt ?? new Date();
    const period = periodFor(input.key, occurredAt);

    const inserted = await requestContext.runInTenant(input.tenantId, () =>
      this.prisma.client.$transaction(async (tx) => {
        const created = await tx.usageEvent.createMany({
          data: [
            {
              tenantId: input.tenantId,
              key: input.key,
              quantity,
              idempotencyKey: input.idempotencyKey,
              occurredAt,
              metadata: input.metadata,
            },
          ],
          skipDuplicates: true,
        });
        if (created.count === 0) return false;
        await tx.$executeRaw`
          INSERT INTO usage_counters ("tenantId", key, period, quantity, "updatedAt")
          VALUES (${input.tenantId}, ${input.key}, ${period}, ${quantity}, now())
          ON CONFLICT ("tenantId", key, period)
          DO UPDATE SET quantity = usage_counters.quantity + EXCLUDED.quantity, "updatedAt" = now()`;
        return true;
      }),
    );

    if (inserted) await this.checkThresholds(input.tenantId, input.key, occurredAt);
    return inserted;
  }

  /** For level limits after a write (seat added, job opened): warn at 80 % / 100 %. */
  async checkThresholds(tenantId: string, key: LimitKey, at: Date = new Date()): Promise<void> {
    try {
      const entitlements = await this.entitlements.get(tenantId);
      const limit = entitlements.limits[key];
      if (!entitlements.managed || limit === null || limit === 0) return;
      const usage = await this.meter.usage(tenantId, key, at);
      const percent = (usage / limit) * 100;
      // Level limits have no period; they warn once per calendar month at most.
      const period = LIMITS[key].window === 'level' ? at.toISOString().slice(0, 7) : periodFor(key, at);

      for (const threshold of USAGE_WARNING_THRESHOLDS) {
        if (percent < threshold) continue;
        const claimed = await requestContext.runInTenant(tenantId, async () => {
          const result = await this.prisma.client.usageAlert.createMany({
            data: [{ tenantId, key, period, threshold }],
            skipDuplicates: true,
          });
          return result.count > 0;
        });
        if (claimed) await this.warn(tenantId, key, threshold, usage, limit, entitlements.planName);
      }
    } catch (error) {
      // A warning must never fail the write that triggered it.
      this.logger.warn(`Usage threshold check failed for ${tenantId}/${key}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async history(tenantId: string, key: LimitKey, months: number, now: Date = new Date()): Promise<UsageHistoryResponse> {
    const periods: string[] = [];
    for (let index = months - 1; index >= 0; index -= 1) {
      const at = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - index, 1));
      periods.push(at.toISOString().slice(0, 7));
    }
    const rows = await requestContext.runInTenant(tenantId, () =>
      LIMITS[key].window === 'day'
        ? this.prisma.client.$queryRaw<{ period: string; quantity: number }[]>`
            SELECT left(period, 7) AS period, sum(quantity)::int AS quantity
              FROM usage_counters WHERE key = ${key} AND left(period, 7) = ANY(${periods})
             GROUP BY 1`
        : this.prisma.client.usageCounter.findMany({ where: { key, period: { in: periods } }, select: { period: true, quantity: true } }),
    );
    const byPeriod = new Map(rows.map((row) => [row.period, row.quantity]));
    return { key, points: periods.map((period) => ({ period, quantity: byPeriod.get(period) ?? 0 })) };
  }

  private async warn(tenantId: string, key: LimitKey, threshold: number, usage: number, limit: number, planName: string): Promise<void> {
    const definition = LIMITS[key];
    const reached = threshold >= 100;
    const title = reached
      ? `${definition.label}: plan limit reached`
      : `${definition.label}: ${threshold}% of your plan used`;
    const body = reached
      ? `Your workspace has used ${usage.toLocaleString('en-US')} of ${limit.toLocaleString('en-US')} ${definition.unit} on the ${planName} plan. New ${definition.label.toLowerCase()} are blocked until you upgrade or buy an add-on. Everything you already have stays available.`
      : `Your workspace has used ${usage.toLocaleString('en-US')} of ${limit.toLocaleString('en-US')} ${definition.unit} on the ${planName} plan.`;
    const link = '/settings/billing';

    await requestContext.runInTenant(tenantId, async () => {
      const [tenant, admins] = await Promise.all([
        this.prisma.client.tenant.findUnique({ where: { id: tenantId }, select: { name: true } }),
        this.billingAdmins(),
      ]);
      if (admins.length === 0) return;
      await this.prisma.client.notification.createMany({
        data: admins.map((admin) => ({
          tenantId,
          userId: admin.id,
          type: reached ? 'usage.limit_reached' : 'usage.warning',
          channel: 'IN_APP' as const,
          title,
          body,
          link,
        })),
      });
      for (const admin of admins) {
        await this.email.enqueue({
          to: admin.email,
          subject: title,
          template: 'billing-notice',
          tenantId,
          context: {
            appName: this.appName,
            firstName: admin.firstName,
            heading: title,
            body,
            ctaLabel: 'Review usage',
            ctaUrl: `${this.appUrl}${link}`,
            workspaceName: tenant?.name ?? 'your workspace',
            year: new Date().getUTCFullYear(),
          },
        });
      }
    });
  }

  /** Active users whose roles grant `billing:manage`. Runs in the tenant's context. */
  async billingAdmins(): Promise<{ id: string; email: string; firstName: string }[]> {
    return this.prisma.client.user.findMany({
      where: {
        deletedAt: null,
        status: 'ACTIVE',
        userRoles: {
          some: { role: { rolePermissions: { some: { effect: 'ALLOW', permission: { key: 'billing:manage' } } } } },
        },
      },
      select: { id: true, email: true, firstName: true },
    });
  }
}
