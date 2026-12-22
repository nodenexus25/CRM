import { Injectable, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  describeScheduleTiming,
  getStandardReport,
  nextScheduleRun,
  type BuilderEntity,
  type CreateReportScheduleRequest,
  type ExportFormat,
  type ReportDeliveryItem,
  type ReportScheduleItem,
  type ScheduleFrequency,
  type ScheduleTiming,
  type UpdateReportScheduleRequest,
} from '@talentflow/types';

import { AuditService } from '@/common/audit/audit.service';
import { callerHas, composeName, requireTenantId, requireUserId } from '@/common/auth/context-helpers';
import { ForbiddenError, NotFoundError, ValidationError } from '@/common/errors/domain-errors';
import { PrismaService } from '@/infra/prisma/prisma.service';

import { ReportDeliveryService } from './report-delivery.service';
import { ReportTableService, type ReportSource } from './report-table.service';
import { storedParams, timingOf } from './schedule-utils';
import { EntitlementService } from '@/modules/entitlements/entitlement.service';

const INCLUDE = {
  owner: { select: { id: true, firstName: true, lastName: true } },
} as const;
type ScheduleRow = Prisma.ReportScheduleGetPayload<{ include: typeof INCLUDE }>;

/**
 * Report schedules. A schedule belongs to its owner, runs as the owner and is
 * edited only by the owner; anyone with company-wide reporting can see every
 * schedule and pause or delete one (governance). Recipients outside the
 * workspace need `report:schedule_external`, and adding one is audited.
 */
@Injectable()
export class ReportSchedulesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tables: ReportTableService,
    private readonly deliveries: ReportDeliveryService,
    private readonly audit: AuditService,
    @Optional() private readonly entitlements?: EntitlementService,
  ) {}

  async list(): Promise<ReportScheduleItem[]> {
    const userId = requireUserId();
    const rows = await this.prisma.client.reportSchedule.findMany({
      where: { deletedAt: null, ...(callerHas('report:view_all') ? {} : { ownerId: userId }) },
      include: INCLUDE,
      orderBy: [{ createdAt: 'desc' }],
    });
    return this.decorate(rows);
  }

  async get(id: string): Promise<ReportScheduleItem> {
    const [item] = await this.decorate([await this.visible(id)]);
    return item!;
  }

  async create(input: CreateReportScheduleRequest): Promise<ReportScheduleItem> {
    const tenantId = requireTenantId();
    const userId = requireUserId();
    await this.entitlements?.assertWithinLimit(tenantId, 'scheduledReports', 1);
    const source: ReportSource =
      input.source === 'standard'
        ? { source: 'standard', reportKey: input.reportKey, params: input.params }
        : { source: 'saved', savedReportId: input.savedReportId };
    await this.tables.check(source);
    const external = await this.assertRecipients(input.recipients);

    const owner = await this.prisma.client.user.findFirst({ where: { id: userId }, select: { timezone: true } });
    const timing: ScheduleTiming = {
      frequency: input.frequency,
      hour: input.hour,
      minute: input.minute,
      dayOfWeek: input.frequency === 'weekly' ? input.dayOfWeek ?? null : null,
      dayOfMonth: input.frequency === 'monthly' ? input.dayOfMonth ?? null : null,
      timezone: input.timezone ?? owner?.timezone ?? 'UTC',
    };
    const row = await this.prisma.client.reportSchedule.create({
      data: {
        tenantId,
        ownerId: userId,
        name: input.name,
        source: input.source,
        reportKey: input.source === 'standard' ? input.reportKey : null,
        savedReportId: input.source === 'saved' ? input.savedReportId : null,
        params: (input.source === 'standard' ? input.params : {}) as Prisma.InputJsonValue,
        format: input.format,
        ...timing,
        recipients: input.recipients,
        skipIfEmpty: input.skipIfEmpty,
        nextRunAt: nextScheduleRun(timing),
        createdById: userId,
        updatedById: userId,
      },
      include: INCLUDE,
    });
    if (external.length) await this.auditExternal(row.id, row.name, external);
    return this.get(row.id);
  }

  async update(id: string, input: UpdateReportScheduleRequest): Promise<ReportScheduleItem> {
    const userId = requireUserId();
    const row = await this.owned(id);
    if (input.params !== undefined && row.source !== 'standard') {
      throw new ValidationError('Only standard-report schedules have report filters.');
    }
    if (input.params !== undefined && row.reportKey) {
      await this.tables.check({ source: 'standard', reportKey: row.reportKey, params: input.params });
    }
    const before = new Set(row.recipients);
    const external = input.recipients
      ? (await this.assertRecipients(input.recipients)).filter((email) => !before.has(email))
      : [];

    const frequency = (input.frequency ?? row.frequency) as ScheduleFrequency;
    const timing: ScheduleTiming = {
      frequency,
      hour: input.hour ?? row.hour,
      minute: input.minute ?? row.minute,
      dayOfWeek: frequency === 'weekly' ? (input.dayOfWeek !== undefined ? input.dayOfWeek : row.dayOfWeek) : null,
      dayOfMonth: frequency === 'monthly' ? (input.dayOfMonth !== undefined ? input.dayOfMonth : row.dayOfMonth) : null,
      timezone: input.timezone ?? row.timezone,
    };
    if (timing.frequency === 'weekly' && (timing.dayOfWeek === null || timing.dayOfWeek === undefined)) {
      throw new ValidationError('Pick a day of the week', { fieldErrors: { dayOfWeek: ['Pick a day of the week'] } });
    }
    if (timing.frequency === 'monthly' && (timing.dayOfMonth === null || timing.dayOfMonth === undefined)) {
      throw new ValidationError('Pick a day of the month', { fieldErrors: { dayOfMonth: ['Pick a day of the month'] } });
    }

    await this.prisma.client.reportSchedule.update({
      where: { id: row.id },
      data: {
        name: input.name,
        format: input.format,
        ...timing,
        recipients: input.recipients,
        skipIfEmpty: input.skipIfEmpty,
        params: input.params as Prisma.InputJsonValue | undefined,
        nextRunAt: row.status === 'active' ? nextScheduleRun(timing) : row.nextRunAt,
        updatedById: userId,
      },
    });
    if (external.length) await this.auditExternal(row.id, input.name ?? row.name, external);
    return this.get(row.id);
  }

  async setStatus(id: string, status: 'active' | 'paused'): Promise<ReportScheduleItem> {
    // Owner, or a company-wide reporter (governance: pause and delete only).
    const row = await this.visible(id);
    if (status === 'active' && row.ownerId !== requireUserId()) {
      throw new ForbiddenError('Only the owner can resume a schedule: it runs with their access.');
    }
    if (status === 'active' && row.status !== 'active') {
      await this.entitlements?.assertWithinLimit(requireTenantId(), 'scheduledReports', 1);
    }
    await this.prisma.client.reportSchedule.update({
      where: { id: row.id },
      data: {
        status,
        nextRunAt: status === 'active' ? nextScheduleRun(timingOf(row)) : row.nextRunAt,
        updatedById: requireUserId(),
      },
    });
    return this.get(row.id);
  }

  async remove(id: string): Promise<void> {
    // Owner, or a company-wide reporter (governance: pause and delete only).
    const row = await this.visible(id);
    await this.prisma.client.reportSchedule.update({
      where: { id: row.id },
      data: { deletedAt: new Date(), status: 'paused', updatedById: requireUserId() },
    });
  }

  /** Sends the report now, to every recipient, without moving the schedule. */
  async runNow(id: string): Promise<ReportDeliveryItem> {
    const row = await this.owned(id);
    return this.deliveries.deliver(row.tenantId, row.id, 'manual', new Date());
  }

  async history(id: string): Promise<ReportDeliveryItem[]> {
    const row = await this.visible(id);
    return this.deliveries.history(row.id);
  }

  // ---------------------------------------------------------------------------

  /** Visible: own, or any with company-wide reporting. 404 otherwise. */
  private async visible(id: string): Promise<ScheduleRow> {
    const row = await this.prisma.client.reportSchedule.findFirst({
      where: { id, deletedAt: null },
      include: INCLUDE,
    });
    if (!row || (row.ownerId !== requireUserId() && !callerHas('report:view_all'))) {
      throw new NotFoundError('Report schedule', id);
    }
    return row;
  }

  private async owned(id: string): Promise<ScheduleRow> {
    const row = await this.visible(id);
    if (row.ownerId !== requireUserId()) throw new ForbiddenError('Only the owner can change this schedule.');
    return row;
  }

  /** Returns the external recipients; 403 when the caller may not add them. */
  private async assertRecipients(recipients: string[]): Promise<string[]> {
    const internal = await this.internalEmails(recipients);
    const external = recipients.filter((email) => !internal.has(email));
    if (external.length && !callerHas('report:schedule_external')) {
      throw new ForbiddenError(
        `Only workspace members can receive your scheduled reports. Not members: ${external.join(', ')}.`,
        { fieldErrors: { recipients: ['Remove recipients outside the workspace'] }, external },
      );
    }
    return external;
  }

  private async internalEmails(emails: string[]): Promise<Set<string>> {
    if (!emails.length) return new Set();
    const users = await this.prisma.client.user.findMany({
      where: { deletedAt: null, status: 'ACTIVE', email: { in: emails, mode: 'insensitive' } },
      select: { email: true },
    });
    return new Set(users.map((user) => user.email.toLowerCase()));
  }

  private async auditExternal(id: string, name: string, external: string[]): Promise<void> {
    await this.audit.record({
      action: 'UPDATE',
      entity: 'ReportSchedule',
      entityId: id,
      changes: { externalRecipients: external },
      description: `Scheduled “${name}” to recipients outside the workspace: ${external.join(', ')}`,
    });
  }

  private async decorate(rows: ScheduleRow[]): Promise<ReportScheduleItem[]> {
    const userId = requireUserId();
    const savedIds = [...new Set(rows.map((row) => row.savedReportId).filter((id): id is string => Boolean(id)))];
    const [saved, internal] = await Promise.all([
      savedIds.length
        ? this.prisma.client.savedReport.findMany({
            where: { id: { in: savedIds } },
            select: { id: true, name: true, entity: true, deletedAt: true },
          })
        : Promise.resolve([]),
      this.internalEmails([...new Set(rows.flatMap((row) => row.recipients))]),
    ]);
    const savedById = new Map(saved.map((report) => [report.id, report]));
    return rows.map((row) => {
      const report = row.savedReportId ? savedById.get(row.savedReportId) : undefined;
      const timing = timingOf(row);
      return {
        id: row.id,
        name: row.name,
        source: row.source as ReportScheduleItem['source'],
        reportKey: row.reportKey,
        savedReportId: row.savedReportId,
        reportName:
          row.source === 'standard'
            ? getStandardReport(row.reportKey ?? '')?.name ?? row.reportKey ?? 'Report'
            : report && !report.deletedAt
              ? report.name
              : 'Deleted report',
        savedReportEntity: (report?.entity as BuilderEntity | undefined) ?? null,
        params: row.source === 'standard' ? storedParams(row.params) : null,
        format: row.format as ExportFormat,
        frequency: timing.frequency,
        hour: row.hour,
        minute: row.minute,
        dayOfWeek: row.dayOfWeek,
        dayOfMonth: row.dayOfMonth,
        timezone: row.timezone,
        recipients: row.recipients,
        externalRecipients: row.recipients.filter((email) => !internal.has(email.toLowerCase())),
        skipIfEmpty: row.skipIfEmpty,
        status: row.status as ReportScheduleItem['status'],
        nextRunAt: row.status === 'active' ? row.nextRunAt?.toISOString() ?? null : null,
        lastRunAt: row.lastRunAt?.toISOString() ?? null,
        owner: { id: row.owner.id, name: composeName(row.owner.firstName, row.owner.lastName) },
        isOwner: row.ownerId === userId,
        description: describeScheduleTiming(timing),
        createdAt: row.createdAt.toISOString(),
      };
    });
  }
}
