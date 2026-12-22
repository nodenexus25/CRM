import { Injectable } from '@nestjs/common';
import type { EntitlementOverrideInput, EntitlementOverrideItem } from '@talentflow/types';

import { AuditService } from '@/common/audit/audit.service';
import { NotFoundError } from '@/common/errors/domain-errors';
import { requestContext } from '@/common/request-context';
import { PrismaService } from '@/infra/prisma/prisma.service';

import { EntitlementService } from './entitlement.service';

type OverrideRow = {
  id: string;
  kind: string;
  key: string;
  value: number | null;
  expiresAt: Date | null;
  revokedAt: Date | null;
  reason: string;
  grantedById: string | null;
  createdAt: Date;
};

/**
 * Super admin entitlement overrides (Phase 5 / Module 1): raise a limit,
 * switch a feature on or off, or extend a trial, for one workspace, with a
 * reason and an optional expiry. Each grant and revoke is written to the
 * target workspace's audit log, so the customer's admins can see it.
 */
@Injectable()
export class OverridesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly entitlements: EntitlementService,
    private readonly audit: AuditService,
  ) {}

  async list(tenantId: string): Promise<EntitlementOverrideItem[]> {
    await this.requireTenant(tenantId);
    const rows = await requestContext.runInTenant(tenantId, () =>
      this.prisma.client.tenantEntitlementOverride.findMany({ orderBy: { createdAt: 'desc' }, take: 100 }),
    );
    return this.toItems(rows);
  }

  async create(tenantId: string, input: EntitlementOverrideInput): Promise<EntitlementOverrideItem> {
    const tenant = await this.requireTenant(tenantId);
    const actor = requestContext.get();
    const row = await requestContext.runInTenant(tenantId, () =>
      this.prisma.client.tenantEntitlementOverride.create({
        data: {
          tenantId,
          kind: input.kind,
          key: input.kind === 'trial' ? 'trialDays' : input.key,
          value: input.value,
          reason: input.reason,
          expiresAt: input.expiresAt,
          grantedById: actor?.userId ?? null,
        },
      }),
    );
    await this.entitlements.invalidate(tenantId);
    await this.audit.record({
      action: 'UPDATE',
      entity: 'TenantEntitlementOverride',
      entityId: row.id,
      tenantId,
      snapshot: { kind: row.kind, key: row.key, value: row.value, expiresAt: row.expiresAt, reason: row.reason },
      description: `Platform support changed ${row.kind} "${row.key}" for ${tenant.name}: ${input.reason}`,
    });
    const [item] = await this.toItems([row]);
    return item as EntitlementOverrideItem;
  }

  async revoke(tenantId: string, overrideId: string): Promise<{ revoked: true }> {
    const tenant = await this.requireTenant(tenantId);
    const updated = await requestContext.runInTenant(tenantId, () =>
      this.prisma.client.tenantEntitlementOverride.updateMany({
        where: { id: overrideId, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
    );
    if (updated.count === 0) throw new NotFoundError('Override', overrideId);
    await this.entitlements.invalidate(tenantId);
    await this.audit.record({
      action: 'UPDATE',
      entity: 'TenantEntitlementOverride',
      entityId: overrideId,
      tenantId,
      description: `Platform support revoked an entitlement override for ${tenant.name}`,
    });
    return { revoked: true };
  }

  private async requireTenant(tenantId: string): Promise<{ id: string; name: string }> {
    const tenant = await this.prisma.client.tenant.findFirst({
      where: { id: tenantId, deletedAt: null },
      select: { id: true, name: true },
    });
    if (!tenant) throw new NotFoundError('Workspace', tenantId);
    return tenant;
  }

  private async toItems(rows: OverrideRow[]): Promise<EntitlementOverrideItem[]> {
    const grantorIds = [...new Set(rows.map((row) => row.grantedById).filter(Boolean))] as string[];
    // Grantors are platform staff (another workspace), so look them up as the system.
    const grantors = grantorIds.length
      ? await this.prisma.asSystem(() =>
          this.prisma.client.user.findMany({
            where: { id: { in: grantorIds } },
            select: { id: true, firstName: true, lastName: true },
          }),
        )
      : [];
    const byId = new Map(grantors.map((user) => [user.id, `${user.firstName} ${user.lastName}`.trim()]));
    const now = Date.now();
    return rows.map((row) => ({
      id: row.id,
      kind: row.kind as EntitlementOverrideItem['kind'],
      key: row.key,
      value: row.value,
      expiresAt: row.expiresAt?.toISOString() ?? null,
      reason: row.reason,
      grantedBy: row.grantedById ? { id: row.grantedById, fullName: byId.get(row.grantedById) ?? 'Platform staff' } : null,
      createdAt: row.createdAt.toISOString(),
      active: !row.revokedAt && (!row.expiresAt || row.expiresAt.getTime() > now),
    }));
  }
}
