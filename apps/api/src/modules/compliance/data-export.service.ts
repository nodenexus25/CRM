import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { DataExportItem } from '@talentflow/types';
import type { Queue } from 'bullmq';
import JSZip from 'jszip';

import { AuditService } from '@/common/audit/audit.service';
import { ConflictError, ForbiddenError, NotFoundError } from '@/common/errors/domain-errors';
import { requestContext } from '@/common/request-context';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { EmailQueueService } from '@/infra/queue/email-queue.service';
import { QUEUE_NAMES, type ComplianceJob } from '@/infra/queue/queue.constants';
import { StorageService } from '@/infra/storage/storage.service';

/** Exports stay downloadable for a week, then the sweep deletes the file. */
const EXPORT_TTL_DAYS = 7;
const PAGE = 2000;
/** Resume/attachment bytes added to a workspace zip before the rest are listed only. */
const MAX_FILE_BYTES = 250 * 1024 * 1024;

/** Columns that never leave the database, whatever the table. */
const OMIT_COLUMNS = new Set([
  'passwordHash',
  'tokenHash',
  'secretEncrypted',
  'recoveryCodes',
  'searchVector',
  'embedding',
  'failedLoginAttempts',
  'lockedUntil',
]);

/**
 * Tables in a workspace export, as Prisma delegates. Credentials, tokens,
 * internal queues and platform rows are not part of a customer's data.
 */
const EXPORT_TABLES = [
  'user', 'team', 'teamMember', 'role', 'userRole',
  'client', 'clientContact',
  'job', 'jobPipelineStage', 'jobAssignment', 'jobSkill', 'skill',
  'candidate', 'candidateEmail', 'candidatePhone', 'candidateExperience', 'candidateEducation',
  'candidateSkill', 'candidateCertification', 'candidateLanguage', 'candidateResume',
  'candidateList', 'candidateListMember',
  'application', 'stageHistory', 'interview', 'interviewInterviewer', 'offer', 'placement', 'commissionSplit',
  'rejectionReason', 'activity', 'task', 'note', 'attachment', 'tag', 'tagLink',
  'emailTemplate', 'emailMessage', 'customField', 'customFieldValue', 'savedSearch',
  'deal', 'goal', 'dashboard', 'savedReport', 'reportSchedule',
  'invoice', 'subscription', 'billingDetails', 'auditLog',
] as const;

type Delegate = { findMany(args: Record<string, unknown>): Promise<Record<string, unknown>[]> };

/**
 * Data portability: the whole workspace as one zip (CSV + JSON Lines per
 * table, resume and attachment files, a README), built by the `compliance`
 * worker; and a single candidate's data for a subject access request, built
 * on request.
 */
@Injectable()
export class DataExportService {
  private readonly logger = new Logger(DataExportService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly mail: EmailQueueService,
    private readonly audit: AuditService,
    @InjectQueue(QUEUE_NAMES.compliance) private readonly queue: Queue<ComplianceJob>,
  ) {}

  async requestWorkspaceExport(): Promise<DataExportItem> {
    const tenantId = requireTenant();
    const running = await this.prisma.client.dataExportJob.findFirst({
      where: { kind: 'WORKSPACE', status: { in: ['QUEUED', 'RUNNING'] } },
    });
    if (running) throw new ConflictError('A workspace export is already being prepared. We will email you when it is ready.');

    const job = await this.prisma.client.dataExportJob.create({
      data: { tenantId, kind: 'WORKSPACE', requestedById: requestContext.userId ?? null },
    });
    await this.queue.add('workspace-export', { kind: 'workspace-export', exportId: job.id, tenantId }, {
      jobId: `workspace-export-${job.id}`,
      attempts: 2,
      backoff: { type: 'exponential', delay: 30_000 },
      removeOnComplete: 50,
      removeOnFail: 100,
    });
    await this.audit.record({ action: 'EXPORT', entity: 'Tenant', entityId: tenantId, description: 'Requested a full workspace export' });
    return this.toItem(job);
  }

  async list(): Promise<DataExportItem[]> {
    requireTenant();
    const rows = await this.prisma.client.dataExportJob.findMany({ orderBy: { createdAt: 'desc' }, take: 50 });
    return Promise.all(rows.map((row) => this.toItem(row)));
  }

  async downloadUrl(id: string): Promise<{ url: string }> {
    requireTenant();
    const row = await this.prisma.client.dataExportJob.findFirst({ where: { id } });
    if (!row) throw new NotFoundError('Export', id);
    if (row.status !== 'READY' || !row.storageKey) throw new ConflictError('This export is not ready, or has expired.');
    await this.audit.record({ action: 'EXPORT', entity: 'DataExportJob', entityId: id, description: `Downloaded a ${row.kind.toLowerCase()} export` });
    return { url: await this.storage.getSignedUrl(row.storageKey, 15 * 60) };
  }

  /** Runs on the worker inside `runInTenant`. */
  async buildWorkspaceExport(exportId: string): Promise<void> {
    const tenantId = requireTenant();
    const job = await this.prisma.client.dataExportJob.findFirst({ where: { id: exportId } });
    if (!job || job.status === 'READY') return;
    await this.prisma.client.dataExportJob.update({ where: { id: exportId }, data: { status: 'RUNNING', startedAt: new Date(), error: null } });

    try {
      const zip = new JSZip();
      const counts: Record<string, number> = {};
      const tenant = await this.prisma.client.tenant.findFirstOrThrow({ where: { id: tenantId }, select: { name: true, slug: true, settings: true } });
      zip.file('workspace.json', JSON.stringify({ name: tenant.name, slug: tenant.slug, settings: tenant.settings }, null, 2));

      for (const table of EXPORT_TABLES) {
        const rows = await this.readAll(table);
        counts[table] = rows.length;
        if (rows.length === 0) continue;
        zip.file(`data/${table}.jsonl`, rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
        zip.file(`csv/${table}.csv`, toCsv(rows));
      }

      // Resume and attachment files, until the size budget; the rest are listed.
      const files = [
        ...(await this.prisma.client.candidateResume.findMany({ select: { candidateId: true, storageKey: true, fileName: true } })).map(
          (row) => ({ folder: `files/resumes/${row.candidateId ?? 'unlinked'}`, key: row.storageKey, name: row.fileName }),
        ),
        ...(await this.prisma.client.attachment.findMany({ select: { entityId: true, storageKey: true, fileName: true } })).map(
          (row) => ({ folder: `files/attachments/${row.entityId}`, key: row.storageKey, name: row.fileName }),
        ),
      ];
      let bytes = 0;
      const skipped: string[] = [];
      for (const file of files) {
        if (bytes >= MAX_FILE_BYTES) {
          skipped.push(file.key);
          continue;
        }
        try {
          const body = await this.storage.download(file.key);
          bytes += body.length;
          zip.file(`${file.folder}/${safeName(file.name)}`, body);
        } catch (error) {
          skipped.push(file.key);
          this.logger.warn(`Export ${exportId}: could not read ${file.key}: ${(error as Error).message}`);
        }
      }
      counts.files = files.length - skipped.length;
      if (skipped.length) zip.file('files/NOT_INCLUDED.txt', `${skipped.length} file(s) over the size budget or unreadable; ask support for a bulk file transfer.\n${skipped.join('\n')}\n`);
      zip.file('README.txt', readme(tenant.name, counts));

      const body = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
      const key = this.storage.buildKey('data-exports', tenantId, `workspace-${tenant.slug}-${new Date().toISOString().slice(0, 10)}.zip`);
      await this.storage.upload({ key, body, contentType: 'application/zip' });

      const done = await this.prisma.client.dataExportJob.update({
        where: { id: exportId },
        data: {
          status: 'READY',
          storageKey: key,
          sizeBytes: body.length,
          counts,
          completedAt: new Date(),
          expiresAt: new Date(Date.now() + EXPORT_TTL_DAYS * 86_400_000),
        },
      });
      await this.notifyReady(done.requestedById, tenant.name, Object.values(counts).reduce((a, b) => a + b, 0), done.expiresAt ?? new Date());
    } catch (error) {
      await this.prisma.client.dataExportJob.update({
        where: { id: exportId },
        data: { status: 'FAILED', error: (error as Error).message.slice(0, 500) },
      });
      throw error;
    }
  }

  /** One candidate's data as a zip (subject access request). Built synchronously: it is small. */
  async exportCandidate(candidateId: string): Promise<DataExportItem & { url: string }> {
    const tenantId = requireTenant();
    const candidate = await this.prisma.client.candidate.findFirst({
      where: { id: candidateId },
      include: {
        emails: true,
        phones: true,
        experiences: true,
        educations: true,
        certifications: true,
        languages: true,
        candidateSkills: { include: { skill: { select: { name: true } } } },
        resumes: true,
      },
    });
    if (!candidate) throw new NotFoundError('Candidate', candidateId);

    const [applications, notes, activities, emails, tasks] = await Promise.all([
      this.prisma.client.application.findMany({
        where: { candidateId },
        include: { job: { select: { title: true, referenceCode: true } }, stage: { select: { name: true } } },
      }),
      this.prisma.client.note.findMany({ where: { OR: [{ candidateId }, { entityType: 'CANDIDATE', entityId: candidateId }] } }),
      this.prisma.client.activity.findMany({ where: { OR: [{ candidateId }, { entityType: 'CANDIDATE', entityId: candidateId }] } }),
      this.prisma.client.emailMessage.findMany({ where: { OR: [{ candidateId }, { entityType: 'CANDIDATE', entityId: candidateId }] } }),
      this.prisma.client.task.findMany({ where: { candidateId } }),
    ]);

    const zip = new JSZip();
    const { resumes, ...profile } = candidate;
    const data = { profile: strip(profile as unknown as Record<string, unknown>), applications, notes, activities, emails, tasks };
    zip.file('candidate.json', JSON.stringify(data, null, 2));
    for (const resume of resumes) {
      try {
        zip.file(`resumes/${safeName(resume.fileName)}`, await this.storage.download(resume.storageKey));
      } catch (error) {
        this.logger.warn(`Candidate export ${candidateId}: could not read ${resume.storageKey}: ${(error as Error).message}`);
      }
    }
    zip.file(
      'README.txt',
      `Personal data held about ${candidate.firstName} ${candidate.lastName}, exported ${new Date().toISOString()}.\n` +
        'candidate.json: profile, contact details, work history, applications, notes, activities, emails and tasks.\nresumes/: uploaded resume files.\n',
    );
    const body = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    const key = this.storage.buildKey('data-exports', tenantId, `candidate-${candidateId}.zip`);
    await this.storage.upload({ key, body, contentType: 'application/zip' });

    const counts = {
      applications: applications.length,
      notes: notes.length,
      activities: activities.length,
      emails: emails.length,
      tasks: tasks.length,
      resumes: resumes.length,
    };
    const row = await this.prisma.client.dataExportJob.create({
      data: {
        tenantId,
        kind: 'CANDIDATE',
        subjectId: candidateId,
        status: 'READY',
        requestedById: requestContext.userId ?? null,
        storageKey: key,
        sizeBytes: body.length,
        counts,
        startedAt: new Date(),
        completedAt: new Date(),
        expiresAt: new Date(Date.now() + EXPORT_TTL_DAYS * 86_400_000),
      },
    });
    await this.audit.record({ action: 'EXPORT', entity: 'Candidate', entityId: candidateId, description: 'Exported a candidate’s personal data (access request)' });
    return { ...(await this.toItem(row)), url: await this.storage.getSignedUrl(key, 15 * 60) };
  }

  /** Sweep: delete export files past their expiry. */
  async expireOld(now = new Date()): Promise<number> {
    const due = await this.prisma.client.dataExportJob.findMany({
      where: { status: 'READY', expiresAt: { lte: now } },
      select: { id: true, storageKey: true },
    });
    for (const row of due) {
      if (row.storageKey) await this.storage.remove(row.storageKey).catch(() => undefined);
      await this.prisma.client.dataExportJob.update({ where: { id: row.id }, data: { status: 'EXPIRED', storageKey: null } });
    }
    return due.length;
  }

  private async readAll(table: (typeof EXPORT_TABLES)[number]): Promise<Record<string, unknown>[]> {
    const delegate = (this.prisma.client as unknown as Record<string, Delegate>)[table];
    if (!delegate) return [];
    const rows: Record<string, unknown>[] = [];
    let skip = 0;
    for (;;) {
      const page = await delegate.findMany({ take: PAGE, skip, orderBy: { id: 'asc' } }).catch(async () =>
        // Composite-key tables have no `id` to order by.
        delegate.findMany({ take: PAGE, skip }),
      );
      rows.push(...page.map(strip));
      if (page.length < PAGE) return rows;
      skip += PAGE;
    }
  }

  private async notifyReady(userId: string | null, workspaceName: string, total: number, expiresAt: Date): Promise<void> {
    if (!userId) return;
    const user = await this.prisma.client.user.findFirst({ where: { id: userId }, select: { email: true, firstName: true } });
    if (!user) return;
    await this.mail.enqueue({
      to: user.email,
      subject: `Your ${workspaceName} export is ready`,
      template: 'export-ready',
      context: {
        firstName: user.firstName,
        exportName: `the full export of ${workspaceName}`,
        rows: total,
        formatLabel: 'zip of CSV, JSON and files',
        expiresAt: expiresAt.toISOString().slice(0, 10),
        downloadUrl: `${process.env.APP_URL ?? 'http://localhost:3000'}/settings/data`,
      },
    });
  }

  private async toItem(row: Prisma.DataExportJobGetPayload<object>): Promise<DataExportItem> {
    return {
      id: row.id,
      kind: row.kind,
      status: row.status,
      subjectId: row.subjectId,
      sizeBytes: row.sizeBytes,
      counts: (row.counts ?? {}) as Record<string, number>,
      error: row.error,
      requestedBy: row.requestedById,
      createdAt: row.createdAt.toISOString(),
      completedAt: row.completedAt?.toISOString() ?? null,
      expiresAt: row.expiresAt?.toISOString() ?? null,
    };
  }
}

function strip(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (OMIT_COLUMNS.has(key)) continue;
    out[key] = value;
  }
  return out;
}

/** RFC 4180 CSV; nested values as JSON. A leading `=+-@` is prefixed so spreadsheets do not run it as a formula. */
export function toCsv(rows: Record<string, unknown>[]): string {
  const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  const cell = (value: unknown): string => {
    if (value === null || value === undefined) return '';
    let text = value instanceof Date ? value.toISOString() : typeof value === 'object' ? JSON.stringify(value) : String(value);
    if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return [columns.join(','), ...rows.map((row) => columns.map((column) => cell(row[column])).join(','))].join('\r\n') + '\r\n';
}

function safeName(name: string): string {
  return name.replace(/[^a-zA-Z0-9._ -]/g, '_').slice(-150) || 'file';
}

function readme(name: string, counts: Record<string, number>): string {
  const lines = Object.entries(counts)
    .filter(([, count]) => count > 0)
    .map(([table, count]) => `  ${table.padEnd(26)} ${count}`);
  return [
    `Full export of the TalentFlow workspace "${name}", ${new Date().toISOString()}.`,
    '',
    'data/<table>.jsonl  one JSON object per line, every column (ids link the tables).',
    'csv/<table>.csv     the same rows as CSV (UTF-8, comma-separated; nested values as JSON).',
    'files/              resume and attachment files, by candidate / record id.',
    '',
    'Not included: passwords, sign-in tokens, 2FA secrets and other credentials.',
    '',
    'Rows per table:',
    ...lines,
    '',
  ].join('\n');
}

function requireTenant(): string {
  const tenantId = requestContext.tenantId;
  if (!tenantId) throw new ForbiddenError('This action must run inside a workspace.');
  return tenantId;
}
