import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma, SupportTicketStatus } from '@prisma/client';
import {
  ACTIVE_SUPPORT_TICKET_STATUSES,
  buildPaginationMeta,
  SUPPORT_TICKET_STATUS_LABELS,
  type AdminSupportReplyRequest,
  type AdminSupportTicketDetail,
  type AdminSupportTicketItem,
  type AdminSupportTicketQuery,
  type Paginated,
  type UpdateSupportTicketRequest,
} from '@talentflow/types';

import { AuditService } from '@/common/audit/audit.service';
import { NotFoundError, ValidationError } from '@/common/errors/domain-errors';
import { requestContext } from '@/common/request-context';
import type { AppConfig } from '@/config/configuration';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { EmailQueueService } from '@/infra/queue/email-queue.service';

import { toItem, toMessage, type TicketWithAuthor } from './support.service';

type AdminTicketRow = TicketWithAuthor & {
  tenant: { id: string; name: string; slug: string };
  _count: { messages: number };
};

const ADMIN_INCLUDE = {
  createdBy: { select: { id: true, firstName: true, lastName: true } },
  tenant: { select: { id: true, name: true, slug: true } },
  _count: { select: { messages: true } },
} as const;

/**
 * Console → Support (Phase 5 / Module 8): TalentFlow staff work every
 * workspace's tickets. Tickets are tenant rows, so every read and write runs
 * through `asSystem()` (SECURITY.md §3) behind `SuperAdminGuard`. A reply is
 * emailed to the requester and shown in their thread; an internal note is
 * neither. Each action is audited into the ticket's own workspace log.
 */
@Injectable()
export class SupportAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: EmailQueueService,
    private readonly audit: AuditService,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  async list(query: AdminSupportTicketQuery): Promise<Paginated<AdminSupportTicketItem>> {
    const where: Prisma.SupportTicketWhereInput = {
      ...(query.status ? { status: query.status } : {}),
      ...(!query.status && query.state === 'active' ? { status: { in: [...ACTIVE_SUPPORT_TICKET_STATUSES] } } : {}),
      ...(!query.status && query.state === 'closed' ? { status: { in: ['RESOLVED', 'CLOSED'] } } : {}),
      ...(query.category ? { category: query.category } : {}),
      ...(query.tenantId ? { tenantId: query.tenantId } : {}),
      ...(query.q ? searchWhere(query.q) : {}),
    };
    const direction = query.sortDir === 'asc' ? 'asc' : 'desc';
    const [rows, total] = await this.prisma.asSystem(() =>
      Promise.all([
        this.prisma.client.supportTicket.findMany({
          where,
          include: ADMIN_INCLUDE,
          orderBy: [{ updatedAt: direction }, { id: direction }],
          skip: (query.page - 1) * query.pageSize,
          take: query.pageSize,
        }),
        this.prisma.client.supportTicket.count({ where }),
      ]),
    );
    return { items: rows.map(toAdminItem), meta: buildPaginationMeta(total, query.page, query.pageSize) };
  }

  async get(id: string): Promise<AdminSupportTicketDetail> {
    const row = await this.prisma.asSystem(() =>
      this.prisma.client.supportTicket.findUnique({
        where: { id },
        include: { ...ADMIN_INCLUDE, messages: { orderBy: { createdAt: 'asc' } } },
      }),
    );
    if (!row) throw new NotFoundError('Support request', id);
    return { ...toAdminItem(row), messages: row.messages.map(toMessage) };
  }

  /**
   * A staff reply or internal note. A reply moves the ticket to "waiting on
   * you" unless another status is given, and emails the requester the text
   * with a link to the thread. Notes change nothing the customer can see.
   */
  async reply(id: string, input: AdminSupportReplyRequest): Promise<AdminSupportTicketDetail> {
    const ticket = await this.get(id);
    if (ticket.status === 'CLOSED' && !input.internal) {
      throw new ValidationError('This request is closed. Reopen it before replying.');
    }
    const staff = await this.staff();
    const now = new Date();
    const status: SupportTicketStatus | undefined = input.internal ? input.status : (input.status ?? 'WAITING_ON_CUSTOMER');

    await this.prisma.asSystem(() =>
      this.prisma.client.$transaction([
        this.prisma.client.supportTicketMessage.create({
          data: {
            tenantId: ticket.tenant.id,
            ticketId: id,
            authorType: 'STAFF',
            authorUserId: staff.id,
            authorName: staff.displayName,
            body: input.body,
            internal: input.internal,
          },
        }),
        this.prisma.client.supportTicket.update({
          where: { id },
          data: {
            ...(input.internal ? {} : { lastStaffMessageAt: now }),
            ...(status ? statusData(status, now) : {}),
          },
        }),
      ]),
    );

    if (!input.internal) {
      const finalStatus = status ?? ticket.status;
      await this.mail.enqueue({
        to: ticket.contactEmail,
        replyTo: this.config.get('onboarding', { infer: true }).supportEmail,
        subject: `Re: [${ticket.reference}] ${ticket.subject}`,
        template: 'support-ticket',
        context: {
          reference: ticket.reference,
          heading: `${staff.firstName} from the TalentFlow team replied`,
          intro: `About your request “${ticket.subject}”. Status: ${SUPPORT_TICKET_STATUS_LABELS[finalStatus]}.`,
          rows: [],
          message: input.body,
          ctaUrl: this.threadUrl(id),
          ctaLabel: 'View the conversation',
        },
        tenantId: ticket.tenant.id,
      });
    }
    await this.record(ticket, input.internal ? `Staff note on ${ticket.reference}` : `Staff replied on ${ticket.reference}`);
    return this.get(id);
  }

  /** Status only. Resolving emails the requester; other changes are silent. */
  async update(id: string, input: UpdateSupportTicketRequest): Promise<AdminSupportTicketDetail> {
    const ticket = await this.get(id);
    if (ticket.status === input.status) return ticket;
    const now = new Date();
    await this.prisma.asSystem(() =>
      this.prisma.client.supportTicket.update({ where: { id }, data: statusData(input.status, now) }),
    );
    if (input.status === 'RESOLVED') {
      await this.mail.enqueue({
        to: ticket.contactEmail,
        replyTo: this.config.get('onboarding', { infer: true }).supportEmail,
        subject: `Resolved: [${ticket.reference}] ${ticket.subject}`,
        template: 'support-ticket',
        context: {
          reference: ticket.reference,
          heading: 'We marked your request as resolved',
          intro: `If “${ticket.subject}” is not sorted after all, reply to this email or in the app and it reopens.`,
          rows: [],
          message: null,
          ctaUrl: this.threadUrl(id),
          ctaLabel: 'View the conversation',
        },
        tenantId: ticket.tenant.id,
      });
    }
    await this.record(
      ticket,
      `${ticket.reference}: ${SUPPORT_TICKET_STATUS_LABELS[ticket.status]} → ${SUPPORT_TICKET_STATUS_LABELS[input.status]}`,
    );
    return this.get(id);
  }

  private threadUrl(id: string): string {
    return `${this.config.get('appUrl', { infer: true })}/support?ticket=${encodeURIComponent(id)}`;
  }

  private async staff(): Promise<{ id: string | null; firstName: string; displayName: string; email: string | null }> {
    const userId = requestContext.userId ?? null;
    const user = userId
      ? await this.prisma.asSystem(() =>
          this.prisma.client.user.findUnique({ where: { id: userId }, select: { firstName: true, email: true } }),
        )
      : null;
    const firstName = user?.firstName || 'Support';
    return { id: userId, firstName, displayName: `${firstName} (TalentFlow support)`, email: user?.email ?? null };
  }

  private async record(ticket: AdminSupportTicketItem, description: string): Promise<void> {
    const staff = await this.staff();
    await this.audit.record({
      action: 'UPDATE',
      entity: 'SupportTicket',
      entityId: ticket.id,
      description,
      tenantId: ticket.tenant.id,
      actorId: staff.id,
      actorEmail: staff.email,
    });
  }
}

function statusData(status: SupportTicketStatus, now: Date): Prisma.SupportTicketUpdateInput {
  const done = status === 'RESOLVED' || status === 'CLOSED';
  return { status, resolvedAt: done ? now : null };
}

/** `TF-000042` or `42` finds the ticket by number; anything else matches subject, email or workspace. */
function searchWhere(q: string): Prisma.SupportTicketWhereInput {
  const number = /^(?:tf-?)?0*(\d{1,9})$/i.exec(q.trim());
  return {
    OR: [
      ...(number ? [{ number: Number(number[1]) }] : []),
      { subject: { contains: q, mode: 'insensitive' } },
      { contactEmail: { contains: q, mode: 'insensitive' } },
      { tenant: { name: { contains: q, mode: 'insensitive' } } },
    ],
  };
}

function toAdminItem(row: AdminTicketRow): AdminSupportTicketItem {
  const lastCustomer = row.lastCustomerMessageAt?.getTime() ?? row.createdAt.getTime();
  const lastStaff = row.lastStaffMessageAt?.getTime() ?? 0;
  return {
    ...toItem(row),
    tenant: row.tenant,
    messageCount: row._count.messages,
    awaitingStaff: ACTIVE_SUPPORT_TICKET_STATUSES.includes(row.status) && row.status !== 'WAITING_ON_CUSTOMER' && lastCustomer >= lastStaff,
  };
}
