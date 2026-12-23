import { randomBytes } from 'node:crypto';

import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { PortalAccessToken } from '@prisma/client';
import {
  PORTAL_DEFAULT_DAYS,
  PORTAL_SELF_SERVE_HOURS,
  PORTAL_TOKEN_PREFIX,
  type CreatePortalAccessRequest,
  type CreatedPortalAccess,
  type PortalAccessView,
  type PortalKind,
} from '@talentflow/types';

import { AuditService } from '@/common/audit/audit.service';
import type { AuthenticatedUser } from '@/common/auth/principal';
import { ConflictError, ForbiddenError, NotFoundError, UnauthorizedError, ValidationError } from '@/common/errors/domain-errors';
import { requestContext } from '@/common/request-context';
import type { AppConfig } from '@/config/configuration';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { EmailQueueService } from '@/infra/queue/email-queue.service';
import { hashOpaqueToken } from '@/modules/auth/token-hash.util';
import { normalizeEmail } from '@/modules/candidates/candidate-search';
import { CareersService } from '@/modules/careers/careers.service';
import { EntitlementService } from '@/modules/entitlements/entitlement.service';

const DAY_MS = 86_400_000;
const MAX_ACTIVE_LINKS = 20;
const SELF_SERVE_PER_DAY = 3;
const LAST_USED_RESOLUTION_MS = 60_000;

/** Who a portal token speaks for, once it has been checked. */
export interface PortalPrincipal {
  tokenId: string;
  tenantId: string;
  kind: PortalKind;
  email: string;
  expiresAt: Date;
  candidateId: string | null;
  clientContactId: string | null;
  clientId: string | null;
}

export function generatePortalToken(): string {
  return `${PORTAL_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
}

type AccessRow = PortalAccessToken & {
  candidate: { firstName: string; lastName: string } | null;
  clientContact: { firstName: string; lastName: string } | null;
  createdBy: { id: string; firstName: string; lastName: string } | null;
};

const ACCESS_INCLUDE = {
  candidate: { select: { firstName: true, lastName: true } },
  clientContact: { select: { firstName: true, lastName: true } },
  createdBy: { select: { id: true, firstName: true, lastName: true } },
} as const;

function toView(row: AccessRow): PortalAccessView {
  const person = row.candidate ?? row.clientContact;
  return {
    id: row.id,
    kind: row.kind as PortalKind,
    email: row.email,
    candidateId: row.candidateId,
    clientContactId: row.clientContactId,
    name: person ? `${person.firstName} ${person.lastName}`.trim() : row.email,
    origin: row.origin === 'SELF_SERVE' ? 'SELF_SERVE' : 'INVITE',
    expiresAt: row.expiresAt.toISOString(),
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    createdBy: row.createdBy ? { id: row.createdBy.id, fullName: `${row.createdBy.firstName} ${row.createdBy.lastName}`.trim() } : null,
  };
}

/**
 * Magic-link access to the candidate and client portals (Phase 6 / Module 6):
 * issuing links (recruiters, or a candidate asking on the careers page),
 * listing and revoking them, and checking a presented token.
 *
 * A token is `tfp_` + 32 random bytes. Only its SHA-256 is stored, so a
 * database leak yields no working link. Links expire (7, 30 or 90 days; 24
 * hours when self-served) and can be revoked at any time.
 */
@Injectable()
export class PortalAccessService {
  private readonly logger = new Logger(PortalAccessService.name);
  private readonly appUrl: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: EmailQueueService,
    private readonly entitlements: EntitlementService,
    private readonly careers: CareersService,
    private readonly audit: AuditService,
    config: ConfigService<AppConfig, true>,
  ) {
    this.appUrl = config.get('appUrl', { infer: true });
  }

  // ---------------------------------------------------------------------------
  // Recruiters
  // ---------------------------------------------------------------------------

  async createForCandidate(user: AuthenticatedUser, candidateId: string, input: CreatePortalAccessRequest): Promise<CreatedPortalAccess> {
    const candidate = await this.prisma.client.candidate.findFirst({
      where: { id: candidateId, deletedAt: null, status: { not: 'ERASED' } },
      select: { id: true, firstName: true, email: true },
    });
    if (!candidate) throw new NotFoundError('Candidate', candidateId);
    if (!candidate.email) throw new ValidationError('Add an email address to this candidate before giving them portal access.');

    return this.issue(user, {
      kind: 'CANDIDATE',
      email: candidate.email,
      firstName: candidate.firstName,
      candidateId: candidate.id,
      days: input.expiresInDays ?? PORTAL_DEFAULT_DAYS.CANDIDATE,
      send: input.send,
    });
  }

  async createForContact(user: AuthenticatedUser, clientId: string, contactId: string, input: CreatePortalAccessRequest): Promise<CreatedPortalAccess> {
    await this.entitlements.assertFeature(user.tenantId, 'clientPortal');
    const contact = await this.prisma.client.clientContact.findFirst({
      where: { id: contactId, clientId, deletedAt: null, client: { deletedAt: null } },
      select: { id: true, firstName: true, email: true, clientId: true },
    });
    if (!contact) throw new NotFoundError('Client contact', contactId);
    if (!contact.email) throw new ValidationError('Add an email address to this contact before inviting them to the client portal.');

    return this.issue(user, {
      kind: 'CLIENT',
      email: contact.email,
      firstName: contact.firstName,
      clientContactId: contact.id,
      clientId: contact.clientId,
      days: input.expiresInDays ?? PORTAL_DEFAULT_DAYS.CLIENT,
      send: input.send,
    });
  }

  async listForCandidate(candidateId: string): Promise<PortalAccessView[]> {
    const rows = await this.prisma.client.portalAccessToken.findMany({
      where: { candidateId, kind: 'CANDIDATE' },
      include: ACCESS_INCLUDE,
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    return rows.map(toView);
  }

  async listForClient(clientId: string): Promise<PortalAccessView[]> {
    const rows = await this.prisma.client.portalAccessToken.findMany({
      where: { clientId, kind: 'CLIENT' },
      include: ACCESS_INCLUDE,
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return rows.map(toView);
  }

  async revoke(scope: { candidateId: string } | { clientId: string }, accessId: string): Promise<PortalAccessView> {
    const row = await this.prisma.client.portalAccessToken.findFirst({ where: { id: accessId, ...scope } });
    if (!row) throw new NotFoundError('Portal access', accessId);
    const updated = await this.prisma.client.portalAccessToken.update({
      where: { id: row.id },
      data: { revokedAt: row.revokedAt ?? new Date() },
      include: ACCESS_INCLUDE,
    });
    await this.audit.record({ action: 'UPDATE', entity: 'PortalAccessToken', entityId: row.id, description: `Revoked ${row.kind.toLowerCase()} portal access for ${row.email}` });
    return toView(updated);
  }

  // ---------------------------------------------------------------------------
  // Candidates asking for their own link (careers page)
  // ---------------------------------------------------------------------------

  /**
   * Always answers the same way, whether or not the address is known, so the
   * form cannot be used to find out who has applied. A known candidate gets a
   * 24-hour link by email, at most three a day.
   */
  async requestLink(tenantSlug: string, email: string): Promise<{ sent: true }> {
    let tenantId: string;
    try {
      tenantId = (await this.careers.resolveSite(tenantSlug)).tenantId;
    } catch {
      return { sent: true };
    }

    await requestContext.runInTenant(tenantId, async () => {
      const emailNormalized = normalizeEmail(email);
      if (!emailNormalized) return;
      const candidate = await this.prisma.client.candidate.findFirst({
        where: { emailNormalized, deletedAt: null, status: { not: 'ERASED' } },
        orderBy: { createdAt: 'asc' },
        select: { id: true, firstName: true, email: true },
      });
      if (!candidate?.email) return;

      const recent = await this.prisma.client.portalAccessToken.count({
        where: { candidateId: candidate.id, origin: 'SELF_SERVE', createdAt: { gte: new Date(Date.now() - DAY_MS) } },
      });
      if (recent >= SELF_SERVE_PER_DAY) {
        this.logger.warn(`Self-service portal link for candidate ${candidate.id} skipped: ${recent} sent in the last day`);
        return;
      }

      const token = generatePortalToken();
      const expiresAt = new Date(Date.now() + PORTAL_SELF_SERVE_HOURS * 3_600_000);
      await this.prisma.client.portalAccessToken.create({
        data: { tenantId, kind: 'CANDIDATE', origin: 'SELF_SERVE', tokenHash: hashOpaqueToken(token), email: candidate.email, candidateId: candidate.id, expiresAt },
      });
      await this.sendLink({ tenantId, kind: 'CANDIDATE', to: candidate.email, firstName: candidate.firstName, token, expiresAt, selfServe: true });
    });
    return { sent: true };
  }

  // ---------------------------------------------------------------------------
  // Checking a presented token
  // ---------------------------------------------------------------------------

  async authenticate(token: string | undefined, kind: PortalKind | null, ip: string | null): Promise<PortalPrincipal> {
    if (!token || !token.startsWith(PORTAL_TOKEN_PREFIX) || token.length > 120) {
      throw new UnauthorizedError('This portal link is not valid. Ask for a new one.');
    }

    // asSystem: a portal token is what names its workspace (SECURITY.md §3).
    const row = await this.prisma.asSystem(() =>
      this.prisma.client.portalAccessToken.findUnique({
        where: { tokenHash: hashOpaqueToken(token) },
        include: { tenant: { select: { status: true, deletedAt: true } } },
      }),
    );
    const now = new Date();
    if (!row || row.revokedAt || row.expiresAt <= now) throw new UnauthorizedError('This portal link has expired or was switched off. Ask for a new one.');
    if (row.tenant.deletedAt || row.tenant.status === 'SUSPENDED' || row.tenant.status === 'CANCELLED') {
      throw new UnauthorizedError('This portal is not available any more.');
    }
    if (kind && row.kind !== kind) throw new ForbiddenError('This link opens a different portal.');

    await requestContext.runInTenant(row.tenantId, async () => {
      if (row.kind === 'CANDIDATE') {
        const candidate = await this.prisma.client.candidate.findFirst({ where: { id: row.candidateId ?? '', deletedAt: null, status: { not: 'ERASED' } }, select: { id: true } });
        if (!candidate) throw new UnauthorizedError('This portal link is not valid any more.');
      } else {
        const contact = await this.prisma.client.clientContact.findFirst({
          where: { id: row.clientContactId ?? '', deletedAt: null, client: { deletedAt: null } },
          select: { id: true },
        });
        if (!contact) throw new UnauthorizedError('This portal link is not valid any more.');
        await this.entitlements.assertFeature(row.tenantId, 'clientPortal');
      }
      if (!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() > LAST_USED_RESOLUTION_MS) {
        await this.prisma.client.portalAccessToken.update({ where: { id: row.id }, data: { lastUsedAt: now, lastUsedIp: ip?.slice(0, 64) ?? null } });
      }
    });

    return {
      tokenId: row.id,
      tenantId: row.tenantId,
      kind: row.kind as PortalKind,
      email: row.email,
      expiresAt: row.expiresAt,
      candidateId: row.candidateId,
      clientContactId: row.clientContactId,
      clientId: row.clientId,
    };
  }

  // ---------------------------------------------------------------------------

  private async issue(
    user: AuthenticatedUser,
    input: {
      kind: PortalKind;
      email: string;
      firstName: string;
      candidateId?: string;
      clientContactId?: string;
      clientId?: string;
      days: number;
      send: boolean;
    },
  ): Promise<CreatedPortalAccess> {
    const owner = input.candidateId ? { candidateId: input.candidateId } : { clientContactId: input.clientContactId };
    const active = await this.prisma.client.portalAccessToken.count({ where: { ...owner, revokedAt: null, expiresAt: { gt: new Date() } } });
    if (active >= MAX_ACTIVE_LINKS) throw new ConflictError(`This person already has ${MAX_ACTIVE_LINKS} active portal links. Revoke some first.`);

    const token = generatePortalToken();
    const expiresAt = new Date(Date.now() + input.days * DAY_MS);
    const row = await this.prisma.client.portalAccessToken.create({
      data: {
        tenantId: user.tenantId,
        kind: input.kind,
        origin: 'INVITE',
        tokenHash: hashOpaqueToken(token),
        email: input.email,
        candidateId: input.candidateId ?? null,
        clientContactId: input.clientContactId ?? null,
        clientId: input.clientId ?? null,
        expiresAt,
        createdById: user.id,
      },
      include: ACCESS_INCLUDE,
    });

    if (input.send) {
      await this.sendLink({ tenantId: user.tenantId, kind: input.kind, to: input.email, firstName: input.firstName, token, expiresAt, selfServe: false, requestedBy: user.id });
    }
    await this.audit.record({
      action: 'CREATE',
      entity: 'PortalAccessToken',
      entityId: row.id,
      description: `Gave ${input.email} ${input.kind === 'CANDIDATE' ? 'candidate' : 'client'} portal access for ${input.days} days${input.send ? ' (emailed)' : ''}`,
    });
    return { access: toView(row), url: this.portalUrl(token), emailed: input.send };
  }

  private portalUrl(token: string): string {
    // The token rides in the fragment, which browsers never send to a server or put in a Referer.
    return `${this.appUrl}/portal#token=${token}`;
  }

  private async sendLink(input: {
    tenantId: string;
    kind: PortalKind;
    to: string;
    firstName: string;
    token: string;
    expiresAt: Date;
    selfServe: boolean;
    requestedBy?: string;
  }): Promise<void> {
    const tenant = await this.prisma.client.tenant.findUnique({ where: { id: input.tenantId }, select: { name: true } });
    const workspace = tenant?.name ?? 'your recruiter';
    const candidate = input.kind === 'CANDIDATE';
    await this.mail.enqueue({
      to: input.to,
      subject: `Your link to the ${workspace} ${candidate ? 'candidate' : 'client'} portal`,
      template: 'portal-link',
      tenantId: input.tenantId,
      requestedBy: input.requestedBy,
      context: {
        firstName: input.firstName,
        heading: `Your ${workspace} ${candidate ? 'candidate' : 'client'} portal`,
        intro: candidate
          ? 'here is your personal link to follow your applications, see your interviews and keep your details up to date.'
          : 'here is your personal link to review the candidates submitted for your roles and send your feedback.',
        reason: input.selfServe ? `a link was requested for this address on the ${workspace} careers page` : `${workspace} sent you a portal link`,
        portalUrl: this.portalUrl(input.token),
        expiresOn: input.expiresAt.toLocaleString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC', timeZoneName: 'short' }),
      },
    });
  }
}
