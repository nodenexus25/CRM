import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  buildPaginationMeta,
  toSkipTake,
  type BounceWebhookRequest,
  type CreateEmailOptOutRequest,
  type EmailOptOutItem,
  type EmailOptOutQuery,
  type EmailOptOutSource,
  type Paginated,
} from '@talentflow/types';

import { requireTenantId } from '@/common/auth/context-helpers';
import { NotFoundError } from '@/common/errors/domain-errors';
import { requestContext } from '@/common/request-context';
import type { AppConfig } from '@/config/configuration';
import { PrismaService } from '@/infra/prisma/prisma.service';

import { verifyDestination, type TrackingLinks } from './tracking';

interface TrackedMessage {
  id: string;
  tenantId: string;
  toAddresses: string[];
}

/**
 * Opens, clicks, unsubscribes and bounces.
 *
 * The public endpoints arrive with no session, so the message is resolved by
 * its token across tenants (`asSystem`) and every write then runs inside that
 * message's own tenant context.
 */
@Injectable()
export class EmailTrackingService {
  private readonly logger = new Logger(EmailTrackingService.name);
  private readonly secret: string;
  private readonly baseUrl: string;

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService<AppConfig, true>,
  ) {
    this.secret = config.get('mail', { infer: true }).trackingSecret;
    const apiUrl = config.get('apiUrl', { infer: true }).replace(/\/+$/, '');
    this.baseUrl = `${apiUrl}/${config.get('apiPrefix', { infer: true })}`;
  }

  links(token: string): TrackingLinks {
    return { baseUrl: this.baseUrl, token, secret: this.secret };
  }

  async recordOpen(token: string): Promise<void> {
    const message = await this.findByToken(token);
    if (!message) return;
    await requestContext.runInTenant(message.tenantId, async () => {
      const now = new Date();
      await this.prisma.client.emailMessage.updateMany({
        where: { id: message.id },
        data: { openCount: { increment: 1 } },
      });
      await this.prisma.client.emailMessage.updateMany({
        where: { id: message.id, openedAt: null },
        data: { openedAt: now },
      });
    });
  }

  /** Returns the verified destination, or null when the link was tampered with. */
  async recordClick(token: string, url: string, signature: string): Promise<string | null> {
    if (!verifyDestination(this.secret, token, url, signature)) return null;
    const message = await this.findByToken(token);
    if (message) {
      await requestContext.runInTenant(message.tenantId, async () => {
        const now = new Date();
        await this.prisma.client.emailMessage.updateMany({
          where: { id: message.id },
          data: { clickCount: { increment: 1 } },
        });
        await this.prisma.client.emailMessage.updateMany({
          where: { id: message.id, clickedAt: null },
          data: { clickedAt: now },
        });
        // A click implies the message was rendered, even with images blocked.
        await this.prisma.client.emailMessage.updateMany({
          where: { id: message.id, openedAt: null },
          data: { openedAt: now },
        });
      });
    }
    return url;
  }

  /** The addresses an unsubscribe link would opt out (masked for display). */
  async describeUnsubscribe(token: string): Promise<{ masked: string[] } | null> {
    const message = await this.findByToken(token);
    if (!message) return null;
    return { masked: message.toAddresses.map(maskEmail) };
  }

  async unsubscribe(token: string): Promise<number | null> {
    const message = await this.findByToken(token);
    if (!message) return null;
    return requestContext.runInTenant(message.tenantId, () =>
      this.optOut(message.tenantId, message.toAddresses, 'UNSUBSCRIBE', 'Unsubscribe link', message.id),
    );
  }

  /** Provider bounce notification. Hard bounces and complaints suppress the address. */
  async recordBounce(input: BounceWebhookRequest): Promise<{ matched: boolean }> {
    const message = await this.prisma.asSystem(() =>
      this.prisma.client.emailMessage.findFirst({
        where: { OR: [{ id: input.messageId }, { providerMessageId: input.messageId }] },
        select: { id: true, tenantId: true, toAddresses: true },
      }),
    );
    if (!message) return { matched: false };

    await requestContext.runInTenant(message.tenantId, async () => {
      await this.prisma.client.emailMessage.updateMany({
        where: { id: message.id },
        data: { bouncedAt: new Date(), status: 'BOUNCED', error: input.reason?.slice(0, 1000) ?? null },
      });
      if (input.type !== 'soft') {
        await this.optOut(
          message.tenantId,
          [input.email],
          'BOUNCE',
          input.type === 'complaint' ? 'Spam complaint' : input.reason ?? 'Hard bounce',
          message.id,
        );
      }
    });
    return { matched: true };
  }

  // ---------------------------------------------------------------------------
  // Opt-out list (authenticated)
  // ---------------------------------------------------------------------------

  async listOptOuts(query: EmailOptOutQuery): Promise<Paginated<EmailOptOutItem>> {
    const where = {
      ...(query.source ? { source: query.source } : {}),
      ...(query.q ? { email: { contains: query.q.toLowerCase() } } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.client.emailOptOut.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        ...toSkipTake(query),
      }),
      this.prisma.client.emailOptOut.count({ where }),
    ]);
    return {
      items: rows.map((row) => ({
        id: row.id,
        email: row.email,
        source: row.source as EmailOptOutSource,
        reason: row.reason,
        createdAt: row.createdAt.toISOString(),
      })),
      meta: buildPaginationMeta(total, query.page, query.pageSize),
    };
  }

  async addOptOut(input: CreateEmailOptOutRequest): Promise<{ added: number }> {
    const tenantId = requireTenantId();
    const added = await this.optOut(tenantId, [input.email], 'MANUAL', input.reason ?? null, null);
    return { added };
  }

  async removeOptOut(id: string): Promise<{ deleted: true }> {
    const row = await this.prisma.client.emailOptOut.findFirst({ where: { id } });
    if (!row) throw new NotFoundError('EmailOptOut', id);
    await this.prisma.client.emailOptOut.delete({ where: { id } });
    return { deleted: true };
  }

  /** Lower-cased addresses among `emails` that this workspace must not mail. */
  async suppressed(emails: readonly string[]): Promise<string[]> {
    const normalized = [...new Set(emails.map((email) => email.trim().toLowerCase()))];
    if (normalized.length === 0) return [];
    const rows = await this.prisma.client.emailOptOut.findMany({
      where: { email: { in: normalized } },
      select: { email: true },
    });
    return rows.map((row) => row.email);
  }

  private async optOut(
    tenantId: string,
    emails: readonly string[],
    source: EmailOptOutSource,
    reason: string | null,
    emailMessageId: string | null,
  ): Promise<number> {
    const normalized = [...new Set(emails.map((email) => email.trim().toLowerCase()))].filter(Boolean);
    if (normalized.length === 0) return 0;
    const result = await this.prisma.client.emailOptOut.createMany({
      data: normalized.map((email) => ({
        tenantId,
        email,
        source,
        reason,
        emailMessageId,
        createdById: requestContext.userId ?? null,
      })),
      skipDuplicates: true,
    });
    if (result.count > 0) this.logger.log(`Recorded ${result.count} ${source.toLowerCase()} opt-out(s)`);
    return result.count;
  }

  private async findByToken(token: string): Promise<TrackedMessage | null> {
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return null;
    return this.prisma.asSystem(() =>
      this.prisma.client.emailMessage.findFirst({
        where: { trackingToken: token, deletedAt: null },
        select: { id: true, tenantId: true, toAddresses: true },
      }),
    );
  }
}

export function maskEmail(email: string): string {
  const [local = '', domain = ''] = email.split('@');
  const visible = local.slice(0, Math.min(2, local.length));
  return `${visible}${'•'.repeat(Math.max(1, local.length - visible.length))}@${domain}`;
}
