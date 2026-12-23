import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, type EmailMessage, type MailboxConnection } from '@prisma/client';
import {
  INTEGRATION_RESULT_PARAM,
  MAILBOX_PROVIDERS as PROVIDER_IDS,
  type ConnectMailboxResponse,
  type IntegrationsOverview,
  type MailboxConnectionView,
  type MailboxProvider as ProviderId,
  type MailboxStatus,
  type UpdateMailboxRequest,
} from '@talentflow/types';
import type { Queue } from 'bullmq';

import type { AuthenticatedUser } from '@/common/auth/principal';
import { ConflictError, NotFoundError } from '@/common/errors/domain-errors';
import { requestContext } from '@/common/request-context';
import type { AppConfig } from '@/config/configuration';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { QUEUE_NAMES, type MailboxSyncJob } from '@/infra/queue/queue.constants';
import { decryptSecret, encryptSecret } from '@/modules/security/crypto.util';

import { ProviderError, type CalendarEventInput, type MailboxProvider, type SyncedMessage } from './mailbox-provider';
import { signOAuthState, verifyOAuthState } from './oauth-state';
import { MAILBOX_PROVIDERS, providerMode, type MailboxProviders } from './providers';

/** Refresh an access token this long before it expires. */
const REFRESH_MARGIN_MS = 2 * 60_000;
const BODY_LIMIT = 100_000;
const SNIPPET_LIMIT = 500;

export type MailSyncResult = { linked: number; seen: number } | { skipped: string };

/**
 * Mailbox and calendar sync (Phase 6 / Module 5).
 *
 * - **Connect**: OAuth with a signed, ten-minute `state`; tokens are sealed
 *   (AES-256-GCM) at rest and refreshed shortly before they expire. A revoked
 *   grant marks the connection `NEEDS_RECONNECT` instead of retrying forever.
 * - **Mail in**: only messages to or from a known candidate address are
 *   copied (text only, 100 KB), with a timeline activity. Everything else in
 *   the mailbox is read and dropped, never stored.
 * - **Mail out**: with "send through my mailbox", TalentFlow email goes out
 *   from the user's own account, so replies come back to them.
 * - **Calendar**: interviews are written to each interviewer's calendar and
 *   kept in step; cancelled or deleted interviews are removed.
 */
@Injectable()
export class IntegrationsService {
  private readonly logger = new Logger(IntegrationsService.name);
  private readonly sealKey: Buffer;
  private readonly callbackUrl: string;
  private readonly appUrl: string;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(MAILBOX_PROVIDERS) private readonly providers: MailboxProviders,
    @InjectQueue(QUEUE_NAMES.mailboxSync) private readonly queue: Queue<MailboxSyncJob>,
    config: ConfigService<AppConfig, true>,
  ) {
    this.sealKey = config.get('security', { infer: true }).encryptionKey;
    const apiUrl = config.get('apiUrl', { infer: true }).replace(/\/+$/, '');
    const prefix = config.get('apiPrefix', { infer: true }).replace(/^\/+|\/+$/g, '');
    this.callbackUrl = `${apiUrl}/${prefix}/integrations/oauth/callback`;
    this.appUrl = config.get('appUrl', { infer: true }).replace(/\/+$/, '');
  }

  // --- The user's own connections -------------------------------------------

  async overview(user: AuthenticatedUser): Promise<IntegrationsOverview> {
    const connections = await this.prisma.client.mailboxConnection.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: 'asc' },
      include: { _count: { select: { messages: true } } },
    });
    return {
      providers: PROVIDER_IDS.map((provider) => ({ provider, mode: providerMode(this.providers, provider) })),
      connections: connections.map(toView),
    };
  }

  connect(user: AuthenticatedUser, providerId: ProviderId): ConnectMailboxResponse {
    const provider = this.provider(providerId);
    const state = signOAuthState({ tenantId: user.tenantId, userId: user.id, provider: providerId }, this.sealKey);
    return { url: provider.authorizeUrl(state, this.callbackUrl, user.email) };
  }

  /** The OAuth redirect lands here. Returns where to send the browser next. */
  async completeConnect(code: string | undefined, stateToken: string | undefined, error: string | undefined): Promise<string> {
    const back = (result: string, provider?: ProviderId) =>
      `${this.appUrl}/settings/integrations?${new URLSearchParams({ [INTEGRATION_RESULT_PARAM]: result, ...(provider ? { provider: provider.toLowerCase() } : {}) })}`;

    const state = stateToken ? verifyOAuthState(stateToken, this.sealKey) : null;
    if (!state) return back('expired');
    if (error || !code) return back(error === 'access_denied' ? 'denied' : 'failed', state.provider);
    const provider = this.providers[state.provider];
    if (!provider) return back('unavailable', state.provider);

    try {
      const account = await provider.exchangeCode(code, this.callbackUrl);
      const connection = await requestContext.runInTenant(state.tenantId, async () => {
        const user = await this.prisma.client.user.findFirst({ where: { id: state.userId, deletedAt: null }, select: { id: true } });
        if (!user) throw new NotFoundError('User');
        const sealed = {
          accessTokenSealed: encryptSecret(account.accessToken, this.sealKey),
          refreshTokenSealed: account.refreshToken ? encryptSecret(account.refreshToken, this.sealKey) : null,
          tokenExpiresAt: account.expiresAt,
          scopes: account.scopes,
        };
        return this.prisma.client.mailboxConnection.upsert({
          where: { tenantId_userId_provider: { tenantId: state.tenantId, userId: state.userId, provider: state.provider } },
          create: { tenantId: state.tenantId, userId: state.userId, provider: state.provider, emailAddress: account.emailAddress, ...sealed },
          update: { emailAddress: account.emailAddress, status: 'ACTIVE', lastError: null, mailCursor: null, ...sealed },
        });
      });
      await this.enqueueSync(connection.tenantId, connection.id);
      return back('connected', state.provider);
    } catch (caught) {
      this.logger.warn(`Mailbox connect failed (${state.provider}): ${caught instanceof Error ? caught.message : String(caught)}`);
      return back('failed', state.provider);
    }
  }

  async update(user: AuthenticatedUser, connectionId: string, input: UpdateMailboxRequest): Promise<MailboxConnectionView> {
    const connection = await this.own(user, connectionId);
    const updated = await this.prisma.client.mailboxConnection.update({
      where: { id: connection.id },
      data: input,
      include: { _count: { select: { messages: true } } },
    });
    if (input.calendarSyncEnabled !== undefined && input.calendarSyncEnabled !== connection.calendarSyncEnabled) {
      await this.resyncCalendar(user, connection.id, input.calendarSyncEnabled);
    }
    return toView(updated);
  }

  /**
   * Calendar sync switched on: write the user's upcoming interviews. Switched
   * off: take down the events already written. Either way through the queue.
   */
  private async resyncCalendar(user: AuthenticatedUser, connectionId: string, enabled: boolean): Promise<void> {
    const interviewIds = enabled
      ? (
          await this.prisma.client.interview.findMany({
            where: { deletedAt: null, status: { not: 'CANCELLED' }, scheduledStart: { gte: new Date() }, interviewers: { some: { userId: user.id } } },
            select: { id: true },
            orderBy: { scheduledStart: 'asc' },
            take: 200,
          })
        ).map((interview) => interview.id)
      : (await this.prisma.client.calendarEventLink.findMany({ where: { connectionId }, select: { interviewId: true } })).map((link) => link.interviewId);
    for (const interviewId of interviewIds) {
      await this.queue.add(
        'calendar',
        { kind: 'calendar', tenantId: user.tenantId, interviewId },
        { attempts: 3, backoff: { type: 'exponential', delay: 30_000 }, removeOnComplete: 200, removeOnFail: 200 },
      );
    }
  }

  /**
   * Removes the interviews we wrote to the calendar, tells the provider to
   * forget the grant, and deletes the connection and its tokens. Messages
   * already copied to candidate timelines stay.
   */
  async disconnect(user: AuthenticatedUser, connectionId: string): Promise<{ disconnected: true }> {
    const connection = await this.own(user, connectionId);
    const provider = this.providers[connection.provider as ProviderId];
    if (provider && connection.status === 'ACTIVE') {
      try {
        const token = await this.accessToken(connection);
        const links = await this.prisma.client.calendarEventLink.findMany({ where: { connectionId: connection.id } });
        for (const link of links) await provider.deleteEvent(token, link.externalEventId).catch(() => undefined);
        await provider.revoke(connection.refreshTokenSealed ? decryptSecret(connection.refreshTokenSealed, this.sealKey) : token);
      } catch (error) {
        this.logger.warn(`Could not clean up mailbox ${connection.id} at the provider: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    await this.prisma.client.mailboxConnection.delete({ where: { id: connection.id } });
    return { disconnected: true };
  }

  async syncNow(user: AuthenticatedUser, connectionId: string): Promise<{ queued: true }> {
    const connection = await this.own(user, connectionId);
    if (connection.status !== 'ACTIVE') throw new ConflictError('Reconnect this account first.');
    await this.enqueueSync(connection.tenantId, connection.id);
    return { queued: true };
  }

  // --- Workers ------------------------------------------------------------

  /** Every five minutes: one sync job per active mailbox, across workspaces (SECURITY.md §3). */
  async sweep(): Promise<{ queued: number }> {
    const connections = await this.prisma.asSystem(() =>
      this.prisma.client.mailboxConnection.findMany({
        where: { status: 'ACTIVE', mailSyncEnabled: true },
        select: { id: true, tenantId: true },
        take: 5000,
      }),
    );
    for (const connection of connections) await this.enqueueSync(connection.tenantId, connection.id);
    return { queued: connections.length };
  }

  async syncMail(tenantId: string, connectionId: string): Promise<MailSyncResult> {
    return requestContext.runInTenant(tenantId, async () => {
      const connection = await this.prisma.client.mailboxConnection.findFirst({ where: { id: connectionId } });
      if (!connection || connection.status !== 'ACTIVE') return { skipped: 'inactive' };
      if (!connection.mailSyncEnabled) return { skipped: 'mail sync off' };
      const provider = this.providers[connection.provider as ProviderId];
      if (!provider) return { skipped: 'provider unavailable' };

      return this.guard(connection, async () => {
        const token = await this.accessToken(connection);
        const page = await provider.listMessages(token, connection.mailCursor);
        const linked = await this.linkMessages(connection, page.messages);
        await this.prisma.client.mailboxConnection.update({
          where: { id: connection.id },
          data: { mailCursor: page.cursor, lastMailSyncAt: new Date(), lastError: null },
        });
        return { linked, seen: page.messages.length };
      });
    });
  }

  /** Writes (or removes) one interview in every interviewer's connected calendar. */
  async pushInterview(tenantId: string, interviewId: string): Promise<{ written: number; removed: number }> {
    return requestContext.runInTenant(tenantId, async () => {
      const interview = await this.prisma.client.interview.findFirst({
        where: { id: interviewId },
        include: {
          interviewers: { select: { userId: true } },
          application: { select: { jobId: true, candidate: { select: { firstName: true, lastName: true } }, job: { select: { title: true } } } },
        },
      });
      const links = await this.prisma.client.calendarEventLink.findMany({ where: { interviewId }, include: { connection: true } });
      const live = Boolean(interview && !interview.deletedAt && interview.status !== 'CANCELLED');
      const userIds = new Set(live && interview ? interview.interviewers.map((entry) => entry.userId) : []);

      let removed = 0;
      for (const link of links) {
        if (live && userIds.has(link.connection.userId) && link.connection.calendarSyncEnabled && link.connection.status === 'ACTIVE') continue;
        const provider = this.providers[link.connection.provider as ProviderId];
        if (provider && link.connection.status === 'ACTIVE') {
          await this.guard(link.connection, async () => provider.deleteEvent(await this.accessToken(link.connection), link.externalEventId));
        }
        await this.prisma.client.calendarEventLink.delete({ where: { id: link.id } });
        removed += 1;
      }
      if (!live || !interview) return { written: 0, removed };

      const connections = await this.prisma.client.mailboxConnection.findMany({
        where: { userId: { in: [...userIds] }, status: 'ACTIVE', calendarSyncEnabled: true },
      });
      const candidate = `${interview.application.candidate.firstName} ${interview.application.candidate.lastName}`.trim();
      const event: CalendarEventInput = {
        title: `Interview: ${candidate} — ${interview.application.job.title}`,
        description: [
          `${interview.title ?? `Round ${interview.round}`} with ${candidate} for ${interview.application.job.title}.`,
          interview.meetingUrl ? `Join: ${interview.meetingUrl}` : null,
          `Open in TalentFlow: ${this.appUrl}/jobs/${interview.application.jobId}`,
        ]
          .filter(Boolean)
          .join('\n'),
        start: interview.scheduledStart,
        end: interview.scheduledEnd,
        timezone: interview.timezone,
        location: interview.location,
        meetingUrl: interview.meetingUrl,
        attendees: [],
      };

      let written = 0;
      for (const connection of connections) {
        const provider = this.providers[connection.provider as ProviderId];
        if (!provider) continue;
        const existing = links.find((link) => link.connectionId === connection.id);
        const externalId = await this.guard(connection, async () =>
          provider.upsertEvent(await this.accessToken(connection), event, existing?.externalEventId ?? null),
        );
        if (typeof externalId !== 'string') continue;
        await this.prisma.client.calendarEventLink.upsert({
          where: { connectionId_interviewId: { connectionId: connection.id, interviewId } },
          create: { tenantId, connectionId: connection.id, interviewId, externalEventId: externalId },
          update: { externalEventId: externalId },
        });
        await this.prisma.client.mailboxConnection.update({ where: { id: connection.id }, data: { lastCalendarSyncAt: new Date() } });
        written += 1;
      }
      return { written, removed };
    });
  }

  /**
   * Called by the outbound email worker (inside the message's tenant). Sends
   * through the author's mailbox when they chose that; returns null to let the
   * platform mailer send instead (no mailbox, or the grant is gone).
   */
  async sendThroughMailbox(
    record: EmailMessage,
    content: { text: string; html: string | null; headers: Record<string, string> },
  ): Promise<{ providerMessageId: string } | null> {
    if (!record.createdById) return null;
    const connection = await this.prisma.client.mailboxConnection.findFirst({
      where: { userId: record.createdById, status: 'ACTIVE', sendViaMailbox: true },
      orderBy: { createdAt: 'asc' },
    });
    const provider = connection ? this.providers[connection.provider as ProviderId] : undefined;
    if (!connection || !provider) return null;

    try {
      const token = await this.accessToken(connection);
      const sent = await provider.sendMessage(token, {
        from: { address: connection.emailAddress, name: record.fromName },
        to: record.toAddresses,
        cc: record.ccAddresses,
        bcc: record.bccAddresses,
        replyTo: null,
        subject: record.subject,
        text: content.text,
        html: content.html,
        headers: content.headers,
        inReplyTo: record.inReplyTo,
        threadId: record.externalThreadId,
      });
      await this.prisma.client.emailMessage.updateMany({
        where: { id: record.id },
        data: { mailboxConnectionId: connection.id, externalThreadId: sent.threadId, fromAddress: connection.emailAddress },
      });
      return { providerMessageId: sent.providerMessageId };
    } catch (error) {
      if (error instanceof ProviderError && error.options.needsReconnect) {
        await this.markNeedsReconnect(connection, error.message);
        return null;
      }
      throw error;
    }
  }

  async enqueueSync(tenantId: string, connectionId: string): Promise<void> {
    await this.queue.add(
      'sync',
      { kind: 'sync', tenantId, connectionId },
      {
        // One pending sync per mailbox at a time.
        jobId: `mailbox-sync-${connectionId}-${Math.floor(Date.now() / 60_000)}`,
        attempts: 3,
        backoff: { type: 'exponential', delay: 30_000 },
        removeOnComplete: 100,
        removeOnFail: 200,
      },
    );
  }

  // --- Internals -------------------------------------------------------------

  private provider(id: ProviderId): MailboxProvider {
    const provider = this.providers[id];
    if (!provider) throw new ConflictError(`${id === 'GOOGLE' ? 'Google' : 'Microsoft'} is not available on this platform yet.`);
    return provider;
  }

  private async own(user: AuthenticatedUser, connectionId: string): Promise<MailboxConnection> {
    const connection = await this.prisma.client.mailboxConnection.findFirst({ where: { id: connectionId, userId: user.id } });
    if (!connection) throw new NotFoundError('Connected account');
    return connection;
  }

  /** A current access token, refreshed (and re-sealed) when it is about to expire. */
  private async accessToken(connection: MailboxConnection): Promise<string> {
    const provider = this.provider(connection.provider as ProviderId);
    if (connection.accessTokenSealed && connection.tokenExpiresAt && connection.tokenExpiresAt.getTime() - REFRESH_MARGIN_MS > Date.now()) {
      return decryptSecret(connection.accessTokenSealed, this.sealKey);
    }
    if (!connection.refreshTokenSealed) throw new ProviderError('No refresh token; connect again.', { needsReconnect: true });
    const tokens = await provider.refresh(decryptSecret(connection.refreshTokenSealed, this.sealKey));
    const data = {
      accessTokenSealed: encryptSecret(tokens.accessToken, this.sealKey),
      tokenExpiresAt: tokens.expiresAt,
      ...(tokens.refreshToken ? { refreshTokenSealed: encryptSecret(tokens.refreshToken, this.sealKey) } : {}),
    };
    await this.prisma.client.mailboxConnection.update({ where: { id: connection.id }, data });
    Object.assign(connection, data);
    return tokens.accessToken;
  }

  /**
   * Provider failures: a lost grant marks the connection and stops; a
   * retryable one is recorded and rethrown (BullMQ retries); anything else is
   * recorded and dropped.
   */
  private async guard<T>(connection: MailboxConnection, work: () => Promise<T>): Promise<T | { skipped: string }> {
    try {
      return await work();
    } catch (error) {
      const message = (error instanceof Error ? error.message : String(error)).slice(0, 500);
      if (error instanceof ProviderError && error.options.needsReconnect) {
        await this.markNeedsReconnect(connection, message);
        return { skipped: 'needs reconnect' };
      }
      await this.prisma.client.mailboxConnection.update({ where: { id: connection.id }, data: { lastError: message } }).catch(() => undefined);
      if (error instanceof ProviderError && error.options.retryable) throw error;
      this.logger.warn(`Mailbox ${connection.id}: ${message}`);
      return { skipped: message };
    }
  }

  private async markNeedsReconnect(connection: MailboxConnection, reason: string): Promise<void> {
    const status: MailboxStatus = 'NEEDS_RECONNECT';
    await this.prisma.client.mailboxConnection
      .update({ where: { id: connection.id }, data: { status, lastError: reason.slice(0, 500) } })
      .catch(() => undefined);
  }

  /** Copies messages that involve a known candidate; returns how many were new. */
  private async linkMessages(connection: MailboxConnection, messages: SyncedMessage[]): Promise<number> {
    if (messages.length === 0) return 0;
    const own = connection.emailAddress.toLowerCase();
    const addresses = new Set<string>();
    for (const message of messages) {
      for (const entry of [message.from, ...message.to, ...message.cc]) {
        if (entry && entry.address !== own) addresses.add(entry.address.toLowerCase());
      }
    }
    if (addresses.size === 0) return 0;

    const list = [...addresses];
    const candidates = await this.prisma.client.candidate.findMany({
      where: {
        deletedAt: null,
        OR: [{ emailNormalized: { in: list } }, { emails: { some: { address: { in: list, mode: 'insensitive' }, deletedAt: null } } }],
      },
      select: { id: true, emailNormalized: true, emails: { where: { deletedAt: null }, select: { address: true } } },
    });
    const byAddress = new Map<string, string>();
    for (const candidate of candidates) {
      if (candidate.emailNormalized) byAddress.set(candidate.emailNormalized, candidate.id);
      for (const email of candidate.emails) if (!byAddress.has(email.address.toLowerCase())) byAddress.set(email.address.toLowerCase(), candidate.id);
    }

    let linked = 0;
    for (const message of messages) {
      const outbound = message.from?.address === own;
      const counterparts = outbound ? [...message.to, ...message.cc] : message.from ? [message.from] : [];
      const candidateId = counterparts.map((entry) => byAddress.get(entry.address.toLowerCase())).find(Boolean);
      if (!candidateId) continue;

      try {
        await this.prisma.client.$transaction(async (tx) => {
          const stored = await tx.emailMessage.create({
            data: {
              tenantId: connection.tenantId,
              direction: outbound ? 'OUTBOUND' : 'INBOUND',
              fromAddress: message.from?.address ?? own,
              fromName: message.from?.name ?? null,
              toAddresses: message.to.map((entry) => entry.address),
              ccAddresses: message.cc.map((entry) => entry.address),
              subject: message.subject.slice(0, 998),
              bodyText: message.text?.slice(0, BODY_LIMIT) ?? null,
              status: outbound ? 'SENT' : 'RECEIVED',
              providerMessageId: message.providerMessageId,
              messageId: message.messageId,
              inReplyTo: message.inReplyTo,
              mailboxConnectionId: connection.id,
              externalThreadId: message.threadId,
              entityType: 'CANDIDATE',
              entityId: candidateId,
              candidateId,
              sentAt: message.date,
              createdById: connection.userId,
            },
          });
          await tx.activity.create({
            data: {
              tenantId: connection.tenantId,
              type: 'EMAIL',
              direction: outbound ? 'OUTBOUND' : 'INBOUND',
              subject: message.subject.slice(0, 300),
              body: message.text?.slice(0, SNIPPET_LIMIT) ?? null,
              occurredAt: message.date,
              entityType: 'CANDIDATE',
              entityId: candidateId,
              candidateId,
              emailMessageId: stored.id,
              createdById: connection.userId,
            },
          });
        });
        linked += 1;
      } catch (error) {
        // Already copied (or sent from TalentFlow through this mailbox).
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') continue;
        throw error;
      }
    }
    return linked;
  }
}

type ConnectionWithCount = MailboxConnection & { _count: { messages: number } };

function toView(connection: ConnectionWithCount): MailboxConnectionView {
  return {
    id: connection.id,
    provider: connection.provider as ProviderId,
    emailAddress: connection.emailAddress,
    status: connection.status as MailboxStatus,
    mailSyncEnabled: connection.mailSyncEnabled,
    calendarSyncEnabled: connection.calendarSyncEnabled,
    sendViaMailbox: connection.sendViaMailbox,
    lastMailSyncAt: connection.lastMailSyncAt?.toISOString() ?? null,
    lastCalendarSyncAt: connection.lastCalendarSyncAt?.toISOString() ?? null,
    lastError: connection.lastError,
    messagesLinked: connection._count.messages,
    createdAt: connection.createdAt.toISOString(),
  };
}
