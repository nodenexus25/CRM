import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { formatZonedDateTime, resolveNotificationPreferences } from '@talentflow/types';

import { resolveUserCalendar } from '@/common/utils/user-calendar';
import type { AppConfig } from '@/config/configuration';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { EmailQueueService } from '@/infra/queue/email-queue.service';

export interface AssignedTask {
  id: string;
  title: string;
  dueAt: Date | null;
  assigneeId: string | null;
}

export type AssignmentOutcome = 'sent' | 'self' | 'unassigned' | 'no_recipient' | 'muted';

/**
 * "A task was assigned to you" — sent when a task is created for, or
 * reassigned to, someone other than the person doing it. Honours the
 * recipient's `task_assigned` preference (in-app on, email off by default).
 *
 * Runs inside the caller's request (tenant context already set) and never
 * throws: a notification problem must not undo the task write.
 */
@Injectable()
export class TaskNotificationsService {
  private readonly logger = new Logger(TaskNotificationsService.name);
  private readonly appUrl: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly email: EmailQueueService,
    config: ConfigService<AppConfig, true>,
  ) {
    this.appUrl = config.get('appUrl', { infer: true });
  }

  async notifyAssigned(tenantId: string, task: AssignedTask, actorId: string | null): Promise<AssignmentOutcome> {
    if (!task.assigneeId) return 'unassigned';
    if (actorId && task.assigneeId === actorId) return 'self';

    try {
      const [recipient, actor] = await Promise.all([
        this.prisma.client.user.findFirst({
          where: { id: task.assigneeId, deletedAt: null, status: 'ACTIVE' },
          select: { id: true, email: true, firstName: true, notificationPreferences: true },
        }),
        actorId
          ? this.prisma.client.user.findFirst({
              where: { id: actorId },
              select: { firstName: true, lastName: true },
            })
          : null,
      ]);
      if (!recipient) return 'no_recipient';

      const preferences = resolveNotificationPreferences(recipient.notificationPreferences).task_assigned;
      if (!preferences.inApp && !preferences.email) return 'muted';

      const { timezone } = await resolveUserCalendar(this.prisma, tenantId, recipient.id);
      const due = task.dueAt ? `Due ${formatZonedDateTime(task.dueAt, timezone)}` : null;
      const actorName = actor ? `${actor.firstName} ${actor.lastName}`.trim() : 'Someone';
      const link = `/tasks?taskId=${task.id}`;

      if (preferences.inApp) {
        await this.prisma.client.notification.create({
          data: {
            tenantId,
            userId: recipient.id,
            type: 'task.assigned',
            channel: 'IN_APP',
            title: `${actorName} assigned you: ${task.title}`,
            body: due,
            link,
          },
        });
      }

      if (preferences.email) {
        await this.email.enqueue({
          to: recipient.email,
          subject: `New task: ${task.title}`,
          template: 'task-assigned',
          tenantId,
          context: {
            firstName: recipient.firstName,
            actorName,
            taskTitle: task.title,
            due,
            taskUrl: `${this.appUrl}${link}`,
          },
        });
      }

      return 'sent';
    } catch (error) {
      this.logger.warn(
        `Could not notify the assignee of task ${task.id}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return 'no_recipient';
    }
  }
}
