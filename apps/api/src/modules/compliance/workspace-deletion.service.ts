import { createHash } from 'node:crypto';

import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import type { DeletionCertificateView, WorkspaceDeletionRequest, WorkspaceDeletionStatus } from '@talentflow/types';

import { AuditService } from '@/common/audit/audit.service';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '@/common/errors/domain-errors';
import { requestContext } from '@/common/request-context';
import type { AppConfig } from '@/config/configuration';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { EmailQueueService } from '@/infra/queue/email-queue.service';
import { StorageService } from '@/infra/storage/storage.service';
import { PasswordService } from '@/modules/auth/password.service';

const DAY_MS = 86_400_000;
/** Every prefix that holds a tenant's files, except `invoices` (kept for tax law). */
const PURGED_PREFIXES = ['resumes', 'imports', 'submissions', 'exports', 'report-deliveries', 'data-exports', 'attachments'];
/** Rows counted for the certificate (the cascade removes the rest with them). */
const COUNTED: Array<[label: string, model: string]> = [
  ['users', 'user'],
  ['candidates', 'candidate'],
  ['clients', 'client'],
  ['contacts', 'clientContact'],
  ['jobs', 'job'],
  ['applications', 'application'],
  ['placements', 'placement'],
  ['notes', 'note'],
  ['activities', 'activity'],
  ['emails', 'emailMessage'],
  ['attachments', 'attachment'],
  ['resumes', 'candidateResume'],
  ['auditEntries', 'auditLog'],
];

interface DueDeletion {
  tenantId: string;
  requestId: string | null;
  requestedAt: Date;
  requestedBy: string;
}

/**
 * Self-service workspace deletion: an admin asks (password + typed name), the
 * workspace keeps working through a cooling-off period in which any admin can
 * cancel, then the daily compliance sweep deletes every row and file, keeps tax
 * invoices in the platform's retained-invoice table, and issues a deletion
 * certificate anyone can verify by number.
 */
@Injectable()
export class WorkspaceDeletionService {
  private readonly logger = new Logger(WorkspaceDeletionService.name);
  private readonly coolingDays: number;
  private readonly invoiceRetentionYears: number;
  private readonly appUrl: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly mail: EmailQueueService,
    private readonly audit: AuditService,
    private readonly passwords: PasswordService,
    config: ConfigService<AppConfig, true>,
  ) {
    const security = config.get('security', { infer: true });
    this.coolingDays = security.deletionCoolingDays;
    this.invoiceRetentionYears = security.invoiceRetentionYears;
    this.appUrl = config.get('appUrl', { infer: true });
  }

  async status(): Promise<WorkspaceDeletionStatus> {
    const pending = await this.pending();
    return {
      pending: pending
        ? {
            id: pending.id,
            requestedBy: pending.requestedByEmail,
            scheduledFor: pending.scheduledFor.toISOString(),
            createdAt: pending.createdAt.toISOString(),
          }
        : null,
      coolingDays: this.coolingDays,
    };
  }

  async request(input: WorkspaceDeletionRequest): Promise<WorkspaceDeletionStatus> {
    const tenantId = requestContext.tenantId;
    const userId = requestContext.userId;
    if (!tenantId || !userId) throw new ForbiddenError();
    if (requestContext.get()?.isImpersonating) throw new ForbiddenError('Support staff cannot delete a customer workspace.');

    const [tenant, user] = await Promise.all([
      this.prisma.client.tenant.findFirstOrThrow({ where: { id: tenantId }, select: { name: true, isPlatform: true } }),
      this.prisma.client.user.findFirstOrThrow({ where: { id: userId }, select: { email: true, passwordHash: true } }),
    ]);
    if (tenant.isPlatform) throw new ForbiddenError('The platform workspace cannot be deleted.');
    if (input.confirmName.trim() !== tenant.name.trim()) {
      throw new ValidationError('Type the workspace name exactly to confirm', [
        { path: 'confirmName', message: `Type “${tenant.name}” to confirm`, code: 'mismatch' },
      ]);
    }
    if (!user.passwordHash || !(await this.passwords.verify(user.passwordHash, input.password))) {
      throw new ValidationError('That password is not right', [{ path: 'password', message: 'That password is not right', code: 'invalid' }]);
    }
    if (await this.pending()) throw new ConflictError('Deletion is already scheduled for this workspace.');

    const scheduledFor = new Date(Date.now() + this.coolingDays * DAY_MS);
    await this.prisma.client.tenantDeletionRequest.create({
      data: { tenantId, requestedById: userId, requestedByEmail: user.email, reason: input.reason ?? null, scheduledFor },
    });
    await this.audit.record({
      action: 'DELETE',
      entity: 'Tenant',
      entityId: tenantId,
      description: `Scheduled the workspace for deletion on ${day(scheduledFor)}`,
    });
    await this.notifyAdmins(tenantId, tenant.name, {
      heading: 'Your workspace is scheduled for deletion',
      body: `${user.email} asked to delete the workspace ${tenant.name}. Everything in it — candidates, jobs, files and settings — will be permanently deleted on ${day(scheduledFor)}. Any admin can cancel until then. Download a full export first if you need one.`,
      ctaLabel: 'Review or cancel',
      ctaUrl: `${this.appUrl}/settings/data`,
    });
    return this.status();
  }

  async cancel(): Promise<WorkspaceDeletionStatus> {
    const tenantId = requestContext.tenantId;
    if (!tenantId) throw new ForbiddenError();
    const pending = await this.pending();
    if (!pending) throw new NotFoundError('Scheduled deletion');
    await this.prisma.client.tenantDeletionRequest.update({
      where: { id: pending.id },
      data: { canceledAt: new Date(), canceledById: requestContext.userId ?? null },
    });
    await this.audit.record({ action: 'RESTORE', entity: 'Tenant', entityId: tenantId, description: 'Canceled the scheduled workspace deletion' });
    const tenant = await this.prisma.client.tenant.findFirstOrThrow({ where: { id: tenantId }, select: { name: true } });
    await this.notifyAdmins(tenantId, tenant.name, {
      heading: 'Workspace deletion canceled',
      body: `The scheduled deletion of ${tenant.name} was canceled. Nothing was deleted.`,
      ctaLabel: 'Open workspace',
      ctaUrl: this.appUrl,
    });
    return this.status();
  }

  /** Public verification of a certificate by number. */
  async certificate(number: string): Promise<DeletionCertificateView> {
    const row = await this.prisma.asSystem(() => this.prisma.client.deletionCertificate.findUnique({ where: { number } }));
    if (!row) throw new NotFoundError('Deletion certificate', number);
    return toView(row);
  }

  /** Sweep: run every deletion whose date has come. Called from the compliance worker (no tenant context). */
  async executeDue(now = new Date()): Promise<string[]> {
    const due = await this.prisma.asSystem(async (): Promise<DueDeletion[]> => {
      const requests = await this.prisma.client.tenantDeletionRequest.findMany({
        where: { scheduledFor: { lte: now }, canceledAt: null, executedAt: null },
        orderBy: { scheduledFor: 'asc' },
      });
      // Long-suspended unpaid workspaces (billing lifecycle sets the date after its notice period).
      const unpaid = await this.prisma.client.tenant.findMany({
        where: { deletionScheduledAt: { lte: now }, status: 'SUSPENDED', isPlatform: false },
        select: { id: true, suspendedAt: true, deletionScheduledAt: true },
      });
      const list: DueDeletion[] = requests.map((r) => ({
        tenantId: r.tenantId,
        requestId: r.id,
        requestedAt: r.createdAt,
        requestedBy: r.requestedByEmail,
      }));
      for (const tenant of unpaid) {
        if (list.some((item) => item.tenantId === tenant.id)) continue;
        list.push({
          tenantId: tenant.id,
          requestId: null,
          requestedAt: tenant.suspendedAt ?? tenant.deletionScheduledAt ?? now,
          requestedBy: 'billing: suspended for non-payment',
        });
      }
      return list;
    });

    const done: string[] = [];
    for (const item of due) {
      try {
        const certificate = await this.execute(item);
        done.push(certificate.number);
      } catch (error) {
        this.logger.error(`Workspace deletion of ${item.tenantId} failed: ${(error as Error).message}`, (error as Error).stack);
      }
    }
    return done;
  }

  /** Delete one workspace now. Exposed for the sweep and the tests. */
  async execute(item: DueDeletion): Promise<DeletionCertificateView> {
    const { tenantId } = item;
    return this.prisma.asSystem(async () => {
      const tenant = await this.prisma.client.tenant.findUnique({ where: { id: tenantId }, select: { id: true, name: true, slug: true, isPlatform: true } });
      if (!tenant) throw new NotFoundError('Workspace', tenantId);
      if (tenant.isPlatform) throw new ForbiddenError('The platform workspace cannot be deleted.');

      // Who to tell, captured before the rows go.
      const admins = await this.adminEmails(tenantId);

      const counts: Record<string, number> = {};
      for (const [label, model] of COUNTED) {
        const delegate = (this.prisma.client as unknown as Record<string, { count(args: object): Promise<number> }>)[model];
        counts[label] = delegate ? await delegate.count({ where: { tenantId } }) : 0;
      }

      // Tax invoices outlive the workspace (GST: 8 years from the financial year).
      const invoices = await this.prisma.client.invoice.findMany({ where: { tenantId, status: { not: 'DRAFT' } } });
      for (const invoice of invoices) {
        const retainUntil = new Date(invoice.issuedAt);
        retainUntil.setUTCFullYear(retainUntil.getUTCFullYear() + this.invoiceRetentionYears);
        await this.prisma.client.retainedInvoice.upsert({
          where: { originalId: invoice.id },
          update: {},
          create: {
            originalId: invoice.id,
            number: invoice.number,
            tenantId,
            issuedAt: invoice.issuedAt,
            data: { ...invoice, tenantName: tenant.name, tenantSlug: tenant.slug } as unknown as Prisma.InputJsonValue,
            pdfKey: invoice.pdfKey,
            retainUntil,
          },
        });
      }

      await this.prisma.client.$transaction(
        async (tx) => {
          // Applications and stage history point at pipeline stages with RESTRICT;
          // remove them first so the tenant cascade can take the stages.
          await tx.stageHistory.deleteMany({ where: { tenantId } });
          await tx.application.deleteMany({ where: { tenantId } });
          await tx.tenant.delete({ where: { id: tenantId } });
        },
        { timeout: 120_000 },
      );

      let files = 0;
      for (const prefix of PURGED_PREFIXES) {
        try {
          files += await this.storage.removePrefix(`${prefix}/${tenantId}/`);
        } catch (error) {
          this.logger.warn(`Deletion of ${tenantId}: could not purge ${prefix}/: ${(error as Error).message}`);
        }
      }
      counts.files = files;

      const retained = {
        invoices: invoices.length,
        reason: `Tax invoices are kept for ${this.invoiceRetentionYears} years as the law requires, then deleted.`,
      };
      const executedAt = new Date();
      const number = await this.nextCertificateNumber(executedAt);
      const document = {
        number,
        tenantId,
        tenantName: tenant.name,
        tenantSlug: tenant.slug,
        requestedAt: item.requestedAt.toISOString(),
        requestedBy: item.requestedBy,
        executedAt: executedAt.toISOString(),
        counts,
        retained,
      };
      const sha256 = createHash('sha256').update(JSON.stringify(document)).digest('hex');
      const row = await this.prisma.client.deletionCertificate.create({
        data: {
          number,
          tenantId,
          tenantName: tenant.name,
          tenantSlug: tenant.slug,
          requestedAt: item.requestedAt,
          requestedBy: item.requestedBy,
          executedAt,
          counts,
          retained,
          sha256,
        },
      });
      // The request row went with the tenant (cascade); the certificate is the record now.

      const recipients = [...new Set([...admins.map((a) => a.email), ...(item.requestedBy.includes('@') ? [item.requestedBy] : [])])];
      for (const to of recipients) {
        await this.mail.enqueue({
          to,
          subject: `${tenant.name} has been deleted — certificate ${number}`,
          template: 'account-notice',
          context: {
            firstName: admins.find((a) => a.email === to)?.firstName ?? 'there',
            workspaceName: tenant.name,
            heading: 'Your workspace has been deleted',
            body: `Every record and file in ${tenant.name} was permanently deleted on ${day(executedAt)}. Deletion certificate ${number} (SHA-256 ${sha256.slice(0, 16)}…) can be verified at any time. Tax invoices are kept for ${this.invoiceRetentionYears} years as the law requires.`,
            ctaLabel: 'Verify the certificate',
            ctaUrl: `${this.appUrl}/deletion-certificates/${number}`,
          },
        });
      }
      this.logger.log(`Deleted workspace ${tenant.slug} (${tenantId}); certificate ${number}`);
      return toView(row);
    });
  }

  private pending() {
    return this.prisma.client.tenantDeletionRequest.findFirst({
      where: { canceledAt: null, executedAt: null },
      orderBy: { createdAt: 'desc' },
    });
  }

  private async adminEmails(tenantId: string): Promise<Array<{ email: string; firstName: string }>> {
    return this.prisma.client.user.findMany({
      where: {
        tenantId,
        status: 'ACTIVE',
        deletedAt: null,
        userRoles: { some: { role: { rolePermissions: { some: { permission: { key: 'tenant:delete' } } } } } },
      },
      select: { email: true, firstName: true },
    });
  }

  private async notifyAdmins(tenantId: string, workspaceName: string, notice: { heading: string; body: string; ctaLabel: string; ctaUrl: string }) {
    const admins = await this.prisma.asSystem(() => this.adminEmails(tenantId));
    for (const admin of admins) {
      await this.mail.enqueue({
        to: admin.email,
        subject: notice.heading,
        template: 'account-notice',
        tenantId,
        context: { firstName: admin.firstName, workspaceName, ...notice },
      });
    }
  }

  private async nextCertificateNumber(at: Date): Promise<string> {
    const year = at.getUTCFullYear();
    const prefix = `DC-${year}-`;
    const count = await this.prisma.client.deletionCertificate.count({ where: { number: { startsWith: prefix } } });
    return `${prefix}${String(count + 1).padStart(6, '0')}`;
  }
}

function toView(row: Prisma.DeletionCertificateGetPayload<object>): DeletionCertificateView {
  return {
    number: row.number,
    tenantName: row.tenantName,
    tenantSlug: row.tenantSlug,
    requestedAt: row.requestedAt.toISOString(),
    requestedBy: row.requestedBy,
    executedAt: row.executedAt.toISOString(),
    counts: row.counts as Record<string, number>,
    retained: row.retained as Record<string, unknown>,
    sha256: row.sha256,
  };
}

function day(date: Date): string {
  return date.toISOString().slice(0, 10);
}
