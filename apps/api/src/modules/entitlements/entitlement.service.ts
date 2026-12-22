import { Injectable, Logger } from '@nestjs/common';
import {
  FEATURE_KEYS,
  FEATURES,
  LIMIT_KEYS,
  LIMITS,
  type AccessState,
  type EntitlementsView,
  type FeatureKey,
  type LimitKey,
  type LimitStatus,
  type OveragePolicy,
  type PlanFeatures,
  type PlanLimits,
  type UpgradeRequiredDetails,
} from '@talentflow/types';

import { FeatureNotInPlanError, PlanLimitReachedError } from '@/common/errors/domain-errors';
import { requestContext } from '@/common/request-context';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { RedisService } from '@/infra/redis/redis.service';

import { UsageMeter } from './usage-meter';

/** Days a past-due workspace keeps full access while the provider retries the card. */
export const PAST_DUE_GRACE_DAYS = Number(process.env.BILLING_PAST_DUE_GRACE_DAYS ?? 7);
const DAY_MS = 86_400_000;
const CACHE_TTL_SECONDS = 300;

/** What a workspace is entitled to, before live usage is counted. Cached in Redis. */
export interface Entitlements {
  tenantId: string;
  managed: boolean;
  planId: string | null;
  planCode: string;
  planName: string;
  planVersion: number;
  planSortOrder: number;
  status: string;
  access: AccessState;
  accessReason: string | null;
  trialEndsAt: string | null;
  currentPeriodEnd: string | null;
  limits: PlanLimits;
  features: PlanFeatures;
  overage: Partial<Record<LimitKey, OveragePolicy>>;
  auditRetentionDays: number;
  /** Earliest future instant at which these entitlements change on their own (trial end, grace end, an override expiring). */
  nextChangeAt: string | null;
}

const UNLIMITED: PlanLimits = Object.fromEntries(LIMIT_KEYS.map((key) => [key, null])) as PlanLimits;
const ALL_FEATURES: PlanFeatures = Object.fromEntries(FEATURE_KEYS.map((key) => [key, true])) as PlanFeatures;

const cacheKey = (tenantId: string) => `ent:v1:${tenantId}`;

interface SubscriptionLike {
  status: string;
  trialEndsAt: Date | null;
  currentPeriodEnd: Date | null;
  pastDueSince?: Date | null;
}

/**
 * The access state a subscription implies (docs/PHASE-5-PLAN.md §3.3).
 * Pure, so the lifecycle table is unit-tested without a database.
 */
export function deriveAccess(
  sub: SubscriptionLike,
  tenantStatus: string,
  now: Date,
  extraTrialDays = 0,
): { access: AccessState; reason: string | null; trialEndsAt: Date | null } {
  const trialEndsAt = sub.trialEndsAt ? new Date(sub.trialEndsAt.getTime() + extraTrialDays * DAY_MS) : null;
  if (tenantStatus === 'SUSPENDED') {
    return { access: 'suspended', reason: 'This workspace is suspended. Pay the open invoice to restore access.', trialEndsAt };
  }
  switch (sub.status) {
    case 'TRIALING':
      if (trialEndsAt && trialEndsAt.getTime() <= now.getTime()) {
        return { access: 'read_only', reason: 'Your free trial has ended. Choose a plan to keep working.', trialEndsAt };
      }
      return { access: 'full', reason: null, trialEndsAt };
    case 'ACTIVE':
      return { access: 'full', reason: null, trialEndsAt };
    case 'PAST_DUE': {
      const since = sub.pastDueSince ?? sub.currentPeriodEnd ?? now;
      if (now.getTime() - since.getTime() > PAST_DUE_GRACE_DAYS * DAY_MS) {
        return { access: 'read_only', reason: 'Your last payment failed. Update your payment method to keep working.', trialEndsAt };
      }
      return { access: 'full', reason: null, trialEndsAt };
    }
    case 'CANCELED':
      if (sub.currentPeriodEnd && sub.currentPeriodEnd.getTime() > now.getTime()) {
        return { access: 'full', reason: null, trialEndsAt };
      }
      return { access: 'read_only', reason: 'Your subscription has ended. Choose a plan to keep working.', trialEndsAt };
    case 'UNPAID':
    case 'PAUSED':
    default:
      return { access: 'read_only', reason: 'Your subscription is not active. Update billing to keep working.', trialEndsAt };
  }
}

/**
 * Plans, limits and features per workspace (Phase 5 / Module 1).
 *
 * Effective entitlements = the subscription's plan version, then unexpired
 * super-admin overrides, then active add-on packs. A workspace without a
 * subscription (the platform workspace, internal or legacy workspaces) is
 * "unmanaged": every feature on, no limits. Signup always creates a
 * subscription, so customer workspaces are always managed.
 */
@Injectable()
export class EntitlementService {
  private readonly logger = new Logger(EntitlementService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly meter: UsageMeter,
  ) {}

  /** Entitlements for a workspace (cached; `invalidate` after any billing change). */
  async get(tenantId: string): Promise<Entitlements> {
    try {
      const cached = await this.redis.client.get(cacheKey(tenantId));
      if (cached) return JSON.parse(cached) as Entitlements;
    } catch {
      // Redis is an optimisation; fall through to the database.
    }
    const fresh = await this.compute(tenantId);
    // Time-based transitions (trial end, grace end, override expiry) must not wait for the TTL.
    const untilChange = fresh.nextChangeAt ? Math.ceil((Date.parse(fresh.nextChangeAt) - Date.now()) / 1000) : CACHE_TTL_SECONDS;
    const ttl = Math.max(1, Math.min(CACHE_TTL_SECONDS, untilChange));
    try {
      await this.redis.client.set(cacheKey(tenantId), JSON.stringify(fresh), 'EX', ttl);
    } catch {
      // ignore
    }
    return fresh;
  }

  async invalidate(tenantId: string): Promise<void> {
    try {
      await this.redis.client.del(cacheKey(tenantId));
    } catch {
      // ignore
    }
  }

  async can(tenantId: string, feature: FeatureKey): Promise<boolean> {
    return (await this.get(tenantId)).features[feature];
  }

  async limit(tenantId: string, key: LimitKey): Promise<number | null> {
    return (await this.get(tenantId)).limits[key];
  }

  usage(tenantId: string, key: LimitKey): Promise<number> {
    return this.meter.usage(tenantId, key);
  }

  /** Throws 402 FEATURE_NOT_IN_PLAN when the workspace's plan lacks `feature`. */
  async assertFeature(tenantId: string, feature: FeatureKey): Promise<void> {
    const entitlements = await this.get(tenantId);
    if (entitlements.features[feature]) return;
    const upgradeTo = await this.cheapestPlanWith(entitlements, (plan) => plan.features[feature]);
    const details: UpgradeRequiredDetails = { reason: 'feature', key: feature, upgradeTo };
    throw new FeatureNotInPlanError(
      `${FEATURES[feature].label} is not included in the ${entitlements.planName} plan.${
        upgradeTo ? ` Upgrade to ${upgradeTo.name} to use it.` : ''
      }`,
      details,
    );
  }

  /**
   * Throws 402 PLAN_LIMIT_REACHED when adding `adding` units of `key` would
   * exceed the limit and the plan's overage policy for it is `block`.
   * Reads and exports never call this.
   */
  async assertWithinLimit(tenantId: string, key: LimitKey, adding = 1): Promise<void> {
    const entitlements = await this.get(tenantId);
    const limit = entitlements.limits[key];
    if (limit === null) return;
    if ((entitlements.overage[key] ?? 'block') === 'allow') return;
    const usage = await this.meter.usage(tenantId, key);
    if (usage + adding <= limit) return;

    const upgradeTo = await this.cheapestPlanWith(entitlements, (plan) => {
      const next = plan.limits[key];
      return next === null || next >= usage + adding;
    });
    const definition = LIMITS[key];
    const details: UpgradeRequiredDetails = { reason: 'limit', key, limit, usage, upgradeTo };
    throw new PlanLimitReachedError(
      `You've reached the ${entitlements.planName} plan's limit of ${limit.toLocaleString('en-US')} ${definition.unit}.${
        upgradeTo ? ` Upgrade to ${upgradeTo.name} or buy an add-on to go further.` : ' Contact us to raise it.'
      }`,
      details,
    );
  }

  /** The full picture for the web app (`useEntitlements()`), with live usage. */
  async view(tenantId: string): Promise<EntitlementsView> {
    const entitlements = await this.get(tenantId);
    const usage = await this.meter.usageAll(tenantId);
    const limits = Object.fromEntries(
      LIMIT_KEYS.map((key): [LimitKey, LimitStatus] => {
        const limit = entitlements.limits[key];
        const used = usage[key];
        return [
          key,
          {
            key,
            limit,
            usage: used,
            percent: limit === null ? null : limit === 0 ? (used > 0 ? 100 : 0) : Math.round((used / limit) * 100),
            overage: entitlements.overage[key] ?? 'block',
          },
        ];
      }),
    ) as Record<LimitKey, LimitStatus>;
    return {
      managed: entitlements.managed,
      planCode: entitlements.planCode,
      planName: entitlements.planName,
      planVersion: entitlements.planVersion,
      status: entitlements.status,
      access: entitlements.access,
      accessReason: entitlements.accessReason,
      trialEndsAt: entitlements.trialEndsAt,
      currentPeriodEnd: entitlements.currentPeriodEnd,
      features: entitlements.features,
      limits,
    };
  }

  // ---------------------------------------------------------------------------

  private async compute(tenantId: string): Promise<Entitlements> {
    const now = new Date();
    // Plans and tenants are platform tables; the subscription is the tenant's own.
    const [tenant, subscription, overrides, addOns] = await requestContext.runInTenant(tenantId, async () =>
      Promise.all([
        this.prisma.client.tenant.findUnique({ where: { id: tenantId }, select: { id: true, status: true, isPlatform: true } }),
        this.prisma.client.subscription.findFirst({
          include: { plan: { include: { versions: { where: { status: 'active' }, orderBy: { version: 'desc' }, take: 1 } } }, planVersion: true },
        }),
        this.prisma.client.tenantEntitlementOverride.findMany({
          where: { revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
          orderBy: { createdAt: 'asc' },
        }),
        this.prisma.client.tenantAddOn.findMany({
          where: { status: 'active', startsAt: { lte: now }, OR: [{ endsAt: null }, { endsAt: { gt: now } }] },
          include: { pack: { select: { limitKey: true } } },
        }),
      ]),
    );

    if (!tenant) throw new Error(`Tenant ${tenantId} not found`);

    const version = subscription?.planVersion ?? subscription?.plan.versions[0] ?? null;
    if (!subscription || tenant.isPlatform || !version) {
      if (subscription && !version) {
        this.logger.warn(`Tenant ${tenantId} is on plan ${subscription.plan.code} with no active version; treating as unmanaged`);
      }
      return {
        tenantId,
        managed: false,
        planId: subscription?.planId ?? null,
        planCode: subscription?.plan.code ?? 'UNMANAGED',
        planName: subscription?.plan.name ?? 'Internal',
        planVersion: 0,
        planSortOrder: Number.MAX_SAFE_INTEGER,
        status: subscription?.status ?? 'ACTIVE',
        access: tenant.status === 'SUSPENDED' ? 'suspended' : 'full',
        accessReason: null,
        trialEndsAt: null,
        currentPeriodEnd: null,
        limits: { ...UNLIMITED },
        features: { ...ALL_FEATURES },
        overage: {},
        auditRetentionDays: 3650,
        nextChangeAt: null,
      };
    }

    const limits: PlanLimits = { ...UNLIMITED, ...(version.limits as Partial<PlanLimits>) };
    const features: PlanFeatures = {
      ...(Object.fromEntries(FEATURE_KEYS.map((key) => [key, false])) as PlanFeatures),
      ...(version.features as Partial<PlanFeatures>),
    };
    let extraTrialDays = 0;
    for (const override of overrides) {
      if (override.kind === 'limit' && (LIMIT_KEYS as readonly string[]).includes(override.key)) {
        limits[override.key as LimitKey] = override.value;
      } else if (override.kind === 'feature' && (FEATURE_KEYS as readonly string[]).includes(override.key)) {
        features[override.key as FeatureKey] = (override.value ?? 0) > 0;
      } else if (override.kind === 'trial') {
        extraTrialDays += override.value ?? 0;
      }
    }
    for (const addOn of addOns) {
      const key = addOn.pack.limitKey as LimitKey;
      const current = limits[key];
      if (current !== null && current !== undefined) limits[key] = current + addOn.quantity;
    }

    const state = deriveAccess(subscription, tenant.status, now, extraTrialDays);
    const edges = [
      state.trialEndsAt,
      subscription.currentPeriodEnd,
      subscription.currentPeriodEnd ? new Date(subscription.currentPeriodEnd.getTime() + PAST_DUE_GRACE_DAYS * DAY_MS) : null,
      ...overrides.map((override) => override.expiresAt),
      ...addOns.map((addOn) => addOn.endsAt),
    ].filter((edge): edge is Date => Boolean(edge) && (edge as Date).getTime() > now.getTime());
    const nextChangeAt = edges.length ? new Date(Math.min(...edges.map((edge) => edge.getTime()))) : null;
    return {
      tenantId,
      managed: true,
      planId: subscription.planId,
      planCode: subscription.plan.code,
      planName: subscription.plan.name,
      planVersion: version.version,
      planSortOrder: subscription.plan.sortOrder,
      status: subscription.status,
      access: state.access,
      accessReason: state.reason,
      trialEndsAt: state.trialEndsAt?.toISOString() ?? null,
      currentPeriodEnd: subscription.currentPeriodEnd?.toISOString() ?? null,
      limits,
      features,
      overage: (version.overage ?? {}) as Partial<Record<LimitKey, OveragePolicy>>,
      auditRetentionDays: version.auditRetentionDays,
      nextChangeAt: nextChangeAt?.toISOString() ?? null,
    };
  }

  /** The cheapest public plan above the current one that satisfies `fits`. */
  private async cheapestPlanWith(
    current: Entitlements,
    fits: (plan: { limits: PlanLimits; features: PlanFeatures }) => boolean,
  ): Promise<{ code: string; name: string } | null> {
    const plans = await this.prisma.client.plan.findMany({
      where: { isPublic: true, sortOrder: { gt: current.managed ? current.planSortOrder : -1 } },
      orderBy: { sortOrder: 'asc' },
      include: { versions: { where: { status: 'active' }, orderBy: { version: 'desc' }, take: 1 } },
    });
    for (const plan of plans) {
      const version = plan.versions[0];
      if (!version) continue;
      const shape = {
        limits: { ...UNLIMITED, ...(version.limits as Partial<PlanLimits>) },
        features: version.features as PlanFeatures,
      };
      if (fits(shape)) return { code: plan.code, name: plan.name };
    }
    return null;
  }
}
