import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma } from '@prisma/client';

import { requestContext } from '@/common/request-context';
import type { AppConfig } from '@/config/configuration';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { EntitlementService } from '@/modules/entitlements/entitlement.service';

import { BillingNoticesService, type BillingNotice } from './billing-notices.service';
import { PaymentProviderRegistry, providerIdOf } from './providers/provider-registry';

const DAY_MS = 86_400_000;
/** Dunning reminders, in days after the first failed payment. */
const DUNNING_DAYS = [3, 6] as const;
/** Deferred (Razorpay) cancellations are sent to the provider this long before the period ends. */
const DEFERRED_CANCEL_LEAD_MS = DAY_MS;
/** Warning period between scheduling and deleting a long-suspended workspace. */
const DELETION_NOTICE_DAYS = 14;

export interface LifecycleResult {
  checked: number;
  reminders: number;
  suspended: number;
  deletionsScheduled: number;
  changesApplied: number;
  cancellationsSent: number;
}

type Sub = Prisma.SubscriptionGetPayload<{ include: { plan: true; tenant: { select: { id: true; status: true; suspendedReason: true; isPlatform: true; deletionScheduledAt: true } } } }>;

/**
 * The billing clock (docs/PHASE-5-PLAN.md §3.3), run hourly by the `billing`
 * worker. Idempotent: each reminder is recorded in
 * `Subscription.remindersSent`, so a sweep that runs twice, or late, sends
 * nothing twice.
 *
 *   trial      reminders on trial days 7, 11, 13; "trial ended" once
 *   past due   reminders on days 3 and 6; read-only after the grace period
 *   read-only  suspended (`suspendedReason = 'billing'`) after 30 days
 *   suspended  deletion scheduled after 90 days, with 14 days' notice;
 *              the deletion itself is Module 4's workspace deletion
 *   pending    downgrades apply when their date comes
 *   deferred   Razorpay cancellations are sent in the last day of the period
 */
@Injectable()
export class BillingLifecycleService {
  private readonly logger = new Logger(BillingLifecycleService.name);
  private readonly windows: Pick<AppConfig['billing'], 'trialReminderDays' | 'pastDueGraceDays' | 'suspendAfterDays' | 'deleteAfterDays'>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly providers: PaymentProviderRegistry,
    private readonly entitlements: EntitlementService,
    private readonly notices: BillingNoticesService,
    config: ConfigService<AppConfig, true>,
  ) {
    const billing = config.get('billing', { infer: true });
    this.windows = {
      trialReminderDays: billing.trialReminderDays,
      pastDueGraceDays: billing.pastDueGraceDays,
      suspendAfterDays: billing.suspendAfterDays,
      deleteAfterDays: billing.deleteAfterDays,
    };
  }

  async sweep(now: Date = new Date()): Promise<LifecycleResult> {
    const result: LifecycleResult = { checked: 0, reminders: 0, suspended: 0, deletionsScheduled: 0, changesApplied: 0, cancellationsSent: 0 };
    // Cross-tenant by nature: every subscription that is not simply paid up.
    const subs = (await this.prisma.asSystem(() =>
      this.prisma.client.subscription.findMany({
        where: {
          tenant: { isPlatform: false, deletedAt: null },
          OR: [
            { status: { in: ['TRIALING', 'PAST_DUE', 'UNPAID', 'CANCELED', 'PAUSED'] } },
            { pendingChangeAt: { lte: now } },
            { cancelAtPeriodEnd: true },
          ],
        },
        include: { plan: true, tenant: { select: { id: true, status: true, suspendedReason: true, isPlatform: true, deletionScheduledAt: true } } },
        take: 5_000,
      }),
    )) as Sub[];

    for (const sub of subs) {
      result.checked += 1;
      try {
        await this.step(sub, now, result);
      } catch (error) {
        this.logger.warn(`Lifecycle step failed for ${sub.tenantId}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (result.reminders || result.suspended || result.deletionsScheduled || result.changesApplied || result.cancellationsSent) {
      this.logger.log(
        `Billing lifecycle: ${result.reminders} reminders, ${result.suspended} suspended, ${result.deletionsScheduled} deletions scheduled, ${result.changesApplied} changes, ${result.cancellationsSent} cancellations`,
      );
    }
    return result;
  }

  private async step(sub: Sub, now: Date, result: LifecycleResult): Promise<void> {
    const sent = new Set(sub.remindersSent);
    const marks: string[] = [];
    const notices: BillingNotice[] = [];
    const update: Prisma.SubscriptionUncheckedUpdateInput = {};
    let tenantUpdate: Prisma.TenantUpdateInput | null = null;
    const claim = (marker: string, notice: BillingNotice) => {
      if (sent.has(marker)) return;
      sent.add(marker);
      marks.push(marker);
      notices.push(notice);
    };

    // 1. Pending downgrade / seat reduction falls due.
    if (sub.pendingChangeAt && sub.pendingChangeAt.getTime() <= now.getTime()) {
      const version = sub.pendingPlanVersionId
        ? await this.prisma.asSystem(() => this.prisma.client.planVersion.findUnique({ where: { id: sub.pendingPlanVersionId as string } }))
        : null;
      Object.assign(update, {
        ...(version ? { planId: version.planId, planVersionId: version.id } : {}),
        ...(sub.pendingSeats ? { seats: sub.pendingSeats } : {}),
        ...(sub.pendingInterval ? { interval: sub.pendingInterval } : {}),
        pendingPlanVersionId: null,
        pendingSeats: null,
        pendingInterval: null,
        pendingChangeAt: null,
      });
      result.changesApplied += 1;
      notices.push({
        kind: 'subscription.changed',
        title: 'Your plan change is now in effect',
        body: 'the plan change you scheduled has taken effect from this billing period.',
      });
    }

    // 2. Deferred provider cancellation (Razorpay).
    const providerId = providerIdOf(sub.provider);
    if (
      sub.cancelAtPeriodEnd &&
      providerId &&
      sub.providerSubscriptionId &&
      !sent.has('cancel:sent') &&
      sub.currentPeriodEnd &&
      sub.currentPeriodEnd.getTime() - DEFERRED_CANCEL_LEAD_MS <= now.getTime()
    ) {
      const provider = this.providers.get(providerId);
      if (provider.cancelMode === 'deferred') {
        await provider.cancel(sub.providerSubscriptionId);
        sent.add('cancel:sent');
        marks.push('cancel:sent');
        result.cancellationsSent += 1;
      }
    }

    // 3. Trial reminders and the end of the trial (including super-admin extensions).
    const trialEndsAt =
      sub.status === 'TRIALING'
        ? await this.entitlements.get(sub.tenantId).then((value) => (value.trialEndsAt ? new Date(value.trialEndsAt) : sub.trialEndsAt))
        : null;
    if (sub.status === 'TRIALING' && trialEndsAt) {
      const trialStart = sub.createdAt.getTime();
      const left = Math.ceil((trialEndsAt.getTime() - now.getTime()) / DAY_MS);
      for (const day of this.windows.trialReminderDays) {
        if (now.getTime() >= trialStart + day * DAY_MS && left > 0) {
          claim(`trial:${day}`, {
            kind: 'trial.reminder',
            title: `Your TalentFlow trial ends in ${left} day${left === 1 ? '' : 's'}`,
            body: `your free trial of the ${sub.plan.name} plan ends in ${left} day${left === 1 ? '' : 's'}. Choose a plan to keep everything working without interruption.`,
            ctaLabel: 'Choose a plan',
          });
        }
      }
      if (left <= 0) {
        claim('trial:ended', {
          kind: 'trial.ended',
          title: 'Your free trial has ended',
          body: 'your workspace is now read-only: you can still see and export everything. Choose a plan to keep working.',
          ctaLabel: 'Choose a plan',
        });
      }
    }

    // 4. Dunning.
    if ((sub.status === 'PAST_DUE' || sub.status === 'UNPAID') && sub.pastDueSince) {
      const days = (now.getTime() - sub.pastDueSince.getTime()) / DAY_MS;
      for (const day of DUNNING_DAYS) {
        if (days >= day && days < this.windows.pastDueGraceDays) {
          claim(`dunning:${day}`, {
            kind: 'dunning.reminder',
            title: 'Action needed: your payment is overdue',
            body: `we still couldn't charge your payment method. Your workspace becomes read-only in ${Math.max(1, Math.ceil(this.windows.pastDueGraceDays - days))} day(s) unless the payment goes through.`,
            ctaLabel: 'Update payment method',
          });
        }
      }
      if (days >= this.windows.pastDueGraceDays) {
        claim('readonly:past_due', {
          kind: 'workspace.read_only',
          title: 'Your workspace is now read-only',
          body: 'the overdue payment wasn’t received, so your workspace is read-only. Nothing has been deleted: pay the open amount to carry on.',
          ctaLabel: 'Pay now',
        });
      }
    }

    // 5. Read-only → suspended → deletion scheduled.
    const readOnlySince = this.readOnlySince(sub, trialEndsAt, now);
    if (readOnlySince && sub.tenant.status !== 'SUSPENDED') {
      if (now.getTime() - readOnlySince.getTime() >= this.windows.suspendAfterDays * DAY_MS) {
        tenantUpdate = { status: 'SUSPENDED', suspendedAt: now, suspendedReason: 'billing' };
        result.suspended += 1;
        claim('suspended', {
          kind: 'workspace.suspended',
          title: 'Your workspace has been suspended',
          body: `it has been read-only for ${this.windows.suspendAfterDays} days. Admins can still sign in to pay and export data; everything else is paused.`,
          ctaLabel: 'Restore access',
        });
      }
    }
    if (sub.tenant.status === 'SUSPENDED' && sub.tenant.suspendedReason === 'billing' && !sub.tenant.deletionScheduledAt) {
      const suspendedAt = await this.prisma.asSystem(() =>
        this.prisma.client.tenant.findUnique({ where: { id: sub.tenantId }, select: { suspendedAt: true } }),
      );
      if (suspendedAt?.suspendedAt && now.getTime() - suspendedAt.suspendedAt.getTime() >= this.windows.deleteAfterDays * DAY_MS) {
        const deleteOn = new Date(now.getTime() + DELETION_NOTICE_DAYS * DAY_MS);
        tenantUpdate = { ...(tenantUpdate ?? {}), deletionScheduledAt: deleteOn };
        result.deletionsScheduled += 1;
        claim('deletion:scheduled', {
          kind: 'workspace.deletion_scheduled',
          title: 'Your workspace will be deleted',
          body: `it has been suspended for ${this.windows.deleteAfterDays} days. Unless the subscription is restored, it will be permanently deleted on ${deleteOn.toISOString().slice(0, 10)}. Export anything you need before then.`,
          ctaLabel: 'Restore or export',
        });
      }
    }

    if (marks.length === 0 && Object.keys(update).length === 0 && !tenantUpdate) return;
    result.reminders += notices.filter((notice) => notice.kind !== 'subscription.changed').length;
    await requestContext.runInTenant(sub.tenantId, () =>
      this.prisma.client.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`billing:${sub.tenantId}`}))`;
        const fresh = await tx.subscription.findFirst({ select: { remindersSent: true } });
        await tx.subscription.update({
          where: { id: sub.id },
          data: { ...update, remindersSent: [...new Set([...(fresh?.remindersSent ?? []), ...marks])] },
        });
        if (tenantUpdate) await tx.tenant.update({ where: { id: sub.tenantId }, data: tenantUpdate });
      }),
    );
    await this.entitlements.invalidate(sub.tenantId);
    for (const notice of notices) await this.notices.send(sub.tenantId, notice);
  }

  /** When the workspace went read-only, if it is. Mirrors `deriveAccess`. */
  private readOnlySince(sub: Sub, trialEndsAt: Date | null, now: Date): Date | null {
    switch (sub.status) {
      case 'TRIALING':
        return trialEndsAt && trialEndsAt.getTime() <= now.getTime() ? trialEndsAt : null;
      case 'PAST_DUE':
      case 'UNPAID': {
        if (!sub.pastDueSince) return null;
        // Unpaid: the provider has given up retrying, so read-only starts at once.
        if (sub.status === 'UNPAID') return sub.pastDueSince;
        const since = new Date(sub.pastDueSince.getTime() + this.windows.pastDueGraceDays * DAY_MS);
        return since.getTime() <= now.getTime() ? since : null;
      }
      case 'CANCELED':
        if (!sub.currentPeriodEnd) return sub.canceledAt;
        return sub.currentPeriodEnd.getTime() <= now.getTime() ? sub.currentPeriodEnd : null;
      case 'PAUSED':
        return sub.updatedAt;
      default:
        return null;
    }
  }
}
