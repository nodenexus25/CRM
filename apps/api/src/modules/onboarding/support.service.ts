import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma, SupportTicket, SupportTicketMessage } from '@prisma/client';
import {
  MIGRATION_SOURCE_LABELS,
  SUPPORT_TICKET_CATEGORY_LABELS,
  SUPPORT_TICKET_STATUS_LABELS,
  supportTicketReference,
  type CreateSupportTicketRequest,
  type MigrationSource,
  type ReplySupportTicketRequest,
  type SupportMessageAuthorType,
  type SupportTicketDetail,
  type SupportTicketItem,
  type SupportTicketMessageItem,
} from '@talentflow/types';

import { AuditService } from '@/common/audit/audit.service';
import { ConflictError, ForbiddenError, NotFoundError } from '@/common/errors/domain-errors';
import { requestContext } from '@/common/request-context';
import type { AppConfig } from '@/config/configuration';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { EmailQueueService } from '@/infra/queue/email-queue.service';

export type TicketWithAuthor = SupportTicket & { createdBy: { id: string; firstName: string; lastName: string } | null };

const AUTHOR = { createdBy: { select: { id: true, firstName: true, lastName: true } } } as const;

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
        lastCustomerMessageAt: new Date(),
      },
      include: AUTHOR,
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

  /** The ticket and its conversation; staff-only notes are never included. */
  async get(id: string): Promise<SupportTicketDetail> {
    requireTenant();
    const ticket = await this.prisma.client.supportTicket.findFirst({
      where: { id },
      include: { ...AUTHOR, messages: { where: { internal: false }, orderBy: { createdAt: 'asc' } } },
    });
    if (!ticket) throw new NotFoundError('Support request', id);
    return { ...toItem(ticket), messages: ticket.messages.map(toMessage) };
  }

  /**
   * A reply from the workspace. It reopens a ticket that was waiting on the
   * customer or resolved, and goes to the support inbox with the reference in
   * the subject so it threads with the original email. A closed ticket takes
   * no more replies: open a new request instead.
   */
  async reply(id: string, input: ReplySupportTicketRequest): Promise<SupportTicketDetail> {
    const tenantId = requireTenant();
    const userId = requestContext.userId ?? null;
    const ticket = await this.prisma.client.supportTicket.findFirst({ where: { id }, include: { tenant: { select: { name: true } } } });
    if (!ticket) throw new NotFoundError('Support request', id);
    if (ticket.status === 'CLOSED') {
      throw new ConflictError('This request is closed. Open a new one from Help → Contact support.');
    }
    const user = userId
      ? await this.prisma.client.user.findFirst({ where: { id: userId }, select: { email: true, firstName: true, lastName: true } })
      : null;
    const authorName = user ? `${user.firstName} ${user.lastName}`.trim() : 'Customer';
    const now = new Date();

    await this.prisma.client.$transaction([
      this.prisma.client.supportTicketMessage.create({
        data: { tenantId, ticketId: id, authorType: 'CUSTOMER', authorUserId: userId, authorName, body: input.body },
      }),
      this.prisma.client.supportTicket.update({
        where: { id },
        data: {
          lastCustomerMessageAt: now,
          ...(ticket.status === 'WAITING_ON_CUSTOMER' || ticket.status === 'RESOLVED' ? { status: 'OPEN', resolvedAt: null } : {}),
        },
      }),
    ]);

    const reference = supportTicketReference(ticket.number);
    await this.mail.enqueue({
      to: this.config.get('onboarding', { infer: true }).supportEmail,
      replyTo: user?.email ?? ticket.contactEmail,
      subject: `Re: [${reference}] ${ticket.subject} — ${ticket.tenant.name}`,
      template: 'support-ticket',
      context: {
        reference,
        heading: `New reply from ${ticket.tenant.name}`,
        intro: `${authorName} (${user?.email ?? ticket.contactEmail}) replied on ${reference}.`,
        rows: [
          { label: 'Subject', value: ticket.subject },
          { label: 'Status', value: SUPPORT_TICKET_STATUS_LABELS[ticket.status === 'WAITING_ON_CUSTOMER' || ticket.status === 'RESOLVED' ? 'OPEN' : ticket.status] },
        ],
        message: input.body,
      },
      tenantId,
    });
    await this.audit.record({ action: 'UPDATE', entity: 'SupportTicket', entityId: id, description: `Replied on ${reference}` });
    return this.get(id);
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
    ...(details.lastError ? [{ label: 'Last error', value: details.lastError }] : []),
    ...(details.errorDigest ? [{ label: 'Error digest', value: details.errorDigest }] : []),
  ];
}

export function toItem(ticket: TicketWithAuthor): SupportTicketItem {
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
    lastCustomerMessageAt: ticket.lastCustomerMessageAt?.toISOString() ?? null,
    lastStaffMessageAt: ticket.lastStaffMessageAt?.toISOString() ?? null,
  };
}

export function toMessage(message: SupportTicketMessage): SupportTicketMessageItem {
  return {
    id: message.id,
    authorType: message.authorType as SupportMessageAuthorType,
    authorName: message.authorName,
    body: message.body,
    internal: message.internal,
    createdAt: message.createdAt.toISOString(),
  };
}

function requireTenant(): string {
  const tenantId = requestContext.tenantId;
  if (!tenantId) throw new ForbiddenError('This action must run inside a workspace.');
  return tenantId;
}
