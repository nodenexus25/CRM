import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Queue } from 'bullmq';
import { formatZonedDateTime, resolveNotificationPreferences } from '@talentflow/types';

import { requestContext } from '@/common/request-context';
import { resolveUserCalendar } from '@/common/utils/user-calendar';
import type { AppConfig } from '@/config/configuration';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { EmailQueueService } from '@/infra/queue/email-queue.service';
import { QUEUE_NAMES, type TaskReminderJob } from '@/infra/queue/queue.constants';

/** Reminders older than this when the sweep finds them are dropped, not sent. */
const SWEEP_LOOKBACK_MS = 24 * 3_600_000;
const SWEEP_BATCH = 500;
const CLOSED_STATUSES = ['COMPLETED', 'CANCELLED'] as const;

/** The task fields scheduling decisions are made from. */
export interface ReminderState {
  id: string;
  reminderAt: Date | null;
  status: string;
  deletedAt: Date | null;
}

export type DeliveryOutcome = 'sent' | 'stale' | 'already_sent' | 'no_recipient';

/**
 * Task reminders (Phase 4, Module 0 #4).
 *
 * Each reminder is one delayed BullMQ job whose id encodes the reminder epoch.
 * Correctness does not depend on the queue, though:
 *
 *  - **claim-once** — delivery flips `reminderSentAt` with a conditional
 *    `updateMany … WHERE reminderSentAt IS NULL AND reminderAt = <job epoch>`,
 *    so a duplicate job, a retry or the sweep racing the job sends nothing twice,
 *    and a job for a reminder that has since moved sends nothing at all;
 *  - **reconciliation** — a 5-minute sweep delivers anything due in the last
 *    24 h that was never claimed (Redis was down when it was scheduled, a job
 *    was lost), so a missed enqueue costs at most five minutes of lateness.
 */
@Injectable()
export class TaskRemindersService {
  private readonly logger = new Logger(TaskRemindersService.name);
  private readonly appUrl: string;

  constructor(
    @InjectQueue(QUEUE_NAMES.taskReminder) private readonly queue: Queue<TaskReminderJob>,
    private readonly prisma: PrismaService,
    private readonly email: EmailQueueService,
    config: ConfigService<AppConfig, true>,
  ) {
    this.appUrl = config.get('appUrl', { infer: true });
  }

  static jobId(taskId: string, reminderAt: Date): string {
    return `reminder-${taskId}-${reminderAt.getTime()}`;
  }

  /**
   * Brings the queue in line with a task after a write. `previousReminderAt` is
   * the value before the write, so its job can be removed when it moved.
   * Never throws: a queue outage must not fail the user's edit, and the sweep
   * covers whatever could not be scheduled.
   */
  async sync(tenantId: string, task: ReminderState, previousReminderAt: Date | null = null): Promise<void> {
    try {
      if (previousReminderAt && previousReminderAt.getTime() !== task.reminderAt?.getTime()) {
        await this.removeJob(task.id, previousReminderAt);
      }

      const active = task.deletedAt === null && !isClosed(task.status);
      if (!task.reminderAt) return;
      if (!active) {
        await this.removeJob(task.id, task.reminderAt);
        return;
      }

      // `add` is a silent no-op while a job with the same id is retained, so a
      // reminder moved away and back again would otherwise never be queued.
      const jobId = TaskRemindersService.jobId(task.id, task.reminderAt);
      const retained = await this.queue.getJob(jobId);
      if (retained && ((await retained.isCompleted()) || (await retained.isFailed()))) {
        await retained.remove();
      }

      const delay = Math.max(0, task.reminderAt.getTime() - Date.now());
      await this.queue.add(
        'deliver',
        { kind: 'deliver', tenantId, taskId: task.id, reminderAt: task.reminderAt.toISOString() },
        {
          jobId,
          delay,
          attempts: 3,
          backoff: { type: 'exponential', delay: 10_000 },
          removeOnComplete: 500,
          removeOnFail: 1_000,
        },
      );
    } catch (error) {
      this.logger.warn(
        `Could not schedule the reminder for task ${task.id}; the sweep will deliver it: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  private async removeJob(taskId: string, reminderAt: Date): Promise<void> {
    const job = await this.queue.getJob(TaskRemindersService.jobId(taskId, reminderAt));
    // An active job cannot be removed; its claim will fail against the row.
    if (job && !(await job.isActive())) await job.remove();
  }

  /**
   * Delivers one reminder if — and only if — it is still the task's current,
   * unsent reminder. Safe to call any number of times.
   */
  async deliver(tenantId: string, taskId: string, reminderAt: Date): Promise<DeliveryOutcome> {
    return requestContext.runInTenant(tenantId, async () => {
      const task = await this.prisma.client.task.findFirst({
        where: { id: taskId },
        select: {
          id: true,
          title: true,
          dueAt: true,
          reminderAt: true,
          reminderSentAt: true,
          status: true,
          deletedAt: true,
          assigneeId: true,
          createdById: true,
        },
      });
      if (!task || task.deletedAt || isClosed(task.status)) return 'stale';
      if (task.reminderAt?.getTime() !== reminderAt.getTime()) return 'stale';
      if (task.reminderSentAt) return 'already_sent';

      const claimed = await this.prisma.client.task.updateMany({
        where: {
          id: taskId,
          reminderAt,
          reminderSentAt: null,
          deletedAt: null,
          status: { notIn: [...CLOSED_STATUSES] },
        },
        data: { reminderSentAt: new Date() },
      });
      if (claimed.count === 0) return 'already_sent';

      const recipientId = task.assigneeId ?? task.createdById;
      const recipient = recipientId
        ? await this.prisma.client.user.findFirst({
            where: { id: recipientId, deletedAt: null, status: 'ACTIVE' },
            select: { id: true, email: true, firstName: true, notificationPreferences: true },
          })
        : null;
      if (!recipient) return 'no_recipient';

      const preferences = resolveNotificationPreferences(recipient.notificationPreferences).task_reminder;
      const { timezone } = await resolveUserCalendar(this.prisma, tenantId, recipient.id);
      const due = task.dueAt ? `Due ${formatZonedDateTime(task.dueAt, timezone)}` : null;
      const link = `/tasks?taskId=${task.id}`;

      if (preferences.inApp) {
        await this.prisma.client.notification.create({
          data: {
            tenantId,
            userId: recipient.id,
            type: 'task.reminder',
            channel: 'IN_APP',
            title: `Reminder: ${task.title}`,
            body: due,
            link,
          },
        });
      }

      if (preferences.email) {
        await this.email.enqueue({
          to: recipient.email,
          subject: `Reminder: ${task.title}`,
          template: 'task-reminder',
          tenantId,
          context: {
            firstName: recipient.firstName,
            taskTitle: task.title,
            due,
            remindedAt: formatZonedDateTime(reminderAt, timezone),
            taskUrl: `${this.appUrl}${link}`,
          },
        });
      }

      return 'sent';
    });
  }

  /**
   * Delivers reminders that came due in the last 24 h but were never claimed.
   * Cross-tenant by design: it finds candidates with the system client, then
   * delivers each inside its own tenant context.
   */
  async sweep(now: Date = new Date()): Promise<number> {
    const due = await this.prisma.asSystem(() =>
      this.prisma.raw.task.findMany({
        where: {
          reminderSentAt: null,
          reminderAt: { lte: now, gte: new Date(now.getTime() - SWEEP_LOOKBACK_MS) },
          deletedAt: null,
          status: { notIn: [...CLOSED_STATUSES] },
        },
        select: { id: true, tenantId: true, reminderAt: true },
        orderBy: { reminderAt: 'asc' },
        take: SWEEP_BATCH,
      }),
    );

    let sent = 0;
    for (const row of due) {
      if (!row.reminderAt) continue;
      try {
        if ((await this.deliver(row.tenantId, row.id, row.reminderAt)) === 'sent') sent += 1;
      } catch (error) {
        this.logger.warn(
          `Sweep could not deliver the reminder for task ${row.id}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    if (sent > 0) this.logger.log(`Reminder sweep delivered ${sent} missed reminder(s)`);
    return sent;
  }
}

function isClosed(status: string): boolean {
  return (CLOSED_STATUSES as readonly string[]).includes(status);
}
