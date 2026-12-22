import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  buildPaginationMeta,
  LIMIT_KEYS,
  type Paginated,
  type PlatformAuditItem,
  type PlatformTenantDetail,
  type TenantDirectoryItem,
  type TenantDirectoryQuery,
} from '@talentflow/types';

import { AuditService } from '@/common/audit/audit.service';
import { ConflictError, ForbiddenError, NotFoundError } from '@/common/errors/domain-errors';
import { requestContext } from '@/common/request-context';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { EntitlementService } from '@/modules/entitlements/entitlement.service';
import { UsageMeter } from '@/modules/entitlements/usage-meter';

import { FeatureFlagService } from './feature-flags.service';
import { monthStart, PlatformMetricsService } from './platform-metrics.service';

const DAY_MS = 86_400_000;

type TenantRow = Prisma.TenantGetPayload<{
  include: { subscription: { include: { plan: { select: { code: true } } } } };
}>;

/**
 * The console's tenant directory, tenant detail and the support actions on a
 * workspace. Cross-tenant by definition (`asSystem`, SECURITY.md §3); every
 * action is written to the *target* workspace's audit log with the staff
 * member as actor, so the customer can see what support did.
 */
@Injectable()
export class TenantDirectoryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly metrics: PlatformMetricsService,
    private readonly entitlements: EntitlementService,
    private readonly usage: UsageMeter,
    private readonly flags: FeatureFlagService,
    private readonly audit: AuditService,
  ) {}

  async list(query: TenantDirectoryQuery): Promise<Paginated<TenantDirectoryItem>> {
    const search = query.q?.trim();
    const where: Prisma.TenantWhereInput = {
      isPlatform: false,
      deletedAt: null,
      ...(query.status !== 'ALL' ? { status: query.status } : {}),
      ...(query.plan ? { subscription: { plan: { code: query.plan } } } : {}),
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: 'insensitive' } },
              { slug: { contains: search.toLowerCase() } },
              { id: search },
              { users: { some: { email: search.toLowerCase() } } },
            ],
          }
        : {}),
    };

    const { tenants, users, logins, snapshots } = await this.prisma.asSystem(async () => {
      const tenants = await this.prisma.client.tenant.findMany({
        where,
        include: { subscription: { include: { plan: { select: { code: true } } } } },
      });
      const ids = tenants.map((tenant) => tenant.id);
      const [users, logins, snapshots] = await Promise.all([
        this.prisma.client.user.groupBy({ by: ['tenantId'], where: { tenantId: { in: ids }, deletedAt: null }, _count: { _all: true } }),
        this.prisma.client.user.groupBy({ by: ['tenantId'], where: { tenantId: { in: ids } }, _max: { lastLoginAt: true } }),
        this.prisma.client.platformMetricSnapshot.findMany({
          where: { tenantId: { in: ids }, month: monthStart(new Date()) },
          select: { tenantId: true, mrrUsdCents: true, healthScore: true },
        }),
      ]);
      return { tenants, users, logins, snapshots };
    });

    const usersBy = new Map(users.map((row) => [row.tenantId, row._count._all]));
    const loginBy = new Map(logins.map((row) => [row.tenantId, row._max.lastLoginAt]));
    const snapBy = new Map(snapshots.map((row) => [row.tenantId, row]));
    const items = tenants.map((tenant) => this.toItem(tenant, usersBy.get(tenant.id) ?? 0, loginBy.get(tenant.id) ?? null, snapBy.get(tenant.id)));

    const sorters: Record<TenantDirectoryQuery['sort'], (a: TenantDirectoryItem, b: TenantDirectoryItem) => number> = {
      created: (a, b) => b.createdAt.localeCompare(a.createdAt),
      mrr: (a, b) => b.mrrUsdCents - a.mrrUsdCents,
      health: (a, b) => (a.healthScore ?? 101) - (b.healthScore ?? 101),
      name: (a, b) => a.name.localeCompare(b.name),
    };
    items.sort(sorters[query.sort]);
    const start = (query.page - 1) * query.pageSize;
    return { items: items.slice(start, start + query.pageSize), meta: buildPaginationMeta(items.length, query.page, query.pageSize) };
  }

  async detail(tenantId: string): Promise<PlatformTenantDetail> {
    const tenant = await this.load(tenantId);
    const now = new Date();
    const [live, entitlements, usage, extra] = await Promise.all([
      this.metrics.live(tenantId, now),
      this.entitlements.get(tenantId),
      this.usage.usageAll(tenantId, now),
      this.prisma.asSystem(async () => {
        const db = this.prisma.client;
        const [users, lastLogin, counts, admins, openTickets, deletion, notes, audit, history] = await Promise.all([
          db.user.count({ where: { tenantId, deletedAt: null } }),
          db.user.aggregate({ where: { tenantId }, _max: { lastLoginAt: true } }),
          Promise.all([
            db.candidate.count({ where: { tenantId, deletedAt: null } }),
            db.job.count({ where: { tenantId, deletedAt: null } }),
            db.client.count({ where: { tenantId, deletedAt: null } }),
            db.application.count({ where: { tenantId } }),
            db.placement.count({ where: { tenantId } }),
          ]),
          db.user.findMany({
            where: { tenantId, deletedAt: null, userRoles: { some: { role: { key: 'TENANT_ADMIN' } } } },
            select: { id: true, firstName: true, lastName: true, email: true, lastLoginAt: true, twoFactor: { select: { enabledAt: true } } },
            take: 20,
          }),
          db.supportTicket.count({ where: { tenantId, status: { in: ['OPEN', 'IN_PROGRESS', 'WAITING_ON_CUSTOMER'] } } }),
          db.tenantDeletionRequest.findFirst({ where: { tenantId, canceledAt: null, executedAt: null }, select: { scheduledFor: true } }),
          db.platformTenantNote.findMany({ where: { tenantId }, orderBy: { createdAt: 'desc' }, take: 50 }),
          db.auditLog.findMany({ where: { tenantId }, orderBy: { createdAt: 'desc' }, take: 25 }),
          db.platformMetricSnapshot.findMany({ where: { tenantId }, orderBy: { month: 'asc' }, take: 24, select: { month: true, mrrUsdCents: true } }),
        ]);
        return { users, lastLogin, counts, admins, openTickets, deletion, notes, audit, history };
      }),
    ]);
    const flags = await this.flags.resolveFor(tenantId, entitlements.planCode);
    const sub = tenant.subscription;

    return {
      ...this.toItem(tenant, extra.users, extra.lastLogin._max.lastLoginAt, { mrrUsdCents: live.mrrUsdCents, healthScore: live.health.score }),
      primaryDomain: tenant.primaryDomain,
      suspendedReason: tenant.suspendedReason,
      deletionScheduledAt: tenant.deletionScheduledAt?.toISOString() ?? null,
      onboardedAt: tenant.onboardedAt?.toISOString() ?? null,
      subscription: sub
        ? {
            status: sub.status,
            planCode: sub.plan.code,
            planVersion: entitlements.planVersion ?? null,
            interval: sub.interval,
            currency: sub.currency,
            seats: sub.seats,
            provider: sub.provider,
            mrrMinor: live.mrrMinor,
            currentPeriodEnd: sub.currentPeriodEnd?.toISOString() ?? null,
            trialEndsAt: sub.trialEndsAt?.toISOString() ?? null,
            cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
            pastDueSince: sub.pastDueSince?.toISOString() ?? null,
          }
        : null,
      health: live.health,
      usage: Object.fromEntries(LIMIT_KEYS.map((key) => [key, { used: usage[key] ?? 0, limit: entitlements.limits[key] ?? null }])),
      counts: {
        candidates: extra.counts[0],
        jobs: extra.counts[1],
        clients: extra.counts[2],
        applications: extra.counts[3],
        placements: extra.counts[4],
      },
      admins: extra.admins.map((user) => ({
        id: user.id,
        name: `${user.firstName} ${user.lastName}`.trim(),
        email: user.email,
        lastLoginAt: user.lastLoginAt?.toISOString() ?? null,
        twoFactor: Boolean(user.twoFactor?.enabledAt),
      })),
      openTickets: extra.openTickets,
      deletionRequestedFor: extra.deletion?.scheduledFor.toISOString() ?? null,
      notes: extra.notes.map((note) => ({ id: note.id, body: note.body, authorEmail: note.authorEmail, createdAt: note.createdAt.toISOString() })),
      recentAudit: extra.audit.map((row) => toAuditItem(row, { id: tenant.id, name: tenant.name })),
      flags: Object.entries(flags)
        .filter(([, on]) => on)
        .map(([key]) => key),
      mrrHistory: extra.history.map((row) => ({ month: row.month.toISOString().slice(0, 7), mrrUsdCents: row.mrrUsdCents })),
    };
  }

  async suspend(tenantId: string, reason: string): Promise<PlatformTenantDetail> {
    const tenant = await this.load(tenantId);
    if (tenant.status === 'SUSPENDED') throw new ConflictError('This workspace is already suspended.');
    await this.prisma.asSystem(() =>
      this.prisma.client.tenant.update({
        where: { id: tenantId },
        data: { status: 'SUSPENDED', suspendedAt: new Date(), suspendedReason: `platform: ${reason}` },
      }),
    );
    await this.afterChange(tenantId, 'STATUS_CHANGE', `Suspended by platform staff: ${reason}`);
    return this.detail(tenantId);
  }

  async unsuspend(tenantId: string): Promise<PlatformTenantDetail> {
    const tenant = await this.load(tenantId);
    if (tenant.status !== 'SUSPENDED') throw new ConflictError('This workspace is not suspended.');
    const status = tenant.subscription?.status === 'TRIALING' ? 'TRIAL' : tenant.subscription?.status === 'PAST_DUE' ? 'PAST_DUE' : 'ACTIVE';
    await this.prisma.asSystem(() =>
      this.prisma.client.tenant.update({
        where: { id: tenantId },
        data: { status, suspendedAt: null, suspendedReason: null, deletionScheduledAt: null },
      }),
    );
    await this.afterChange(tenantId, 'STATUS_CHANGE', 'Suspension lifted by platform staff');
    return this.detail(tenantId);
  }

  async extendTrial(tenantId: string, days: number): Promise<PlatformTenantDetail> {
    const tenant = await this.load(tenantId);
    const sub = tenant.subscription;
    if (!sub || sub.status !== 'TRIALING') throw new ConflictError('Only a workspace on a trial can have its trial extended.');
    const base = sub.trialEndsAt && sub.trialEndsAt > new Date() ? sub.trialEndsAt : new Date();
    const trialEndsAt = new Date(base.getTime() + days * DAY_MS);
    await this.prisma.asSystem(() =>
      this.prisma.client.$transaction([
        this.prisma.client.subscription.update({ where: { id: sub.id }, data: { trialEndsAt, remindersSent: [] } }),
        this.prisma.client.tenant.update({ where: { id: tenantId }, data: { trialEndsAt } }),
      ]),
    );
    await this.afterChange(tenantId, 'UPDATE', `Trial extended by ${days} days to ${trialEndsAt.toISOString().slice(0, 10)} by platform staff`);
    return this.detail(tenantId);
  }

  async addNote(tenantId: string, body: string): Promise<PlatformTenantDetail['notes'][number]> {
    await this.load(tenantId);
    const context = requestContext.get();
    const author = context?.userId
      ? await this.prisma.asSystem(() => this.prisma.client.user.findUnique({ where: { id: context.userId! }, select: { email: true } }))
      : null;
    const note = await this.prisma.asSystem(() =>
      this.prisma.client.platformTenantNote.create({
        data: { tenantId, body, authorId: context?.userId ?? null, authorEmail: author?.email ?? 'platform' },
      }),
    );
    return { id: note.id, body: note.body, authorEmail: note.authorEmail, createdAt: note.createdAt.toISOString() };
  }

  private async afterChange(tenantId: string, action: 'STATUS_CHANGE' | 'UPDATE', description: string): Promise<void> {
    await this.entitlements.invalidate(tenantId);
    const context = requestContext.get();
    const actor = context?.userId
      ? await this.prisma.asSystem(() => this.prisma.client.user.findUnique({ where: { id: context.userId! }, select: { email: true } }))
      : null;
    await this.audit.record({ action, entity: 'Tenant', entityId: tenantId, description, tenantId, actorId: context?.userId ?? null, actorEmail: actor?.email ?? null });
  }

  private async load(tenantId: string): Promise<TenantRow> {
    const tenant = await this.prisma.asSystem(() =>
      this.prisma.client.tenant.findFirst({
        where: { id: tenantId, deletedAt: null },
        include: { subscription: { include: { plan: { select: { code: true } } } } },
      }),
    );
    if (!tenant) throw new NotFoundError('Workspace', tenantId);
    if (tenant.isPlatform) throw new ForbiddenError('The platform workspace is managed from its own settings.');
    return tenant;
  }

  private toItem(
    tenant: TenantRow,
    users: number,
    lastActiveAt: Date | null,
    snapshot: { mrrUsdCents: number; healthScore: number } | undefined,
  ): TenantDirectoryItem {
    return {
      id: tenant.id,
      name: tenant.name,
      slug: tenant.slug,
      status: tenant.status,
      planCode: tenant.subscription?.plan.code ?? null,
      subscriptionStatus: tenant.subscription?.status ?? null,
      mrrUsdCents: snapshot?.mrrUsdCents ?? 0,
      seats: tenant.subscription?.seats ?? 0,
      users,
      healthScore: snapshot?.healthScore ?? null,
      lastActiveAt: lastActiveAt?.toISOString() ?? null,
      createdAt: tenant.createdAt.toISOString(),
      trialEndsAt: tenant.subscription?.trialEndsAt?.toISOString() ?? tenant.trialEndsAt?.toISOString() ?? null,
    };
  }
}

export function toAuditItem(
  row: Prisma.AuditLogGetPayload<object>,
  tenant: { id: string; name: string } | null,
): PlatformAuditItem {
  return {
    id: row.id,
    createdAt: row.createdAt.toISOString(),
    tenant,
    action: row.action,
    entity: row.entity,
    entityId: row.entityId,
    description: row.description,
    actorEmail: row.actorEmail,
    isImpersonated: row.isImpersonated,
    ipAddress: row.ipAddress,
  };
}
