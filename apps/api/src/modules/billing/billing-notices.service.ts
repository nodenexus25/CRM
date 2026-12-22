import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { requestContext } from '@/common/request-context';
import type { AppConfig } from '@/config/configuration';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { EmailQueueService } from '@/infra/queue/email-queue.service';
import { UsageService } from '@/modules/entitlements/usage.service';

export type BillingNoticeKind =
  | 'trial.reminder'
  | 'trial.ended'
  | 'payment.succeeded'
  | 'payment.failed'
  | 'dunning.reminder'
  | 'workspace.read_only'
  | 'workspace.suspended'
  | 'workspace.deletion_scheduled'
  | 'subscription.canceled'
  | 'subscription.changed';

export interface BillingNotice {
  kind: BillingNoticeKind;
  title: string;
  body: string;
  ctaLabel?: string;
  /** In-app path; defaults to the billing page. */
  link?: string;
}

/**
 * Billing emails and in-app notices to everyone who can manage billing
 * (`billing:manage`), plus the billing contact on file when it is a different
 * address. A failed notice is logged and never fails the billing change that
 * triggered it.
 */
@Injectable()
export class BillingNoticesService {
  private readonly logger = new Logger(BillingNoticesService.name);
  private readonly appUrl: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly email: EmailQueueService,
    private readonly usage: UsageService,
    config: ConfigService<AppConfig, true>,
  ) {
    this.appUrl = config.get('appUrl', { infer: true });
  }

  async send(tenantId: string, notice: BillingNotice): Promise<void> {
    try {
      await requestContext.runInTenant(tenantId, async () => {
        const link = notice.link ?? '/settings/billing';
        const [tenant, admins, details] = await Promise.all([
          this.prisma.client.tenant.findUnique({ where: { id: tenantId }, select: { name: true } }),
          this.usage.billingAdmins(),
          this.prisma.client.billingDetails.findFirst({ select: { email: true } }),
        ]);
        if (admins.length > 0) {
          await this.prisma.client.notification.createMany({
            data: admins.map((admin) => ({
              tenantId,
              userId: admin.id,
              type: `billing.${notice.kind}`,
              channel: 'IN_APP' as const,
              title: notice.title,
              body: notice.body,
              link,
            })),
          });
        }
        const recipients = new Map(admins.map((admin) => [admin.email.toLowerCase(), admin.firstName]));
        if (details?.email && !recipients.has(details.email.toLowerCase())) recipients.set(details.email.toLowerCase(), 'there');
        for (const [address, firstName] of recipients) {
          await this.email.enqueue({
            to: address,
            subject: notice.title,
            template: 'billing-notice',
            tenantId,
            context: {
              appName: 'TalentFlow',
              firstName,
              heading: notice.title,
              body: notice.body,
              ctaLabel: notice.ctaLabel ?? 'Open billing',
              ctaUrl: `${this.appUrl}${link}`,
              workspaceName: tenant?.name ?? 'your workspace',
              year: new Date().getUTCFullYear(),
            },
          });
        }
      });
    } catch (error) {
      this.logger.warn(`Billing notice ${notice.kind} for ${tenantId} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
