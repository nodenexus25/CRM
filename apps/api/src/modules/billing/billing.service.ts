import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  GST_STATE_CODES,
  LIMITS,
  type AddOnItem,
  type AddOnPurchaseRequest,
  type BillingCurrency,
  type BillingDetailsInput,
  type BillingDetailsView,
  type BillingIntervalKey,
  type BillingSummary,
  type CancelRequest,
  type CheckoutRequest,
  type CheckoutResponse,
  type CouponView,
  type LimitKey,
  type OverLimitItem,
  type PlanChangePreview,
  type PlanChangeRequest,
  type PlanLimits,
  type PlanPrice,
} from '@talentflow/types';
import type { BillingDetails, Coupon, Plan, PlanVersion, Prisma, Subscription } from '@prisma/client';

import { ConflictError, NotFoundError, ValidationError } from '@/common/errors/domain-errors';
import { requestContext } from '@/common/request-context';
import type { AppConfig } from '@/config/configuration';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { EntitlementService } from '@/modules/entitlements/entitlement.service';
import { priceForSeats } from '@/modules/entitlements/plan-catalog';
import { UsageMeter } from '@/modules/entitlements/usage-meter';

import { grossOf, percentOf, rateFor, taxTypeFor, type SellerTaxConfig } from './gst';
import { InvoicesService } from './invoices.service';
import type { PaymentProvider, ProviderPrice } from './providers/payment-provider';
import { PaymentProviderRegistry, PROVIDER_ENUM, providerIdOf } from './providers/provider-registry';

const DAY_MS = 86_400_000;
/** Level limits a downgrade is checked against (period limits simply reset). */
const DOWNGRADE_CHECKED: readonly LimitKey[] = ['seats', 'activeJobs', 'candidates', 'storageGb', 'scheduledReports', 'customDashboards'];

type SubscriptionWithPlan = Subscription & {
  plan: Plan & { versions: PlanVersion[] };
  planVersion: PlanVersion | null;
};

const toInterval = (value: string): BillingIntervalKey => (value === 'YEARLY' ? 'year' : 'month');
const fromInterval = (value: BillingIntervalKey) => (value === 'year' ? ('YEARLY' as const) : ('MONTHLY' as const));
const monthly = (amount: number, interval: BillingIntervalKey) => (interval === 'year' ? amount / 12 : amount);

function requireTenant(): string {
  const tenantId = requestContext.getOrThrow().tenantId;
  if (!tenantId) throw new ValidationError('No workspace selected.');
  return tenantId;
}

function priceOf(version: PlanVersion, currency: BillingCurrency, interval: BillingIntervalKey): PlanPrice {
  const price = (version.prices as unknown as PlanPrice[]).find((entry) => entry.currency === currency && entry.interval === interval);
  if (!price) throw new ValidationError(`This plan is not sold in ${currency} ${interval === 'year' ? 'annually' : 'monthly'}.`);
  return price;
}

/**
 * Self-serve billing (docs/PHASE-5-PLAN.md §3): checkout on the provider's
 * hosted page, plan and seat changes, cancellation, billing details, add-ons.
 * Every state the provider owns (paid, renewed, failed, cancelled) arrives by
 * webhook (`BillingEventsService`); what this service writes directly is the
 * state that is ours: billing details, pending downgrades, the cancel flag for
 * deferred providers, and plan switches during the trial.
 */
@Injectable()
export class BillingService {
  private readonly logger = new Logger(BillingService.name);
  private readonly appUrl: string;
  private readonly seller: SellerTaxConfig;

  constructor(
    private readonly prisma: PrismaService,
    private readonly providers: PaymentProviderRegistry,
    private readonly entitlements: EntitlementService,
    private readonly meter: UsageMeter,
    private readonly invoices: InvoicesService,
    config: ConfigService<AppConfig, true>,
  ) {
    this.appUrl = config.get('appUrl', { infer: true });
    this.seller = config.get('billing', { infer: true }).seller;
  }

  // ---------------------------------------------------------------------------
  // Read
  // ---------------------------------------------------------------------------

  async summary(): Promise<BillingSummary> {
    const sub = await this.subscription();
    const [details, addOns] = await Promise.all([
      this.prisma.client.billingDetails.findFirst(),
      this.prisma.client.tenantAddOn.findMany({
        where: { status: { in: ['pending', 'active'] } },
        include: { pack: true },
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
    ]);
    const currency = (sub?.currency ?? 'USD') as BillingCurrency;
    const version = sub ? this.versionOf(sub) : null;
    let amountMinor: number | null = null;
    if (sub && version) {
      try {
        amountMinor = priceForSeats(priceOf(version, currency, toInterval(sub.interval)), sub.seats);
      } catch {
        amountMinor = null;
      }
    }
    const providerId = providerIdOf(sub?.provider);
    const pendingPlan = sub?.pendingPlanVersionId
      ? await this.prisma.client.planVersion.findUnique({ where: { id: sub.pendingPlanVersionId }, include: { plan: true } })
      : null;
    return {
      provider: providerId ?? (sub ? 'manual' : null),
      status: sub?.status ?? null,
      planCode: sub?.plan.code ?? null,
      planName: sub?.plan.name ?? null,
      interval: sub ? toInterval(sub.interval) : null,
      currency,
      seats: sub?.seats ?? 0,
      amountMinor,
      trialEndsAt: sub?.trialEndsAt?.toISOString() ?? null,
      currentPeriodEnd: sub?.currentPeriodEnd?.toISOString() ?? null,
      cancelAtPeriodEnd: sub?.cancelAtPeriodEnd ?? false,
      pastDueSince: sub?.pastDueSince?.toISOString() ?? null,
      pending:
        sub && sub.pendingChangeAt
          ? {
              planCode: pendingPlan?.plan.code ?? null,
              seats: sub.pendingSeats,
              interval: sub.pendingInterval ? toInterval(sub.pendingInterval) : null,
              at: sub.pendingChangeAt.toISOString(),
            }
          : null,
      coupon: sub?.couponCode ?? null,
      details: details ? this.detailsView(details) : null,
      providers: this.providers.candidates(currency),
      hasPortal: providerId === 'stripe' && Boolean(sub?.providerCustomerId),
      addOns: addOns.map(
        (addOn): AddOnItem => ({
          id: addOn.id,
          packCode: addOn.pack.code,
          name: addOn.pack.name,
          limitKey: addOn.pack.limitKey,
          quantity: addOn.quantity,
          status: addOn.status as AddOnItem['status'],
          startsAt: addOn.startsAt.toISOString(),
          endsAt: addOn.endsAt?.toISOString() ?? null,
        }),
      ),
    };
  }

  async details(): Promise<BillingDetailsView | null> {
    const details = await this.prisma.client.billingDetails.findFirst();
    return details ? this.detailsView(details) : null;
  }

  async saveDetails(input: BillingDetailsInput): Promise<BillingDetailsView> {
    const tenantId = requireTenant();
    const data = {
      legalName: input.legalName,
      email: input.email.toLowerCase(),
      addressLine1: input.addressLine1 ?? null,
      addressLine2: input.addressLine2 ?? null,
      city: input.city ?? null,
      stateCode: input.country === 'IN' ? (input.stateCode ?? null) : null,
      state: input.country === 'IN' && input.stateCode ? (GST_STATE_CODES[input.stateCode] ?? null) : null,
      postalCode: input.postalCode ?? null,
      country: input.country,
      gstin: input.country === 'IN' && input.gstin ? input.gstin : null,
    };
    const saved = await this.prisma.client.billingDetails.upsert({
      where: { tenantId },
      update: data,
      create: { tenantId, ...data },
    });
    // The billing currency follows the country until the first payment fixes it.
    const sub = await this.prisma.client.subscription.findFirst({ select: { id: true, providerSubscriptionId: true } });
    if (sub && !sub.providerSubscriptionId) {
      await this.prisma.client.subscription.update({ where: { id: sub.id }, data: { currency: input.country === 'IN' ? 'INR' : 'USD' } });
    }
    return this.detailsView(saved);
  }

  listInvoices() {
    return this.invoices.list();
  }

  invoicePdf(invoiceId: string) {
    return this.invoices.downloadUrl(invoiceId);
  }

  async checkCoupon(code: string, planCode: string): Promise<CouponView> {
    const coupon = await this.findCoupon(code, planCode);
    return this.couponView(coupon);
  }

  // ---------------------------------------------------------------------------
  // Checkout
  // ---------------------------------------------------------------------------

  async checkout(input: CheckoutRequest): Promise<CheckoutResponse> {
    const tenantId = requireTenant();
    const sub = await this.requireSubscription();
    if (sub.providerSubscriptionId && ['ACTIVE', 'PAST_DUE'].includes(sub.status)) {
      throw new ConflictError('This workspace already has a paid subscription. Change the plan or seats instead.');
    }
    const currency = (input.currency ?? sub.currency) as BillingCurrency;
    const { plan, version } = await this.publicPlan(input.planCode);
    const price = priceOf(version, currency, input.interval);
    const usedSeats = await this.meter.usage(tenantId, 'seats');
    const limits = version.limits as PlanLimits;
    if (input.seats < usedSeats) {
      throw new ValidationError(`You have ${usedSeats} users; buy at least ${usedSeats} seats or remove users first.`, {
        field: 'seats',
        usage: usedSeats,
      });
    }
    if (limits.seats !== null && input.seats > limits.seats) {
      throw new ValidationError(`The ${plan.name} plan allows up to ${limits.seats} seats.`, { field: 'seats', limit: limits.seats });
    }

    const details = await this.prisma.client.billingDetails.findFirst();
    if (currency === 'INR' && !details?.stateCode) {
      throw new ValidationError('Add your billing details (with your state, for GST) before paying in INR.', { field: 'details' });
    }
    const provider = this.providers.forCurrency(currency);
    const coupon = input.coupon ? await this.findCoupon(input.coupon, plan.code) : null;
    const providerCouponId = coupon ? this.providerCouponId(provider, coupon) : null;
    const providerPrice = this.chargedPrice(provider, price, details);
    const amount = priceForSeats(providerPrice, input.seats);

    const tenant = await this.prisma.client.tenant.findUnique({ where: { id: tenantId }, select: { name: true } });
    const email = details?.email ?? (await this.adminEmail());
    const enumValue = PROVIDER_ENUM[provider.id];
    const customerId = await provider.ensureCustomer({
      tenantId,
      name: details?.legalName ?? tenant?.name ?? 'TalentFlow customer',
      email,
      existingId: sub.provider === enumValue ? sub.providerCustomerId : null,
    });
    await this.prisma.client.subscription.update({
      where: { id: sub.id },
      data: { provider: enumValue, providerCustomerId: customerId, currency },
    });

    const session = await provider.createCheckout({
      tenantId,
      tenantName: tenant?.name ?? '',
      customerId,
      email,
      planCode: plan.code,
      planName: plan.name,
      price: providerPrice,
      seats: input.seats,
      providerCouponId,
      couponCode: coupon?.code ?? null,
      discountMinor: coupon ? this.discountOf(coupon, amount, currency) : 0,
      successUrl: `${this.appUrl}/settings/billing?checkout=success`,
      cancelUrl: `${this.appUrl}/settings/billing?checkout=cancelled`,
    });
    this.logger.log(`Checkout ${session.sessionId} (${provider.id}) for ${tenantId}: ${plan.code} ${input.interval} × ${input.seats}`);
    return { provider: provider.id, url: session.url, sessionId: session.sessionId };
  }

  // ---------------------------------------------------------------------------
  // Plan and seat changes
  // ---------------------------------------------------------------------------

  async previewChange(input: PlanChangeRequest): Promise<PlanChangePreview> {
    return (await this.planChange(input)).preview;
  }

  async change(input: PlanChangeRequest): Promise<BillingSummary> {
    const tenantId = requireTenant();
    const { preview, sub, target } = await this.planChange(input);
    if (preview.kind === 'no_change') return this.summary();
    if (preview.kind === 'downgrade' && preview.overLimits.length > 0) {
      throw new ValidationError(
        `Remove what's over the new plan's limits first: ${preview.overLimits.map((item) => `${item.label} ${item.usage}/${item.newLimit}`).join(', ')}.`,
        { overLimits: preview.overLimits },
      );
    }

    const providerId = providerIdOf(sub.provider);
    const paid = providerId && sub.providerSubscriptionId && ['ACTIVE', 'PAST_DUE'].includes(sub.status);
    const now = new Date();
    const local: Prisma.SubscriptionUncheckedUpdateInput = {
      planId: target.plan.id,
      planVersionId: target.version.id,
      interval: fromInterval(target.interval),
      seats: target.seats,
      pendingPlanVersionId: null,
      pendingSeats: null,
      pendingInterval: null,
      pendingChangeAt: null,
    };

    if (!paid && sub.status === 'ACTIVE') {
      throw new ValidationError('This workspace is billed by invoice. Contact us to change its plan.');
    }
    if (!paid) {
      // Trial (or a lapsed workspace): nothing to charge, so the switch is immediate.
      await this.prisma.client.subscription.update({ where: { id: sub.id }, data: local });
    } else {
      const provider = this.providers.get(providerId);
      const details = await this.prisma.client.billingDetails.findFirst();
      const price = this.chargedPrice(provider, target.price, details);
      if (preview.kind === 'upgrade') {
        await provider.changeSubscription({ subscriptionId: sub.providerSubscriptionId as string, price, seats: target.seats, when: 'now' });
        await this.prisma.client.subscription.update({ where: { id: sub.id }, data: local });
      } else {
        // Billed at the new price from the next renewal; the plan itself changes then.
        await provider.changeSubscription({ subscriptionId: sub.providerSubscriptionId as string, price, seats: target.seats, when: 'period_end' });
        await this.prisma.client.subscription.update({
          where: { id: sub.id },
          data: {
            pendingPlanVersionId: target.version.id,
            pendingSeats: target.seats,
            pendingInterval: fromInterval(target.interval),
            pendingChangeAt: sub.currentPeriodEnd ?? now,
          },
        });
      }
    }
    await this.entitlements.invalidate(tenantId);
    return this.summary();
  }

  /** Drop a scheduled downgrade. */
  async cancelPendingChange(): Promise<BillingSummary> {
    const tenantId = requireTenant();
    const sub = await this.requireSubscription();
    if (!sub.pendingChangeAt) return this.summary();
    const providerId = providerIdOf(sub.provider);
    if (providerId && sub.providerSubscriptionId) {
      const version = this.versionOf(sub);
      const provider = this.providers.get(providerId);
      const details = await this.prisma.client.billingDetails.findFirst();
      const price = this.chargedPrice(provider, priceOf(version, sub.currency as BillingCurrency, toInterval(sub.interval)), details);
      await provider.changeSubscription({ subscriptionId: sub.providerSubscriptionId, price, seats: sub.seats, when: 'period_end' });
    }
    await this.prisma.client.subscription.update({
      where: { id: sub.id },
      data: { pendingPlanVersionId: null, pendingSeats: null, pendingInterval: null, pendingChangeAt: null },
    });
    await this.entitlements.invalidate(tenantId);
    return this.summary();
  }

  // ---------------------------------------------------------------------------
  // Cancel / reactivate / portal
  // ---------------------------------------------------------------------------

  async cancel(input: CancelRequest): Promise<BillingSummary> {
    const tenantId = requireTenant();
    const sub = await this.requireSubscription();
    if (sub.status === 'CANCELED' || sub.cancelAtPeriodEnd) throw new ConflictError('The subscription is already cancelled.');
    await this.prisma.client.cancellationFeedback.create({
      data: { tenantId, subscriptionId: sub.id, reason: input.reason, comment: input.comment ?? null, createdById: requestContext.userId ?? null },
    });

    const providerId = providerIdOf(sub.provider);
    if (sub.status === 'TRIALING' || !providerId || !sub.providerSubscriptionId) {
      // A trial that will not convert: access until the trial ends, then read-only.
      await this.prisma.client.subscription.update({
        where: { id: sub.id },
        data: { status: 'CANCELED', canceledAt: new Date(), currentPeriodEnd: sub.trialEndsAt ?? sub.currentPeriodEnd ?? new Date() },
      });
    } else {
      const provider = this.providers.get(providerId);
      if (provider.cancelMode === 'provider') await provider.cancel(sub.providerSubscriptionId);
      await this.prisma.client.subscription.update({ where: { id: sub.id }, data: { cancelAtPeriodEnd: true, canceledAt: new Date() } });
    }
    await this.entitlements.invalidate(tenantId);
    return this.summary();
  }

  async reactivate(): Promise<BillingSummary> {
    const tenantId = requireTenant();
    const sub = await this.requireSubscription();
    const now = Date.now();
    const providerId = providerIdOf(sub.provider);
    if (sub.cancelAtPeriodEnd && sub.currentPeriodEnd && sub.currentPeriodEnd.getTime() > now) {
      if (sub.remindersSent.includes('cancel:sent')) {
        throw new ConflictError('The cancellation has already been sent to the payment provider. Choose a plan again when the period ends.');
      }
      if (providerId && sub.providerSubscriptionId) {
        const provider = this.providers.get(providerId);
        if (provider.cancelMode === 'provider') await provider.reactivate(sub.providerSubscriptionId);
      }
      await this.prisma.client.subscription.update({ where: { id: sub.id }, data: { cancelAtPeriodEnd: false, canceledAt: null } });
    } else if (sub.status === 'CANCELED' && !sub.providerSubscriptionId && sub.trialEndsAt && sub.trialEndsAt.getTime() > now) {
      await this.prisma.client.subscription.update({ where: { id: sub.id }, data: { status: 'TRIALING', canceledAt: null, currentPeriodEnd: null } });
    } else {
      throw new ConflictError('There is nothing to reactivate. Choose a plan to subscribe again.');
    }
    await this.entitlements.invalidate(tenantId);
    return this.summary();
  }

  async portal(): Promise<{ url: string | null }> {
    const sub = await this.requireSubscription();
    const providerId = providerIdOf(sub.provider);
    if (!providerId || !sub.providerCustomerId) return { url: null };
    return { url: await this.providers.get(providerId).portalUrl(sub.providerCustomerId, `${this.appUrl}/settings/billing`) };
  }

  // ---------------------------------------------------------------------------
  // Add-ons
  // ---------------------------------------------------------------------------

  async buyAddOn(input: AddOnPurchaseRequest): Promise<CheckoutResponse> {
    const tenantId = requireTenant();
    const sub = await this.requireSubscription();
    const entitlements = await this.entitlements.get(tenantId);
    if (!entitlements.managed) throw new ValidationError('This workspace has no plan limits to top up.');
    const pack = await this.prisma.client.addOnPack.findFirst({ where: { code: input.packCode, isActive: true } });
    if (!pack) throw new NotFoundError('Add-on', input.packCode);
    const currency = sub.currency as BillingCurrency;
    const unit = (pack.prices as { currency: string; amountMinor: number }[]).find((entry) => entry.currency === currency);
    if (!unit) throw new ValidationError(`This add-on is not sold in ${currency}.`);

    const provider = this.providers.forCurrency(currency);
    const details = await this.prisma.client.billingDetails.findFirst();
    if (currency === 'INR' && !details?.stateCode) {
      throw new ValidationError('Add your billing details (with your state, for GST) before paying in INR.', { field: 'details' });
    }
    const rate = rateFor(this.seller, taxTypeFor(this.seller, this.buyerOf(details, currency), currency));
    const amountMinor = grossOf(unit.amountMinor * input.quantity, rate);
    const addOn = await this.prisma.client.tenantAddOn.create({
      data: {
        tenantId,
        packId: pack.id,
        quantity: pack.quantity * input.quantity,
        status: 'pending',
        createdById: requestContext.userId ?? null,
      },
    });
    const session = await provider.chargeOneTime({
      tenantId,
      customerId: sub.provider === PROVIDER_ENUM[provider.id] ? sub.providerCustomerId : null,
      email: details?.email ?? (await this.adminEmail()),
      description: input.quantity > 1 ? `${pack.name} × ${input.quantity}` : pack.name,
      amountMinor,
      currency,
      addOnId: addOn.id,
      successUrl: `${this.appUrl}/settings/billing?addon=success`,
      cancelUrl: `${this.appUrl}/settings/billing?addon=cancelled`,
    });
    await this.prisma.client.tenantAddOn.update({ where: { id: addOn.id }, data: { providerRef: session.sessionId } });
    return { provider: provider.id, url: session.url, sessionId: session.sessionId };
  }

  // ---------------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------------

  private async subscription(): Promise<SubscriptionWithPlan | null> {
    return this.prisma.client.subscription.findFirst({
      include: {
        plan: { include: { versions: { where: { status: 'active' }, orderBy: { version: 'desc' }, take: 1 } } },
        planVersion: true,
      },
    }) as Promise<SubscriptionWithPlan | null>;
  }

  private async requireSubscription(): Promise<SubscriptionWithPlan> {
    const sub = await this.subscription();
    if (!sub) throw new ValidationError('This workspace is billed manually. Contact us to change its plan.');
    return sub;
  }

  private versionOf(sub: SubscriptionWithPlan): PlanVersion {
    const version = sub.planVersion ?? sub.plan.versions[0];
    if (!version) throw new ValidationError('This workspace’s plan has no prices yet. Contact us.');
    return version;
  }

  private async publicPlan(code: string): Promise<{ plan: Plan; version: PlanVersion }> {
    const plan = await this.prisma.client.plan.findFirst({
      where: { code, isPublic: true },
      include: { versions: { where: { status: 'active' }, orderBy: { version: 'desc' }, take: 1 } },
    });
    const version = plan?.versions[0];
    if (!plan || !version) throw new ValidationError('That plan is not available.');
    return { plan, version };
  }

  private buyerOf(details: BillingDetails | null, currency: string) {
    return { country: details?.country ?? (currency === 'INR' ? 'IN' : 'US'), stateCode: details?.stateCode ?? null };
  }

  /**
   * The price the provider must charge: GST added where it applies, so the
   * tax invoice built from the payment shows the plan price as taxable value.
   * A preset provider price id is used only when no tax is added (Stripe) or
   * for Razorpay, whose preset plans must be created GST-inclusive
   * (docs/LAUNCH-CHECKLIST.md §Pricing).
   */
  private chargedPrice(provider: PaymentProvider, price: PlanPrice, details: BillingDetails | null): ProviderPrice {
    const rate = rateFor(this.seller, taxTypeFor(this.seller, this.buyerOf(details, price.currency), price.currency));
    const presetId =
      provider.id === 'stripe' ? (rate === 0 ? (price.stripePriceId ?? null) : null) : provider.id === 'razorpay' ? (price.razorpayPlanId ?? null) : null;
    return {
      providerPriceId: presetId,
      currency: price.currency,
      interval: price.interval,
      baseMinor: grossOf(price.baseMinor, rate),
      seatMinor: grossOf(price.seatMinor, rate),
      includedSeats: price.includedSeats,
    };
  }

  private async planChange(input: PlanChangeRequest) {
    const tenantId = requireTenant();
    const sub = await this.requireSubscription();
    const currency = sub.currency as BillingCurrency;
    const currentVersion = this.versionOf(sub);
    const currentInterval = toInterval(sub.interval);
    const currentPrice = priceOf(currentVersion, currency, currentInterval);

    const { plan, version } = input.planCode
      ? await this.publicPlan(input.planCode)
      : { plan: sub.plan as Plan, version: sub.plan.versions[0] ?? currentVersion };
    const interval = input.interval ?? currentInterval;
    const seats = input.seats ?? sub.seats;
    const price = priceOf(version, currency, interval);

    const currentAmount = priceForSeats(currentPrice, sub.seats);
    const newAmount = priceForSeats(price, seats);
    const same = plan.id === sub.planId && interval === currentInterval && seats === sub.seats;
    const up =
      monthly(newAmount, interval) > monthly(currentAmount, currentInterval) ||
      (monthly(newAmount, interval) === monthly(currentAmount, currentInterval) && plan.sortOrder > sub.plan.sortOrder) ||
      (currentInterval === 'month' && interval === 'year');
    const kind: PlanChangePreview['kind'] = same ? 'no_change' : up ? 'upgrade' : 'downgrade';

    const limits = version.limits as PlanLimits;
    const overLimits: OverLimitItem[] = [];
    if (kind === 'downgrade') {
      const usage = await this.meter.usageAll(tenantId);
      for (const key of DOWNGRADE_CHECKED) {
        const limit = key === 'seats' ? Math.min(seats, limits.seats ?? Number.POSITIVE_INFINITY) : limits[key];
        if (limit !== null && usage[key] > limit) {
          overLimits.push({ key, label: LIMITS[key].label, usage: usage[key], newLimit: limit });
        }
      }
    } else if (kind === 'upgrade' && limits.seats !== null && seats > limits.seats) {
      throw new ValidationError(`The ${plan.name} plan allows up to ${limits.seats} seats.`, { field: 'seats', limit: limits.seats });
    }

    const paid = Boolean(sub.providerSubscriptionId) && ['ACTIVE', 'PAST_DUE'].includes(sub.status);
    const now = Date.now();
    let dueNowMinor = 0;
    if (paid && kind === 'upgrade' && sub.currentPeriodStart && sub.currentPeriodEnd) {
      const length = Math.max(DAY_MS, sub.currentPeriodEnd.getTime() - sub.currentPeriodStart.getTime());
      const remaining = Math.max(0, sub.currentPeriodEnd.getTime() - now) / length;
      const details = await this.prisma.client.billingDetails.findFirst();
      const rate = rateFor(this.seller, taxTypeFor(this.seller, this.buyerOf(details, currency), currency));
      const difference = interval === currentInterval ? newAmount - currentAmount : newAmount - Math.round(currentAmount * remaining);
      const net = Math.max(0, interval === currentInterval ? Math.round(difference * remaining) : difference);
      dueNowMinor = net + percentOf(net, rate);
    }

    const preview: PlanChangePreview = {
      kind,
      effectiveAt: new Date(kind === 'downgrade' && paid ? (sub.currentPeriodEnd?.getTime() ?? now) : now).toISOString(),
      currency,
      currentAmountMinor: currentAmount,
      newAmountMinor: newAmount,
      dueNowMinor,
      overLimits,
    };
    return { preview, sub, target: { plan, version, interval, seats, price } };
  }

  private async findCoupon(code: string, planCode: string): Promise<Coupon> {
    const coupon = await this.prisma.client.coupon.findUnique({ where: { code: code.trim().toUpperCase() } });
    const now = Date.now();
    if (
      !coupon ||
      !coupon.isActive ||
      (coupon.expiresAt && coupon.expiresAt.getTime() <= now) ||
      (coupon.maxRedemptions !== null && coupon.redeemedCount >= coupon.maxRedemptions) ||
      (coupon.appliesToPlans.length > 0 && !coupon.appliesToPlans.includes(planCode))
    ) {
      throw new ValidationError('That code is not valid for this plan.', { field: 'coupon' });
    }
    const already = await this.prisma.client.couponRedemption.findFirst({ where: { couponId: coupon.id } });
    if (already) throw new ValidationError('This workspace has already used that code.', { field: 'coupon' });
    return coupon;
  }

  private providerCouponId(provider: PaymentProvider, coupon: Coupon): string | null {
    if (provider.id === 'fake') return null;
    const id = provider.id === 'stripe' ? coupon.stripeCouponId : coupon.razorpayOfferId;
    if (!id) throw new ValidationError('That code cannot be used with online payment yet. Contact us.', { field: 'coupon' });
    return id;
  }

  private discountOf(coupon: Coupon, amountMinor: number, currency: string): number {
    if (coupon.percentOff) return percentOf(amountMinor, coupon.percentOff);
    if (coupon.amountOffMinor && (!coupon.currency || coupon.currency === currency)) return Math.min(amountMinor, coupon.amountOffMinor);
    return 0;
  }

  private couponView(coupon: Coupon): CouponView {
    return {
      code: coupon.code,
      description: coupon.description,
      percentOff: coupon.percentOff,
      amountOffMinor: coupon.amountOffMinor,
      currency: coupon.currency,
      duration: coupon.duration as CouponView['duration'],
      durationMonths: coupon.durationMonths,
    };
  }

  private detailsView(details: BillingDetails): BillingDetailsView {
    return {
      legalName: details.legalName,
      email: details.email,
      addressLine1: details.addressLine1,
      addressLine2: details.addressLine2,
      city: details.city,
      state: details.state,
      stateCode: details.stateCode,
      postalCode: details.postalCode,
      country: details.country,
      gstin: details.gstin,
    };
  }

  private async adminEmail(): Promise<string> {
    const userId = requestContext.userId;
    const user = userId ? await this.prisma.client.user.findFirst({ where: { id: userId }, select: { email: true } }) : null;
    if (!user) throw new ValidationError('Add your billing details first.', { field: 'details' });
    return user.email;
  }
}
