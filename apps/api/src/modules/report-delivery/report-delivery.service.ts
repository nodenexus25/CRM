import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { ReportDelivery } from '@prisma/client';
import {
  EXPORT_FORMAT_LABELS,
  nextScheduleRun,
  formatMetricValue,
  resolveNotificationPreferences,
  type ExportFormat,
  type ReportDeliveryItem,
} from '@talentflow/types';

import { composeName } from '@/common/auth/context-helpers';
import { AppError } from '@/common/errors/domain-errors';
import type { AppConfig } from '@/config/configuration';
import { MailerService } from '@/infra/mail/mailer.service';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { StorageService } from '@/infra/storage/storage.service';
import { ReportExportService, exportFilename, type ExportTable } from '@/modules/reports/report-export.service';

import { ActAsService, ActorUnavailableError } from './act-as.service';
import { ReportTableService, type ReportSource } from './report-table.service';
import { storedParams, timingOf } from './schedule-utils';

/** Files above this are linked, not attached (most mail servers cap at 10–25 MB). */
export const ATTACHMENT_LIMIT_BYTES = 8 * 1024 * 1024;
/** S3 presigned links top out at seven days. */
const LINK_TTL_SECONDS = 7 * 24 * 3_600;
const SWEEP_BATCH = 100;
const HISTORY_LIMIT = 50;

export interface SweepResult {
  due: number;
  sent: number;
  skipped: number;
  failed: number;
}

/**
 * Runs one delivery of a schedule, **as its owner**:
 *
 * 1. An owner who is gone or deactivated pauses the schedule (nothing is sent).
 * 2. The table is built in the owner's current scope; "skip if empty" skips.
 * 3. The file is attached, or linked when over 8 MB.
 * 4. One email per recipient (no shared To: line). Workspace users who turned
 *    `report_delivery` email off are skipped; external recipients always get it.
 * 5. Failures are recorded and the owner gets an in-app notification.
 */
@Injectable()
export class ReportDeliveryService {
  private readonly logger = new Logger(ReportDeliveryService.name);
  private readonly appUrl: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly tables: ReportTableService,
    private readonly exporter: ReportExportService,
    private readonly storage: StorageService,
    private readonly mailer: MailerService,
    private readonly actAs: ActAsService,
    config: ConfigService<AppConfig, true>,
  ) {
    this.appUrl = config.get('appUrl', { infer: true });
  }

  /**
   * Claims and delivers every schedule that is due. The claim moves
   * `nextRunAt` with a conditional update first, so two workers never send the
   * same slot, and a run that crashes is not retried into a duplicate email.
   */
  async sweep(now = new Date()): Promise<SweepResult> {
    const due = await this.prisma.asSystem(() =>
      this.prisma.client.reportSchedule.findMany({
        where: { status: 'active', deletedAt: null, nextRunAt: { lte: now } },
        orderBy: { nextRunAt: 'asc' },
        take: SWEEP_BATCH,
      }),
    );
    const result: SweepResult = { due: due.length, sent: 0, skipped: 0, failed: 0 };
    for (const schedule of due) {
      const claimed = await this.prisma.asSystem(() =>
        this.prisma.client.reportSchedule.updateMany({
          where: { id: schedule.id, status: 'active', nextRunAt: schedule.nextRunAt },
          data: { nextRunAt: nextScheduleRun(timingOf(schedule), now) },
        }),
      );
      if (claimed.count !== 1) continue;
      const delivery = await this.deliver(schedule.tenantId, schedule.id, 'schedule', schedule.nextRunAt ?? now);
      if (delivery.status === 'SENT') result.sent += 1;
      else if (delivery.status === 'SKIPPED') result.skipped += 1;
      else result.failed += 1;
    }
    return result;
  }

  async deliver(tenantId: string, scheduleId: string, trigger: 'schedule' | 'manual', dueAt: Date): Promise<ReportDeliveryItem> {
    const schedule = await this.prisma.asSystem(() =>
      this.prisma.client.reportSchedule.findFirst({
        where: { id: scheduleId, tenantId, deletedAt: null },
        include: {
          owner: { select: { id: true, firstName: true, lastName: true } },
          tenant: { select: { name: true } },
        },
      }),
    );
    if (!schedule) throw new Error(`Report schedule ${scheduleId} not found`);

    const delivery = await this.prisma.asSystem(() =>
      this.prisma.client.reportDelivery.create({
        data: { tenantId, scheduleId, status: 'FAILED', trigger, dueAt, recipients: [] },
      }),
    );
    const finish = async (data: Partial<Pick<ReportDelivery, 'status' | 'recipients' | 'rowCount' | 'fileKey' | 'error'>>) => {
      const [row] = await this.prisma.asSystem(() =>
        this.prisma.client.$transaction([
          this.prisma.client.reportDelivery.update({ where: { id: delivery.id }, data: { ...data, finishedAt: new Date() } }),
          this.prisma.client.reportSchedule.update({ where: { id: schedule.id }, data: { lastRunAt: new Date() } }),
        ]),
      );
      return toItem(row);
    };

    const source: ReportSource =
      schedule.source === 'standard'
        ? { source: 'standard', reportKey: schedule.reportKey ?? '', params: storedParams(schedule.params) }
        : { source: 'saved', savedReportId: schedule.savedReportId ?? '' };
    const format = schedule.format as ExportFormat;
    const ownerName = composeName(schedule.owner.firstName, schedule.owner.lastName);

    try {
      const outcome = await this.actAs.run(tenantId, schedule.ownerId, `schedule:${schedule.id}`, async () => {
        const built = await this.tables.build(source);
        if (schedule.skipIfEmpty && built.rowCount === 0) return { built, sent: null };

        const rendered = await this.exporter.render(built.table, format);
        const fileName = exportFilename(schedule.name, rendered.extension);
        let fileKey: string | null = null;
        let downloadUrl: string | null = null;
        if (rendered.buffer.byteLength > ATTACHMENT_LIMIT_BYTES) {
          const stored = await this.storage.upload({
            key: this.storage.buildKey('report-deliveries', tenantId, fileName),
            body: rendered.buffer,
            contentType: rendered.contentType,
          });
          fileKey = stored.key;
          downloadUrl = await this.storage.getSignedUrl(stored.key, LINK_TTL_SECONDS);
        }

        const recipients = await this.recipients(schedule.recipients);
        const sent: string[] = [];
        for (const recipient of recipients) {
          if (!recipient.wantsEmail) continue;
          await this.mailer.send({
            to: recipient.address,
            subject: `${schedule.name} · ${built.rangeLabel}`,
            template: 'report-delivery',
            context: {
              reportName: schedule.name,
              firstName: recipient.user?.firstName ?? null,
              workspace: schedule.tenant.name,
              rangeLabel: built.rangeLabel,
              summary: summaryLine(built.table),
              formatLabel: EXPORT_FORMAT_LABELS[format],
              // External recipients have no account: no app link, and a footer
              // naming the workspace the report was generated for.
              external: !recipient.user,
              reportUrl: recipient.user ? `${this.appUrl}${built.path}` : null,
              downloadUrl,
              scheduledBy: ownerName,
            },
            attachments: downloadUrl ? undefined : [{ filename: fileName, content: rendered.buffer, contentType: rendered.contentType }],
          });
          sent.push(recipient.address);
          if (recipient.user && recipient.inApp) {
            await this.prisma.client.notification.create({
              data: {
                tenantId,
                userId: recipient.user.id,
                type: 'report.delivered',
                channel: 'IN_APP',
                title: `${schedule.name} was delivered`,
                body: `${built.rangeLabel}, sent by email as ${EXPORT_FORMAT_LABELS[format]}.`,
                link: built.path,
              },
            });
          }
        }
        return { built, sent, fileKey };
      });

      if (outcome.sent === null) {
        return await finish({ status: 'SKIPPED', rowCount: 0, error: 'Nothing to report for this period.' });
      }
      if (outcome.sent.length === 0) {
        return await finish({
          status: 'SKIPPED',
          rowCount: outcome.built.rowCount,
          fileKey: outcome.fileKey ?? null,
          error: 'Every recipient has scheduled-report emails turned off.',
        });
      }
      return await finish({ status: 'SENT', recipients: outcome.sent, rowCount: outcome.built.rowCount, fileKey: outcome.fileKey ?? null });
    } catch (error) {
      const ownerGone = error instanceof ActorUnavailableError;
      const message = ownerGone
        ? 'Paused: the owner is no longer an active user.'
        : error instanceof AppError
          ? error.message
          : 'The report could not be produced.';
      if (!(error instanceof AppError)) {
        this.logger.error(`Delivery of schedule ${schedule.id} failed`, error instanceof Error ? error.stack : String(error));
      }
      if (ownerGone) {
        await this.prisma.asSystem(() =>
          this.prisma.client.reportSchedule.update({ where: { id: schedule.id }, data: { status: 'paused' } }),
        );
      } else {
        await this.prisma.asSystem(() =>
          this.prisma.client.notification.create({
            data: {
              tenantId,
              userId: schedule.ownerId,
              type: 'report.delivery_failed',
              channel: 'IN_APP',
              title: `${schedule.name} could not be sent`,
              body: message,
              link: '/reports/schedules',
            },
          }),
        );
      }
      return finish({ status: 'FAILED', error: message.slice(0, 500) });
    }
  }

  async history(scheduleId: string): Promise<ReportDeliveryItem[]> {
    const rows = await this.prisma.client.reportDelivery.findMany({
      where: { scheduleId },
      orderBy: { startedAt: 'desc' },
      take: HISTORY_LIMIT,
    });
    return rows.map(toItem);
  }

  /** Recipients with their workspace account (if any) and channel choices. */
  private async recipients(addresses: string[]) {
    const users = await this.prisma.client.user.findMany({
      where: { deletedAt: null, status: 'ACTIVE', email: { in: addresses, mode: 'insensitive' } },
      select: { id: true, email: true, firstName: true, notificationPreferences: true },
    });
    const byEmail = new Map(users.map((user) => [user.email.toLowerCase(), user]));
    return addresses.map((address) => {
      const user = byEmail.get(address.toLowerCase()) ?? null;
      const preferences = user ? resolveNotificationPreferences(user.notificationPreferences).report_delivery : null;
      return { address, user, wantsEmail: preferences?.email ?? true, inApp: preferences?.inApp ?? false };
    });
  }
}

/** "Submissions: 42 · Placements: 3 · Fill rate: 18%" for standard reports; a row count otherwise. */
function summaryLine(table: ExportTable): string {
  if (!table.totals?.length) return `${table.rows.length.toLocaleString('en-US')} row(s).`;
  return table.columns
    .slice(0, 4)
    .map((column, index) => {
      const value = table.totals?.[index] ?? null;
      const shown =
        typeof value === 'number' && column.unit !== 'text' && column.unit !== 'date'
          ? formatMetricValue(value, column.unit, table.currency)
          : value ?? '—';
      return `${column.label}: ${shown}`;
    })
    .join(' · ');
}

function toItem(row: ReportDelivery): ReportDeliveryItem {
  return {
    id: row.id,
    status: row.status as ReportDeliveryItem['status'],
    trigger: row.trigger as ReportDeliveryItem['trigger'],
    dueAt: row.dueAt.toISOString(),
    recipients: row.recipients,
    rowCount: row.rowCount,
    error: row.error,
    startedAt: row.startedAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
  };
}
