import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma, SupportTicket } from '@prisma/client';
import {
  MIGRATION_SOURCE_LABELS,
  SUPPORT_TICKET_CATEGORY_LABELS,
  supportTicketReference,
  type CreateSupportTicketRequest,
  type MigrationSource,
  type SupportTicketItem,
} from '@talentflow/types';

import { AuditService } from '@/common/audit/audit.service';
import { ForbiddenError, NotFoundError } from '@/common/errors/domain-errors';
import { requestContext } from '@/common/request-context';
import type { AppConfig } from '@/config/configuration';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { EmailQueueService } from '@/infra/queue/email-queue.service';

type TicketWithAuthor = SupportTicket & { createdBy: { id: string; firstName: string; lastName: string } | null };

/**
 * Requests to the TalentFlow team: assisted migrations (Module 3) and the
 * "Report a problem" form (Module 8). A ticket is a tenant row the workspace
 * can list; the support inbox gets an email with every detail, and the
 * requester a confirmation carrying the reference number.
 */
@Injectable()
export class SupportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: EmailQueueService,
    private readonly audit: AuditService,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  async create(input: CreateSupportTicketRequest): Promise<SupportTicketItem> {
    const tenantId = requireTenant();
    const userId = requestContext.userId ?? null;

    const [tenant, user] = await Promise.all([
      this.prisma.client.tenant.findFirstOrThrow({ where: { id: tenantId }, select: { name: true, slug: true } }),
      userId
        ? this.prisma.client.user.findFirst({
            where: { id: userId },
            select: { email: true, firstName: true, lastName: true },
          })
        : null,
    ]);
    const contactEmail = user?.email ?? 'unknown';

    const ticket = await this.prisma.client.supportTicket.create({
      data: {
        tenantId,
        category: input.category,
        subject: input.subject,
        body: input.body,
        details: input.details as Prisma.InputJsonValue,
        contactEmail,
        createdById: userId,
      },
      include: { createdBy: { select: { id: true, firstName: true, lastName: true } } },
    });

    const reference = supportTicketReference(ticket.number);
    const categoryLabel = SUPPORT_TICKET_CATEGORY_LABELS[input.category];
    const rows = detailRows(input);
    const supportEmail = this.config.get('onboarding', { infer: true }).supportEmail;

    await this.mail.enqueue({
      to: supportEmail,
      replyTo: contactEmail,
      subject: `[${reference}] ${categoryLabel}: ${input.subject} — ${tenant.name}`,
      template: 'support-ticket',
      context: {
        reference,
        heading: `${categoryLabel} from ${tenant.name}`,
        intro: `${user ? `${user.firstName} ${user.lastName}` : 'A user'} (${contactEmail}) opened ${reference} in workspace "${tenant.slug}".`,
        rows: [{ label: 'Subject', value: input.subject }, ...rows],
        message: input.body || null,
      },
      tenantId,
    });
    await this.mail.enqueue({
      to: contactEmail,
      subject: `We got your request — ${reference}`,
      template: 'support-ticket',
      context: {
        reference,
        heading: input.category === 'MIGRATION' ? 'Your migration request is in' : 'Thanks — we got your request',
        intro:
          input.category === 'MIGRATION'
            ? 'A migration specialist will email you within one business day to plan the move: what to export, a test import, then the cut-over.'
            : 'Our team reads every request. We usually reply within one business day.',
        rows: [{ label: 'Reference', value: reference }, { label: 'Subject', value: input.subject }, ...rows],
        message: input.body || null,
        ctaUrl: `${this.config.get('appUrl', { infer: true })}/support`,
        ctaLabel: 'View your requests',
      },
      tenantId,
    });

    await this.audit.record({
      action: 'CREATE',
      entity: 'SupportTicket',
      entityId: ticket.id,
      description: `Opened ${reference} (${categoryLabel})`,
    });

    return toItem(ticket);
  }

  async list(): Promise<SupportTicketItem[]> {
    requireTenant();
    const tickets = await this.prisma.client.supportTicket.findMany({
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: { createdBy: { select: { id: true, firstName: true, lastName: true } } },
    });
    return tickets.map(toItem);
  }

  async get(id: string): Promise<SupportTicketItem> {
    requireTenant();
    const ticket = await this.prisma.client.supportTicket.findFirst({
      where: { id },
      include: { createdBy: { select: { id: true, firstName: true, lastName: true } } },
    });
    if (!ticket) throw new NotFoundError('Support request', id);
    return toItem(ticket);
  }
}

function detailRows(input: CreateSupportTicketRequest): { label: string; value: string }[] {
  if (input.category === 'MIGRATION') {
    const details = input.details;
    const source =
      details.source === 'OTHER'
        ? (details.otherSource ?? 'Other')
        : MIGRATION_SOURCE_LABELS[details.source as MigrationSource];
    return [
      { label: 'Moving from', value: source },
      { label: 'Candidates (approx.)', value: details.approxCandidates.toLocaleString('en-IN') },
      { label: 'Clients (approx.)', value: details.approxClients.toLocaleString('en-IN') },
      { label: 'Jobs (approx.)', value: details.approxJobs.toLocaleString('en-IN') },
      { label: 'Resumes / attachments', value: details.includesResumes ? 'Yes' : 'No' },
      ...(details.preferredStart ? [{ label: 'Preferred start', value: details.preferredStart }] : []),
    ];
  }
  const details = input.details;
  return [
    ...(details.pageUrl ? [{ label: 'Page', value: details.pageUrl }] : []),
    ...(details.userAgent ? [{ label: 'Browser', value: details.userAgent }] : []),
    ...(details.appVersion ? [{ label: 'App version', value: details.appVersion }] : []),
    ...(details.requestId ? [{ label: 'Request id', value: details.requestId }] : []),
  ];
}

function toItem(ticket: TicketWithAuthor): SupportTicketItem {
  return {
    id: ticket.id,
    reference: supportTicketReference(ticket.number),
    category: ticket.category,
    status: ticket.status,
    subject: ticket.subject,
    body: ticket.body,
    details: (ticket.details ?? {}) as Record<string, unknown>,
    contactEmail: ticket.contactEmail,
    createdBy: ticket.createdBy
      ? { id: ticket.createdBy.id, name: `${ticket.createdBy.firstName} ${ticket.createdBy.lastName}`.trim() }
      : null,
    createdAt: ticket.createdAt.toISOString(),
    updatedAt: ticket.updatedAt.toISOString(),
    resolvedAt: ticket.resolvedAt?.toISOString() ?? null,
  };
}

function requireTenant(): string {
  const tenantId = requestContext.tenantId;
  if (!tenantId) throw new ForbiddenError('This action must run inside a workspace.');
  return tenantId;
}
