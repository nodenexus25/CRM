import { createHash } from 'node:crypto';

import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma } from '@prisma/client';
import {
  buildPaginationMeta,
  CURRENT_SYSTEMS,
  LEAD_STATUS_LABELS,
  type DemoRequest,
  type DemoRequestResponse,
  type LeadItem,
  type LeadKind,
  type LeadQuery,
  type LeadStatus,
  type Paginated,
  type UpdateLeadRequest,
} from '@talentflow/types';

import { NotFoundError, ValidationError } from '@/common/errors/domain-errors';
import { isDisposableEmail } from '@/common/utils/disposable-email';
import type { AppConfig } from '@/config/configuration';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { EmailQueueService } from '@/infra/queue/email-queue.service';

/** A second request from the same address inside this window is the same lead. */
const DUPLICATE_WINDOW_MS = 10 * 60 * 1000;

const KIND_LABELS: Record<LeadKind, string> = { DEMO: 'Demo request', SALES: 'Sales enquiry', MIGRATION: 'Migration enquiry' };
const SYSTEM_LABELS: Record<(typeof CURRENT_SYSTEMS)[number], string> = {
  spreadsheets: 'Spreadsheets / email',
  'zoho-recruit': 'Zoho Recruit',
  ceipal: 'Ceipal',
  manatal: 'Manatal',
  jobdiva: 'JobDiva',
  bullhorn: 'Bullhorn',
  other: 'Another ATS',
  none: 'Nothing yet',
};

type LeadRow = Prisma.LeadGetPayload<object>;

function toItem(row: LeadRow): LeadItem {
  return {
    id: row.id,
    kind: row.kind as LeadKind,
    status: row.status as LeadStatus,
    name: row.name,
    email: row.email,
    company: row.company,
    phone: row.phone,
    country: row.country,
    teamSize: row.teamSize,
    currentSystem: row.currentSystem,
    message: row.message,
    marketingConsent: row.marketingConsent,
    utm: (row.utm as Record<string, string> | null) ?? null,
    page: row.page,
    notes: row.notes,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Marketing-site leads (Phase 5 / Module 7). `leads` is a platform table: no
 * workspace owns a lead, so every query runs through `asSystem()`
 * (docs/SECURITY.md §3) and only the public form and the console reach it.
 */
@Injectable()
export class LeadsService {
  private readonly logger = new Logger(LeadsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: EmailQueueService,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  async request(input: DemoRequest, ip: string | undefined): Promise<DemoRequestResponse> {
    // Bots fill every field. Answer exactly as for a person so the honeypot
    // cannot be probed, but keep nothing and send nothing.
    if (input.website) {
      this.logger.warn('Demo request dropped by the honeypot');
      return { received: true };
    }
    const onboarding = this.config.get('onboarding', { infer: true });
    if (!onboarding.allowDisposableEmail && isDisposableEmail(input.email, onboarding.blockedSignupDomains)) {
      throw new ValidationError('Use your work email address', [
        { path: 'email', message: 'Use your work email address — temporary inboxes are not accepted', code: 'disposable_email' },
      ]);
    }

    const recent = await this.prisma.asSystem(() =>
      this.prisma.client.lead.findFirst({
        where: { email: input.email, createdAt: { gte: new Date(Date.now() - DUPLICATE_WINDOW_MS) } },
        select: { id: true },
      }),
    );
    if (recent) return { received: true };

    const lead = await this.prisma.asSystem(() =>
      this.prisma.client.lead.create({
        data: {
          kind: input.kind,
          name: input.name,
          email: input.email,
          company: input.company,
          phone: input.phone || null,
          country: input.country || null,
          teamSize: input.teamSize,
          currentSystem: input.currentSystem ?? null,
          message: input.message || null,
          marketingConsent: input.marketingConsent,
          utm: input.utm && Object.keys(input.utm).length ? (input.utm as Prisma.InputJsonValue) : undefined,
          page: input.page ?? null,
          ipHash: ip ? this.hashIp(ip) : null,
        },
      }),
    );

    const reference = `LEAD-${lead.id.slice(-6).toUpperCase()}`;
    const rows = [
      { label: 'Name', value: input.name },
      { label: 'Email', value: input.email },
      { label: 'Agency', value: input.company },
      { label: 'Team size', value: input.teamSize },
      ...(input.phone ? [{ label: 'Phone', value: input.phone }] : []),
      ...(input.country ? [{ label: 'Country', value: input.country }] : []),
      ...(input.currentSystem ? [{ label: 'Moving from', value: SYSTEM_LABELS[input.currentSystem] }] : []),
      ...(input.utm?.source ? [{ label: 'Source', value: [input.utm.source, input.utm.medium, input.utm.campaign].filter(Boolean).join(' / ') }] : []),
    ];
    await this.mail.enqueue({
      to: onboarding.salesEmail,
      replyTo: input.email,
      subject: `[${reference}] ${KIND_LABELS[input.kind]}: ${input.company} (${input.teamSize})`,
      template: 'support-ticket',
      context: {
        reference,
        heading: `${KIND_LABELS[input.kind]} from ${input.company}`,
        intro: `${input.name} asked from ${input.page ?? 'the website'}. Reply to this email to answer them directly.`,
        rows,
        message: input.message || null,
      },
    });
    await this.mail.enqueue({
      to: input.email,
      subject: input.kind === 'DEMO' ? 'Your TalentFlow demo request' : 'We got your message',
      template: 'support-ticket',
      context: {
        reference,
        heading: input.kind === 'DEMO' ? 'Thanks, your demo request is in' : 'Thanks, we got your message',
        intro:
          input.kind === 'DEMO'
            ? 'Someone from our team will email you within one business day to find a time. Bring a real job you are working on: we will set it up live.'
            : 'Our team reads every message and usually replies within one business day.',
        rows: [{ label: 'Reference', value: reference }, ...rows.slice(2, 4)],
        message: null,
      },
    });
    return { received: true };
  }

  async list(query: LeadQuery): Promise<Paginated<LeadItem>> {
    const where: Prisma.LeadWhereInput = {
      ...(query.status ? { status: query.status } : {}),
      ...(query.kind ? { kind: query.kind } : {}),
      ...(query.q
        ? {
            OR: [
              { email: { contains: query.q, mode: 'insensitive' } },
              { company: { contains: query.q, mode: 'insensitive' } },
              { name: { contains: query.q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const [rows, total] = await this.prisma.asSystem(() =>
      Promise.all([
        this.prisma.client.lead.findMany({
          where,
          orderBy: [{ createdAt: query.sortDir === 'asc' ? 'asc' : 'desc' }, { id: query.sortDir === 'asc' ? 'asc' : 'desc' }],
          skip: (query.page - 1) * query.pageSize,
          take: query.pageSize,
        }),
        this.prisma.client.lead.count({ where }),
      ]),
    );
    return { items: rows.map(toItem), meta: buildPaginationMeta(total, query.page, query.pageSize) };
  }

  async get(id: string): Promise<LeadItem> {
    const row = await this.prisma.asSystem(() => this.prisma.client.lead.findUnique({ where: { id } }));
    if (!row) throw new NotFoundError('Lead');
    return toItem(row);
  }

  async update(id: string, input: UpdateLeadRequest): Promise<LeadItem> {
    await this.get(id);
    const row = await this.prisma.asSystem(() =>
      this.prisma.client.lead.update({
        where: { id },
        data: {
          ...(input.status ? { status: input.status } : {}),
          ...(input.notes !== undefined ? { notes: input.notes } : {}),
        },
      }),
    );
    this.logger.log(`Lead ${id} → ${LEAD_STATUS_LABELS[row.status as LeadStatus]}`);
    return toItem(row);
  }

  /** Same IP, same day → same hash; no way back to the address. */
  private hashIp(ip: string): string {
    const day = new Date().toISOString().slice(0, 10);
    const salt = this.config.get('jwt', { infer: true }).accessSecret;
    return createHash('sha256').update(`${salt}:${day}:${ip}`).digest('hex').slice(0, 32);
  }
}
