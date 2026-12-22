import { createHash } from 'node:crypto';

import { InjectQueue } from '@nestjs/bullmq';
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ERROR_CODES, type PaymentProviderId, type WebhookEventItem, type WebhookEventQuery } from '@talentflow/types';
import { Prisma, type SubscriptionStatus } from '@prisma/client';
import type { Queue } from 'bullmq';

import { AppError, NotFoundError } from '@/common/errors/domain-errors';
import { requestContext } from '@/common/request-context';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { QUEUE_NAMES, type BillingJob } from '@/infra/queue/queue.constants';
import { EntitlementService } from '@/modules/entitlements/entitlement.service';

import { BillingNoticesService, type BillingNotice } from './billing-notices.service';
import { InvoicesService } from './invoices.service';
import { addInterval } from './providers/fake.provider';
import { sanitizePayload, WebhookSignatureError, type NormalizedEvent, type ProviderSubscription } from './providers/payment-provider';
import { PaymentProviderRegistry, PROVIDER_ENUM, providerIdOf } from './providers/provider-registry';

export const WEBHOOK_JOB_OPTIONS = {
  attempts: 5,
  backoff: { type: 'exponential' as const, delay: 5_000 },
  removeOnComplete: 1_000,
  removeOnFail: 1_000,
};

const STATUS_MAP: Record<ProviderSubscription['status'], SubscriptionStatus | null> = {
  trialing: 'ACTIVE',
  active: 'ACTIVE',
  past_due: 'PAST_DUE',
  unpaid: 'UNPAID',
  paused: 'PAUSED',
  canceled: 'CANCELED',
  incomplete: null,
};

type Outcome = { status: 'processed' | 'ignored'; reason?: string; tenantId: string | null; notices: BillingNotice[] };

/** Dates in a normalized event survive the JSON round trip as strings. */
function revive(event: NormalizedEvent): NormalizedEvent {
  const date = (value: unknown) => (value ? new Date(value as string) : null);
  return {
    ...event,
    occurredAt: new Date(event.occurredAt),
    payment: event.payment
      ? { ...event.payment, periodStart: date(event.payment.periodStart), periodEnd: date(event.payment.periodEnd) }
      : undefined,
    subscription: event.subscription
      ? {
          ...event.subscription,
          currentPeriodStart: date(event.subscription.currentPeriodStart),
          currentPeriodEnd: date(event.subscription.currentPeriodEnd),
        }
      : undefined,
  };
}

const money = (minor: number, currency: string) =>
  new Intl.NumberFormat(currency === 'INR' ? 'en-IN' : 'en-US', { style: 'currency', currency }).format(minor / 100);

/**
 * Provider webhooks (docs/PHASE-5-PLAN.md §3.2).
 *
 * `receive`: verify the signature over the raw bytes, store the event once
 * (`(provider, eventId)` is unique, so a re-delivery is acknowledged and
 * skipped), queue it. `process` (the `billing` worker): apply it under a
 * per-workspace advisory lock, ignoring any state change older than the
 * newest one already applied (`Subscription.providerUpdatedAt`), so events
 * that arrive out of order never move a subscription backwards. Payments are
 * facts and are always invoiced, whatever their order.
 */
@Injectable()
export class BillingEventsService {
  private readonly logger = new Logger(BillingEventsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly providers: PaymentProviderRegistry,
    private readonly invoices: InvoicesService,
    private readonly entitlements: EntitlementService,
    private readonly notices: BillingNoticesService,
    @InjectQueue(QUEUE_NAMES.billing) private readonly queue: Queue<BillingJob>,
  ) {}

  async receive(
    providerId: string,
    rawBody: Buffer | undefined,
    headers: Record<string, string | string[] | undefined>,
  ): Promise<{ received: true; duplicate: boolean }> {
    const provider = this.providers.forWebhook(providerId);
    if (!provider) throw new NotFoundError('Webhook endpoint', providerId);
    if (!rawBody || rawBody.length === 0) {
      throw new AppError('Empty webhook body', { status: HttpStatus.BAD_REQUEST, code: ERROR_CODES.VALIDATION_FAILED });
    }

    let raw: unknown;
    try {
      raw = provider.verifyWebhook(rawBody, headers);
    } catch (error) {
      if (error instanceof WebhookSignatureError || error instanceof SyntaxError) {
        this.logger.warn(`Rejected ${providerId} webhook: ${error.message}`);
        throw new AppError('Invalid webhook signature', { status: HttpStatus.BAD_REQUEST, code: ERROR_CODES.VALIDATION_FAILED });
      }
      throw error;
    }
    const event = provider.normalize(raw);

    // `BillingWebhookEvent` is a platform table: the tenant is not trusted until processing.
    const stored = await this.prisma.asSystem(async () => {
      const result = await this.prisma.client.billingWebhookEvent.createMany({
        data: [
          {
            provider: provider.id,
            eventId: event.eventId,
            type: event.type,
            occurredAt: event.occurredAt,
            tenantId: event.tenantId,
            status: event.kind === 'ignored' ? 'ignored' : 'received',
            payload: { event: sanitizePayload(raw), normalized: event } as unknown as Prisma.InputJsonValue,
            payloadHash: createHash('sha256').update(rawBody).digest('hex'),
          },
        ],
        skipDuplicates: true,
      });
      if (result.count === 0) return null;
      return this.prisma.client.billingWebhookEvent.findUniqueOrThrow({
        where: { provider_eventId: { provider: provider.id, eventId: event.eventId } },
        select: { id: true, status: true },
      });
    });

    if (!stored) return { received: true, duplicate: true };
    if (stored.status === 'received') await this.enqueue(stored.id);
    return { received: true, duplicate: false };
  }

  async enqueue(eventRowId: string, suffix = ''): Promise<void> {
    await this.queue.add('webhook', { kind: 'webhook', eventId: eventRowId }, { ...WEBHOOK_JOB_OPTIONS, jobId: `webhook-${eventRowId}${suffix}` });
  }

  /** The worker's handler. Throws to let BullMQ retry; the last failure is dead-lettered. */
  async process(eventRowId: string): Promise<Outcome['status'] | 'skipped'> {
    const row = await this.prisma.asSystem(() => this.prisma.client.billingWebhookEvent.findUnique({ where: { id: eventRowId } }));
    if (!row) return 'skipped';
    if (row.status === 'processed' || row.status === 'ignored') return 'skipped';
    const event = revive((row.payload as unknown as { normalized: NormalizedEvent }).normalized);

    try {
      const outcome = await this.apply(event);
      await this.prisma.asSystem(() =>
        this.prisma.client.billingWebhookEvent.update({
          where: { id: row.id },
          data: {
            status: outcome.status,
            error: outcome.reason ?? null,
            attempts: { increment: 1 },
            processedAt: new Date(),
            tenantId: outcome.tenantId ?? row.tenantId,
          },
        }),
      );
      if (outcome.tenantId) {
        await this.entitlements.invalidate(outcome.tenantId);
        for (const notice of outcome.notices) await this.notices.send(outcome.tenantId, notice);
      }
      return outcome.status;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await this.prisma.asSystem(() =>
        this.prisma.client.billingWebhookEvent.update({
          where: { id: row.id },
          data: { status: 'failed', error: message.slice(0, 500), attempts: { increment: 1 } },
        }),
      );
      throw error;
    }
  }

  /** Super admin: put a stored event through the handler again. */
  async replay(eventRowId: string): Promise<{ queued: true }> {
    const row = await this.prisma.asSystem(() =>
      this.prisma.client.billingWebhookEvent.update({
        where: { id: eventRowId },
        data: { status: 'received', error: null, processedAt: null },
        select: { id: true },
      }),
    ).catch((error: unknown) => {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
        throw new NotFoundError('Webhook event', eventRowId);
      }
      throw error;
    });
    await this.enqueue(row.id, `-replay-${Date.now()}`);
    return { queued: true };
  }

  async list(query: WebhookEventQuery): Promise<{ items: WebhookEventItem[]; total: number }> {
    const where: Prisma.BillingWebhookEventWhereInput = {
      ...(query.status ? { status: query.status } : {}),
      ...(query.provider ? { provider: query.provider } : {}),
    };
    const [rows, total] = await this.prisma.asSystem(() =>
      Promise.all([
        this.prisma.client.billingWebhookEvent.findMany({
          where,
          orderBy: { receivedAt: 'desc' },
          skip: (query.page - 1) * query.pageSize,
          take: query.pageSize,
          select: {
            id: true,
            provider: true,
            eventId: true,
            type: true,
            status: true,
            attempts: true,
            error: true,
            tenantId: true,
            occurredAt: true,
            receivedAt: true,
            processedAt: true,
          },
        }),
        this.prisma.client.billingWebhookEvent.count({ where }),
      ]),
    );
    return {
      total,
      items: rows.map((row) => ({
        ...row,
        occurredAt: row.occurredAt.toISOString(),
        receivedAt: row.receivedAt.toISOString(),
        processedAt: row.processedAt?.toISOString() ?? null,
      })),
    };
  }

  // ---------------------------------------------------------------------------

  /** Which workspace an event is about: our metadata first, then the provider ids we stored. */
  private async resolveTenant(event: NormalizedEvent): Promise<string | null> {
    const enumValue = PROVIDER_ENUM[event.provider];
    return this.prisma.asSystem(async () => {
      if (event.tenantId) {
        const tenant = await this.prisma.client.tenant.findUnique({ where: { id: event.tenantId }, select: { id: true } });
        if (tenant) return tenant.id;
      }
      if (event.subscriptionId) {
        const sub = await this.prisma.client.subscription.findFirst({
          where: { provider: enumValue, providerSubscriptionId: event.subscriptionId },
          select: { tenantId: true },
        });
        if (sub) return sub.tenantId;
      }
      if (event.customerId) {
        const sub = await this.prisma.client.subscription.findFirst({
          where: { provider: enumValue, providerCustomerId: event.customerId },
          select: { tenantId: true },
        });
        if (sub) return sub.tenantId;
      }
      return null;
    });
  }

  async apply(event: NormalizedEvent): Promise<Outcome> {
    if (event.kind === 'ignored') return { status: 'ignored', reason: 'event type not used', tenantId: event.tenantId, notices: [] };
    const tenantId = await this.resolveTenant(event);
    if (!tenantId) return { status: 'ignored', reason: 'no workspace matches this event', tenantId: null, notices: [] };
    const providerEnum = PROVIDER_ENUM[event.provider];

    return requestContext.runInTenant(tenantId, () =>
      this.prisma.client.$transaction(
        async (tx) => {
          // One billing change per workspace at a time (webhooks, lifecycle sweep, user actions).
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`billing:${tenantId}`}))`;
          const sub = await tx.subscription.findFirst({ include: { plan: true } });
          if (!sub) return { status: 'ignored' as const, reason: 'workspace has no subscription', tenantId, notices: [] };

          // A subscription already linked to another provider subscription is not moved by stray events.
          if (
            event.subscriptionId &&
            sub.providerSubscriptionId &&
            sub.providerSubscriptionId !== event.subscriptionId &&
            event.kind !== 'checkout_completed' &&
            event.kind !== 'addon_paid'
          ) {
            return { status: 'ignored' as const, reason: 'event is for a superseded subscription', tenantId, notices: [] };
          }

          const stale = Boolean(sub.providerUpdatedAt && event.occurredAt.getTime() < sub.providerUpdatedAt.getTime());
          const newest = stale ? sub.providerUpdatedAt : event.occurredAt;
          const notices: BillingNotice[] = [];
          const db = tx as unknown as Prisma.TransactionClient;

          switch (event.kind) {
            case 'checkout_completed': {
              const data: Prisma.SubscriptionUncheckedUpdateInput = {
                provider: providerEnum,
                providerSubscriptionId: event.subscriptionId ?? sub.providerSubscriptionId,
                providerCustomerId: event.customerId ?? sub.providerCustomerId,
                cancelAtPeriodEnd: false,
                canceledAt: null,
                pendingPlanVersionId: null,
                pendingSeats: null,
                pendingInterval: null,
                pendingChangeAt: null,
              };
              if (event.meta?.planCode) {
                const plan = await tx.plan.findUnique({
                  where: { code: event.meta.planCode },
                  include: { versions: { where: { status: 'active' }, orderBy: { version: 'desc' }, take: 1 } },
                });
                if (plan) {
                  data.planId = plan.id;
                  data.planVersionId = plan.versions[0]?.id ?? null;
                }
              }
              if (event.meta?.interval) data.interval = event.meta.interval === 'year' ? 'YEARLY' : 'MONTHLY';
              if (event.meta?.seats) data.seats = event.meta.seats;
              if (event.meta?.coupon) {
                const coupon = await tx.coupon.findUnique({ where: { code: event.meta.coupon } });
                if (coupon) {
                  const redeemed = await tx.couponRedemption.createMany({ data: [{ tenantId, couponId: coupon.id }], skipDuplicates: true });
                  if (redeemed.count > 0) await tx.coupon.update({ where: { id: coupon.id }, data: { redeemedCount: { increment: 1 } } });
                  data.couponCode = coupon.code;
                }
              }
              await tx.subscription.update({ where: { id: sub.id }, data });
              return { status: 'processed' as const, tenantId, notices };
            }

            case 'subscription_activated':
            case 'subscription_updated': {
              if (stale) return { status: 'ignored' as const, reason: 'older than the state already applied', tenantId, notices };
              const state = event.subscription ?? {};
              const status = state.status ? STATUS_MAP[state.status] : null;
              const provider = this.providers.get(event.provider);
              const data: Prisma.SubscriptionUncheckedUpdateInput = { providerUpdatedAt: newest };
              if (status) {
                data.status = status;
                if (status === 'ACTIVE') data.pastDueSince = null;
                if (status === 'PAST_DUE' && !sub.pastDueSince) data.pastDueSince = event.occurredAt;
              }
              if (state.currentPeriodStart) data.currentPeriodStart = state.currentPeriodStart;
              if (state.currentPeriodEnd) data.currentPeriodEnd = state.currentPeriodEnd;
              // Razorpay never reports a scheduled cancel (we defer it), so its flag stays ours.
              if (provider.cancelMode === 'provider' && state.cancelAtPeriodEnd !== undefined) data.cancelAtPeriodEnd = state.cancelAtPeriodEnd;
              // While a downgrade is pending the seat count is ours until it applies.
              const pending = sub.pendingChangeAt && sub.pendingChangeAt.getTime() > Date.now();
              if (state.seats && event.provider !== 'razorpay' && !pending) data.seats = state.seats;
              if (event.subscriptionId && !sub.providerSubscriptionId) data.providerSubscriptionId = event.subscriptionId;
              await tx.subscription.update({ where: { id: sub.id }, data });
              if (status === 'ACTIVE') await this.reinstate(db, tenantId);
              return { status: 'processed' as const, tenantId, notices };
            }

            case 'payment_succeeded': {
              const payment = event.payment;
              if (!payment) return { status: 'ignored' as const, reason: 'payment event without a payment', tenantId, notices };
              const periodEnd = payment.periodEnd ?? event.subscription?.currentPeriodEnd ?? null;
              const data: Prisma.SubscriptionUncheckedUpdateInput = {};
              if (!stale) {
                Object.assign(data, {
                  status: 'ACTIVE' as const,
                  pastDueSince: null,
                  providerUpdatedAt: newest,
                  provider: providerEnum,
                  remindersSent: sub.remindersSent.filter((marker) => !/^(dunning|readonly|suspended|deletion|trial)/.test(marker)),
                });
              }
              if (periodEnd && (!sub.currentPeriodEnd || periodEnd.getTime() > sub.currentPeriodEnd.getTime())) {
                data.currentPeriodStart = payment.periodStart ?? sub.currentPeriodEnd ?? event.occurredAt;
                data.currentPeriodEnd = periodEnd;
              }
              if (event.subscriptionId && !sub.providerSubscriptionId) data.providerSubscriptionId = event.subscriptionId;
              if (Object.keys(data).length > 0) await tx.subscription.update({ where: { id: sub.id }, data });

              const interval = sub.interval === 'YEARLY' ? 'annual' : 'monthly';
              const invoice = await this.invoices.issueInTransaction(db, {
                tenantId,
                subscriptionId: sub.id,
                provider: providerEnum,
                paymentId: payment.paymentId,
                providerInvoiceId: payment.invoiceId,
                amountMinor: payment.amountMinor,
                currency: payment.currency,
                description: `TalentFlow ${sub.plan.name} plan, ${sub.seats} seat${sub.seats === 1 ? '' : 's'}, ${interval}`,
                periodStart: payment.periodStart,
                periodEnd: payment.periodEnd,
                paidAt: event.occurredAt,
              });
              if (!stale) await this.reinstate(db, tenantId);
              if (invoice.created) {
                notices.push({
                  kind: 'payment.succeeded',
                  title: `Payment received: ${money(payment.amountMinor, payment.currency)}`,
                  body: `thanks, we received ${money(payment.amountMinor, payment.currency)} for your ${sub.plan.name} plan. Your invoice is on the Billing page.`,
                  ctaLabel: 'View invoice',
                });
              }
              return { status: 'processed' as const, tenantId, notices };
            }

            case 'payment_failed': {
              if (stale) return { status: 'ignored' as const, reason: 'older than the state already applied', tenantId, notices };
              await tx.subscription.update({
                where: { id: sub.id },
                data: {
                  status: event.subscription?.status === 'unpaid' ? 'UNPAID' : 'PAST_DUE',
                  pastDueSince: sub.pastDueSince ?? event.occurredAt,
                  providerUpdatedAt: newest,
                },
              });
              if (!sub.pastDueSince) {
                notices.push({
                  kind: 'payment.failed',
                  title: 'Your payment didn’t go through',
                  body: `we couldn't charge your payment method for the ${sub.plan.name} plan. We'll retry over the next few days; update your payment method to avoid any interruption.`,
                  ctaLabel: 'Update payment method',
                });
              }
              return { status: 'processed' as const, tenantId, notices };
            }

            case 'subscription_canceled': {
              if (stale) return { status: 'ignored' as const, reason: 'older than the state already applied', tenantId, notices };
              await tx.subscription.update({
                where: { id: sub.id },
                data: {
                  status: 'CANCELED',
                  canceledAt: event.occurredAt,
                  cancelAtPeriodEnd: false,
                  providerUpdatedAt: newest,
                  currentPeriodEnd: event.subscription?.currentPeriodEnd ?? sub.currentPeriodEnd,
                },
              });
              notices.push({
                kind: 'subscription.canceled',
                title: 'Your subscription has ended',
                body: 'your workspace is now read-only. Everything you added is still here, and you can export it or choose a plan at any time.',
                ctaLabel: 'Choose a plan',
              });
              return { status: 'processed' as const, tenantId, notices };
            }

            case 'addon_paid': {
              const addOnId = event.meta?.addOnId;
              const payment = event.payment;
              if (!addOnId || !payment) return { status: 'ignored' as const, reason: 'add-on event without an add-on', tenantId, notices };
              const addOn = await tx.tenantAddOn.findFirst({ where: { id: addOnId }, include: { pack: true } });
              if (!addOn) return { status: 'ignored' as const, reason: 'unknown add-on', tenantId, notices };
              if (addOn.status === 'pending') {
                const startsAt = event.occurredAt;
                const endsAt =
                  addOn.pack.term === 'month'
                    ? sub.currentPeriodEnd && sub.currentPeriodEnd.getTime() > startsAt.getTime()
                      ? sub.currentPeriodEnd
                      : addInterval(startsAt, 'month')
                    : null;
                await tx.tenantAddOn.update({ where: { id: addOn.id }, data: { status: 'active', startsAt, endsAt, providerRef: payment.paymentId } });
              }
              await this.invoices.issueInTransaction(db, {
                tenantId,
                subscriptionId: sub.id,
                provider: providerEnum,
                paymentId: payment.paymentId,
                providerInvoiceId: payment.invoiceId,
                amountMinor: payment.amountMinor,
                currency: payment.currency,
                description: addOn.pack.name,
                periodStart: null,
                periodEnd: null,
                paidAt: event.occurredAt,
              });
              return { status: 'processed' as const, tenantId, notices };
            }

            default:
              return { status: 'ignored' as const, reason: 'event type not used', tenantId, notices };
          }
        },
        { timeout: 20_000 },
      ),
    );
  }

  /** A paid workspace that the lifecycle had suspended for non-payment is restored. */
  private async reinstate(tx: Prisma.TransactionClient, tenantId: string): Promise<void> {
    const tenant = await tx.tenant.findUnique({ where: { id: tenantId }, select: { status: true, suspendedReason: true } });
    if (!tenant) return;
    if (tenant.status === 'TRIAL' || tenant.status === 'PAST_DUE' || (tenant.status === 'SUSPENDED' && tenant.suspendedReason === 'billing')) {
      await tx.tenant.update({
        where: { id: tenantId },
        data: { status: 'ACTIVE', suspendedAt: null, suspendedReason: null, deletionScheduledAt: null },
      });
    }
  }

  /** For callers that need to know which provider a subscription is on. */
  providerOf(value: string | null | undefined): PaymentProviderId | null {
    return providerIdOf(value);
  }
}
