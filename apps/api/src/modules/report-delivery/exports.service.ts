import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, type ExportJob } from '@prisma/client';
import {
  EXPORT_FORMAT_LABELS,
  EXPORT_RETENTION_DAYS,
  builderDefinitionSchema,
  resolveNotificationPreferences,
  storedReportParamsSchema,
  type CreateExportRequest,
  type ExportFormat,
  type ExportJobItem,
  type ExportStatus,
} from '@talentflow/types';
import type { Queue } from 'bullmq';

import { AuditService } from '@/common/audit/audit.service';
import { requireTenantId, requireUserId } from '@/common/auth/context-helpers';
import { AppError, NotFoundError, ValidationError } from '@/common/errors/domain-errors';
import type { AppConfig } from '@/config/configuration';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { EmailQueueService } from '@/infra/queue/email-queue.service';
import { QUEUE_NAMES, type ExportsJob } from '@/infra/queue/queue.constants';
import { StorageService } from '@/infra/storage/storage.service';
import { ReportExportService, exportFilename } from '@/modules/reports/report-export.service';

import { ActAsService } from './act-as.service';
import { ReportTableService, type ReportSource } from './report-table.service';

const DAY_MS = 86_400_000;
/** Signed download links are short-lived: the page asks for a fresh one per click. */
const DOWNLOAD_TTL_SECONDS = 300;
const LIST_LIMIT = 50;

/**
 * Background exports: the request is checked and recorded, a worker builds the
 * table **as the requester** (permissions resolved at run time), renders it,
 * stores it for seven days and tells the requester it is ready.
 */
@Injectable()
export class ExportsService {
  private readonly logger = new Logger(ExportsService.name);
  private readonly appUrl: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly tables: ReportTableService,
    private readonly exporter: ReportExportService,
    private readonly storage: StorageService,
    private readonly actAs: ActAsService,
    private readonly audit: AuditService,
    private readonly email: EmailQueueService,
    @InjectQueue(QUEUE_NAMES.exports) private readonly queue: Queue<ExportsJob>,
    config: ConfigService<AppConfig, true>,
  ) {
    this.appUrl = config.get('appUrl', { infer: true });
  }

  async create(input: CreateExportRequest): Promise<ExportJobItem> {
    const tenantId = requireTenantId();
    const userId = requireUserId();
    const source = toSource(input);
    const name = await this.tables.check(source);

    const row = await this.prisma.client.exportJob.create({
      data: {
        tenantId,
        userId,
        source: input.source,
        reportKey: input.source === 'standard' ? input.reportKey : null,
        savedReportId: input.source === 'saved' ? input.savedReportId : null,
        params: (input.source === 'standard'
          ? input.params
          : input.source === 'builder'
            ? { definition: input.definition }
            : {}) as Prisma.InputJsonValue,
        name,
        format: input.format,
      },
    });
    await this.queue.add(
      'run',
      { kind: 'run', tenantId, exportId: row.id },
      { jobId: `export-${row.id}`, attempts: 1, removeOnComplete: 200, removeOnFail: 500 },
    );
    await this.audit.record({
      action: 'EXPORT',
      entity: 'ExportJob',
      entityId: row.id,
      description: `Requested a background export of ${name} (${EXPORT_FORMAT_LABELS[input.format]})`,
    });
    return toItem(row);
  }

  async list(): Promise<ExportJobItem[]> {
    const rows = await this.prisma.client.exportJob.findMany({
      where: { userId: requireUserId() },
      orderBy: { createdAt: 'desc' },
      take: LIST_LIMIT,
    });
    return rows.map(toItem);
  }

  async get(id: string): Promise<ExportJobItem> {
    return toItem(await this.own(id));
  }

  /** A five-minute signed link to the finished file. */
  async download(id: string): Promise<{ url: string; fileName: string }> {
    const row = await this.own(id);
    if (row.status === 'EXPIRED' || (row.expiresAt && row.expiresAt.getTime() <= Date.now())) {
      throw new ValidationError(`This export expired after ${EXPORT_RETENTION_DAYS} days. Run it again.`);
    }
    if (row.status !== 'COMPLETED' || !row.fileKey) {
      throw new ValidationError('This export is not ready yet.');
    }
    await this.audit.record({
      action: 'EXPORT',
      entity: 'ExportJob',
      entityId: row.id,
      description: `Downloaded the export ${row.fileName ?? row.name}`,
    });
    return { url: await this.storage.getSignedUrl(row.fileKey, DOWNLOAD_TTL_SECONDS), fileName: row.fileName ?? row.name };
  }

  async remove(id: string): Promise<void> {
    const row = await this.own(id);
    if (row.fileKey) await this.removeFile(row.fileKey);
    await this.prisma.client.exportJob.delete({ where: { id: row.id } });
  }

  /** Worker entry point. Never throws: failures are recorded on the row. */
  async process(tenantId: string, exportId: string): Promise<ExportStatus> {
    const row = await this.prisma.asSystem(() =>
      this.prisma.client.exportJob.findFirst({ where: { id: exportId, tenantId } }),
    );
    if (!row || row.status !== 'QUEUED') return (row?.status as ExportStatus | undefined) ?? 'FAILED';

    const update = (data: Prisma.ExportJobUpdateInput) =>
      this.prisma.asSystem(() => this.prisma.client.exportJob.update({ where: { id: row.id }, data }));

    await update({ status: 'RUNNING', progress: 10, startedAt: new Date() });
    try {
      const source = fromRow(row);
      const result = await this.actAs.run(tenantId, row.userId, `export:${row.id}`, async () => {
        const built = await this.tables.build(source);
        await update({ progress: 60, rowCount: built.rowCount });
        const rendered = await this.exporter.render(built.table, row.format as ExportFormat);
        await update({ progress: 85 });
        const fileName = exportFilename(built.name, rendered.extension);
        const stored = await this.storage.upload({
          key: this.storage.buildKey('exports', tenantId, fileName),
          body: rendered.buffer,
          contentType: rendered.contentType,
        });
        return { built, fileName, stored };
      });
      const completedAt = new Date();
      const done = await update({
        status: 'COMPLETED',
        progress: 100,
        rowCount: result.built.rowCount,
        fileKey: result.stored.key,
        fileName: result.fileName,
        fileSize: result.stored.size,
        completedAt,
        expiresAt: new Date(completedAt.getTime() + EXPORT_RETENTION_DAYS * DAY_MS),
      });
      await this.notify(done);
      return 'COMPLETED';
    } catch (error) {
      const message = error instanceof AppError ? error.message : 'The export could not be produced.';
      if (!(error instanceof AppError)) {
        this.logger.error(`Export ${row.id} failed`, error instanceof Error ? error.stack : String(error));
      }
      await update({ status: 'FAILED', error: message.slice(0, 500), completedAt: new Date() });
      return 'FAILED';
    }
  }

  /** Deletes the files of exports past their retention. */
  async sweep(now = new Date()): Promise<number> {
    const expired = await this.prisma.asSystem(() =>
      this.prisma.client.exportJob.findMany({
        where: { status: 'COMPLETED', expiresAt: { lte: now } },
        select: { id: true, fileKey: true },
        take: 500,
      }),
    );
    for (const row of expired) {
      if (row.fileKey) await this.removeFile(row.fileKey);
      await this.prisma.asSystem(() =>
        this.prisma.client.exportJob.update({ where: { id: row.id }, data: { status: 'EXPIRED', fileKey: null } }),
      );
    }
    return expired.length;
  }

  private async own(id: string): Promise<ExportJob> {
    const row = await this.prisma.client.exportJob.findFirst({ where: { id, userId: requireUserId() } });
    if (!row) throw new NotFoundError('Export', id);
    return row;
  }

  private async removeFile(key: string): Promise<void> {
    try {
      await this.storage.remove(key);
    } catch (error) {
      this.logger.warn(`Could not delete export file ${key}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private async notify(row: ExportJob): Promise<void> {
    const user = await this.prisma.asSystem(() =>
      this.prisma.client.user.findFirst({
        where: { id: row.userId, deletedAt: null },
        select: { email: true, firstName: true, notificationPreferences: true },
      }),
    );
    if (!user) return;
    const preferences = resolveNotificationPreferences(user.notificationPreferences).export_ready;
    const title = `Your export is ready: ${row.name}`;
    const body = `${(row.rowCount ?? 0).toLocaleString('en-US')} row(s), ${EXPORT_FORMAT_LABELS[row.format as ExportFormat]}. Available for ${EXPORT_RETENTION_DAYS} days.`;
    const link = '/reports/exports';
    if (preferences.inApp) {
      await this.prisma.asSystem(() =>
        this.prisma.client.notification.create({
          data: { tenantId: row.tenantId, userId: row.userId, type: 'export.ready', channel: 'IN_APP', title, body, link },
        }),
      );
    }
    if (preferences.email) {
      await this.email.enqueue({
        to: user.email,
        subject: title,
        template: 'export-ready',
        tenantId: row.tenantId,
        context: {
          firstName: user.firstName,
          exportName: row.name,
          rows: (row.rowCount ?? 0).toLocaleString('en-US'),
          formatLabel: EXPORT_FORMAT_LABELS[row.format as ExportFormat],
          expiresAt: row.expiresAt?.toUTCString() ?? '',
          downloadUrl: `${this.appUrl}${link}`,
        },
      });
    }
  }
}

function toSource(input: CreateExportRequest): ReportSource {
  if (input.source === 'standard') return { source: 'standard', reportKey: input.reportKey, params: input.params };
  if (input.source === 'saved') return { source: 'saved', savedReportId: input.savedReportId };
  return { source: 'builder', definition: input.definition, name: input.name };
}

/** Re-validates what was stored: a definition is checked again at run time. */
function fromRow(row: ExportJob): ReportSource {
  if (row.source === 'standard') {
    return { source: 'standard', reportKey: row.reportKey ?? '', params: storedReportParamsSchema.parse(row.params ?? {}) };
  }
  if (row.source === 'saved') return { source: 'saved', savedReportId: row.savedReportId ?? '' };
  const definition = builderDefinitionSchema.safeParse((row.params as { definition?: unknown } | null)?.definition);
  if (!definition.success) throw new ValidationError('This report definition is no longer valid.');
  return { source: 'builder', definition: definition.data, name: row.name };
}

function toItem(row: ExportJob): ExportJobItem {
  return {
    id: row.id,
    name: row.name,
    source: row.source as ExportJobItem['source'],
    format: row.format as ExportFormat,
    status: row.status as ExportStatus,
    progress: row.progress,
    rowCount: row.rowCount,
    fileName: row.fileName,
    fileSize: row.fileSize,
    error: row.error,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    completedAt: row.completedAt?.toISOString() ?? null,
  };
}
