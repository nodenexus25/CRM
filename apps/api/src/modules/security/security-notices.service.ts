import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { requestContext } from '@/common/request-context';
import type { AppConfig } from '@/config/configuration';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { EmailQueueService } from '@/infra/queue/email-queue.service';

import { describeUserAgent } from './user-agent';

export type SecurityNoticeKind =
  | 'two_factor_on'
  | 'two_factor_off'
  | 'two_factor_reset'
  | 'recovery_codes'
  | 'recovery_code_used'
  | 'new_sign_in';

const COPY: Record<SecurityNoticeKind, { subject: string; heading: string; body: string }> = {
  two_factor_on: {
    subject: 'Two-factor sign-in is on',
    heading: 'Two-factor sign-in is on',
    body: 'two-factor sign-in was just turned on for your account. From now on, signing in needs a code from your authenticator app. Keep your recovery codes somewhere safe.',
  },
  two_factor_off: {
    subject: 'Two-factor sign-in was turned off',
    heading: 'Two-factor sign-in was turned off',
    body: 'two-factor sign-in was just turned off for your account. Signing in now needs only your password, and remembered devices were forgotten.',
  },
  two_factor_reset: {
    subject: 'An admin reset your two-factor sign-in',
    heading: 'Your two-factor sign-in was reset',
    body: 'an administrator of your workspace removed two-factor sign-in from your account, usually because of a lost phone. Set it up again from your security settings.',
  },
  recovery_codes: {
    subject: 'New recovery codes were generated',
    heading: 'New recovery codes were generated',
    body: 'a new set of two-factor recovery codes was generated for your account. The old codes no longer work.',
  },
  recovery_code_used: {
    subject: 'A recovery code was used to sign in',
    heading: 'A recovery code was used to sign in',
    body: 'someone signed in to your account with one of your recovery codes instead of the authenticator app. Each code works once; generate new ones if you are running low.',
  },
  new_sign_in: {
    subject: 'New sign-in to your account',
    heading: 'New sign-in from a browser we have not seen',
    body: 'your account was just signed in to from a browser or device it has not used before.',
  },
};

/**
 * Security emails to the account owner (Phase 5 / Module 8): 2FA changes,
 * recovery codes, and sign-ins from a new browser. They cannot be turned off
 * and never block the action that caused them: a failed enqueue is logged.
 */
@Injectable()
export class SecurityNoticesService {
  private readonly logger = new Logger(SecurityNoticesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: EmailQueueService,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  /**
   * True when the account has signed in before but never from this kind of
   * browser ("Chrome on Windows"). Compared by description, not the raw
   * user-agent, so a browser update does not count as a new device. Call it
   * before the new session row is written.
   */
  async isNewDevice(userId: string, userAgent: string | null | undefined): Promise<boolean> {
    const previous = await this.prisma.client.refreshToken.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: { userAgent: true },
    });
    if (previous.length === 0) return false;
    const label = describeUserAgent(userAgent);
    return !previous.some((token) => describeUserAgent(token.userAgent) === label);
  }

  async notify(userId: string, kind: SecurityNoticeKind, meta: { ip?: string | null; userAgent?: string | null } = {}): Promise<void> {
    try {
      const user = await this.prisma.client.user.findFirst({
        where: { id: userId, deletedAt: null },
        select: { email: true, firstName: true, tenantId: true, tenant: { select: { name: true, settings: true } } },
      });
      if (!user) return;
      const copy = COPY[kind];
      const context = requestContext.get();
      const ip = meta.ip ?? context?.ip ?? null;
      const userAgent = meta.userAgent ?? context?.userAgent ?? null;
      const timeZone = timezoneOf(user.tenant.settings) ?? 'Asia/Kolkata';
      await this.mail.enqueue({
        to: user.email,
        subject: copy.subject,
        template: 'security-alert',
        context: {
          firstName: user.firstName,
          heading: copy.heading,
          body: copy.body,
          preheader: copy.body.charAt(0).toUpperCase() + copy.body.slice(1),
          rows: [
            { label: 'Workspace', value: user.tenant.name },
            { label: 'When', value: formatWhen(new Date(), timeZone) },
            ...(userAgent ? [{ label: 'Browser', value: describeUserAgent(userAgent) }] : []),
            ...(ip ? [{ label: 'IP address', value: ip }] : []),
          ],
          securityUrl: `${this.config.get('appUrl', { infer: true })}/settings/security`,
        },
        tenantId: user.tenantId,
      });
    } catch (error) {
      this.logger.warn(`Security notice ${kind} for ${userId} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

function timezoneOf(settings: unknown): string | null {
  const value = (settings as { timezone?: unknown } | null)?.timezone;
  return typeof value === 'string' && value ? value : null;
}

function formatWhen(at: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone, timeZoneName: 'short' }).format(at);
  } catch {
    return at.toISOString();
  }
}
