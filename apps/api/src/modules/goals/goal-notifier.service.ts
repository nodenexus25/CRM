import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  GOAL_AT_RISK_NOTIFY_AFTER,
  GOAL_STATUS_LABELS,
  elapsedFraction,
  formatMetricValue,
  resolveNotificationPreferences,
  type GoalItem,
  type NotificationEvent,
} from '@talentflow/types';

import { requestContext } from '@/common/request-context';
import type { AppConfig } from '@/config/configuration';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { EmailQueueService } from '@/infra/queue/email-queue.service';

import { GoalsService, type GoalRow } from './goals.service';

/** Period-end summaries older than this are never sent (a worker that was down for a week). */
const SUMMARY_GRACE_MS = 7 * 24 * 3_600_000;

const INCLUDE = {
  user: { select: { id: true, firstName: true, lastName: true } },
  team: { select: { id: true, name: true, leaderId: true } },
} as const;

export interface GoalCheckResult {
  tenants: number;
  atRisk: number;
  summaries: number;
}

/**
 * Goal notifications, run hourly by the `goals` queue.
 *
 * - **At risk** — once per goal, after half the period has elapsed, when pace
 *   is below 100 % of expected-to-date (`at_risk` or `behind`). Re-armed when
 *   the target changes.
 * - **Summary** — once per goal, after the period ends: achieved or missed,
 *   with the final number.
 *
 * Both are claimed with a conditional update before anything is sent, so two
 * workers (or a retry) never deliver twice. User goals go to the user; team
 * goals go to the team leader. Delivery honours `goal_at_risk` /
 * `goal_summary` notification preferences.
 */
@Injectable()
export class GoalNotifierService {
  private readonly logger = new Logger(GoalNotifierService.name);
  private readonly appUrl: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly goals: GoalsService,
    private readonly email: EmailQueueService,
    config: ConfigService<AppConfig, true>,
  ) {
    this.appUrl = config.get('appUrl', { infer: true });
  }

  async run(now = new Date()): Promise<GoalCheckResult> {
    const tenants = await this.prisma.asSystem(() =>
      this.prisma.client.tenant.findMany({
        where: { deletedAt: null, status: { in: ['ACTIVE', 'TRIAL', 'PAST_DUE'] }, goals: { some: {} } },
        select: { id: true },
      }),
    );
    const result: GoalCheckResult = { tenants: tenants.length, atRisk: 0, summaries: 0 };
    for (const tenant of tenants) {
      try {
        const counts = await this.checkTenant(tenant.id, now);
        result.atRisk += counts.atRisk;
        result.summaries += counts.summaries;
      } catch (error) {
        this.logger.error(`Goal check failed for tenant ${tenant.id}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return result;
  }

  async checkTenant(tenantId: string, now = new Date()): Promise<{ atRisk: number; summaries: number }> {
    return requestContext.runInTenant(tenantId, async () => {
      const clock = await this.goals.clock(tenantId);

      // --- At risk ----------------------------------------------------------
      const running = await this.prisma.client.goal.findMany({
        where: { periodStart: { lte: now }, periodEnd: { gt: now }, atRiskNotifiedAt: null },
        include: INCLUDE,
      });
      const halfway = running.filter(
        (row) => elapsedFraction({ start: row.periodStart, end: row.periodEnd }, now) >= GOAL_AT_RISK_NOTIFY_AFTER,
      );
      let atRisk = 0;
      if (halfway.length) {
        const items = await this.goals.progress(tenantId, halfway as GoalRow[], clock, now);
        for (const item of items) {
          if (item.status !== 'at_risk' && item.status !== 'behind') continue;
          const claimed = await this.prisma.client.goal.updateMany({
            where: { id: item.id, atRiskNotifiedAt: null },
            data: { atRiskNotifiedAt: now },
          });
          if (claimed.count === 0) continue;
          const row = halfway.find((candidate) => candidate.id === item.id)!;
          await this.deliver(tenantId, row, 'goal_at_risk', item, clock.settings.currency);
          atRisk += 1;
        }
      }

      // --- Summaries --------------------------------------------------------
      const ended = await this.prisma.client.goal.findMany({
        where: { periodEnd: { lte: now, gt: new Date(now.getTime() - SUMMARY_GRACE_MS) }, summaryNotifiedAt: null },
        include: INCLUDE,
      });
      let summaries = 0;
      if (ended.length) {
        const items = await this.goals.progress(tenantId, ended as GoalRow[], clock, now);
        for (const item of items) {
          const claimed = await this.prisma.client.goal.updateMany({
            where: { id: item.id, summaryNotifiedAt: null },
            data: { summaryNotifiedAt: now },
          });
          if (claimed.count === 0) continue;
          const row = ended.find((candidate) => candidate.id === item.id)!;
          await this.deliver(tenantId, row, 'goal_summary', item, clock.settings.currency);
          summaries += 1;
        }
      }
      return { atRisk, summaries };
    });
  }

  private async deliver(
    tenantId: string,
    row: { userId: string | null; team: { leaderId: string | null } | null },
    event: Extract<NotificationEvent, 'goal_at_risk' | 'goal_summary'>,
    item: GoalItem,
    currency: string,
  ): Promise<void> {
    const recipientId = row.userId ?? row.team?.leaderId ?? null;
    if (!recipientId) return;
    const recipient = await this.prisma.client.user.findFirst({
      where: { id: recipientId, deletedAt: null, status: 'ACTIVE' },
      select: { id: true, email: true, firstName: true, notificationPreferences: true },
    });
    if (!recipient) return;

    const preferences = resolveNotificationPreferences(recipient.notificationPreferences)[event];
    const actual = formatMetricValue(item.actual, item.unit, currency);
    const target = formatMetricValue(item.target, item.unit, currency);
    const who = item.assignee.type === 'team' ? `${item.assignee.name}: ` : '';
    const title =
      event === 'goal_at_risk'
        ? `${who}${item.metricLabel} goal is ${GOAL_STATUS_LABELS[item.status].toLowerCase()}`
        : `${who}${item.metricLabel} goal ${item.status === 'achieved' ? 'achieved' : 'missed'}`;
    const body =
      event === 'goal_at_risk'
        ? `${actual} of ${target} with ${Math.round(item.elapsed * 100)}% of ${item.periodLabel} gone (expected about ${formatMetricValue(item.expected, item.unit, currency)}).`
        : `Finished ${item.periodLabel} at ${actual} of ${target} (${Math.round(item.attainment * 100)}%).`;
    const link = `/goals?date=${item.periodStart.slice(0, 10)}`;

    if (preferences.inApp) {
      await this.prisma.client.notification.create({
        data: { tenantId, userId: recipient.id, type: `goal.${event === 'goal_at_risk' ? 'at_risk' : 'summary'}`, channel: 'IN_APP', title, body, link },
      });
    }
    if (preferences.email) {
      await this.email.enqueue({
        to: recipient.email,
        subject: title,
        template: 'goal-update',
        tenantId,
        context: {
          firstName: recipient.firstName,
          heading: title,
          body,
          goalsUrl: `${this.appUrl}${link}`,
          preferenceLabel: event === 'goal_at_risk' ? 'goals at risk' : 'goal summaries',
        },
      });
    }
  }
}
