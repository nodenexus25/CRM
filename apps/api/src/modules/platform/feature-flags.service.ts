import { createHash } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import type { FeatureFlag } from '@prisma/client';
import type { FeatureFlagInput, FeatureFlagItem, FeatureFlagUpdate } from '@talentflow/types';

import { ConflictError, NotFoundError } from '@/common/errors/domain-errors';
import { requestContext } from '@/common/request-context';
import { PrismaService } from '@/infra/prisma/prisma.service';

const CACHE_MS = 30_000;

export interface FlagRule {
  key: string;
  enabled: boolean;
  rolloutPercent: number;
  plans: string[];
  tenantAllow: string[];
  tenantDeny: string[];
}

/** Stable 0–99 bucket of a workspace for one flag: the same workspace lands in the same bucket every time. */
export function rolloutBucket(flagKey: string, tenantId: string): number {
  const digest = createHash('sha256').update(`${flagKey}:${tenantId}`).digest();
  return digest.readUInt32BE(0) % 100;
}

/**
 * Whether a flag is on for a workspace. Order: an explicit deny wins, then an
 * explicit allow; otherwise the flag must be enabled, the workspace's plan in
 * `plans` (empty = every plan), and its bucket under `rolloutPercent`.
 */
export function evaluateFlag(flag: FlagRule, tenantId: string, planCode: string | null): boolean {
  if (flag.tenantDeny.includes(tenantId)) return false;
  if (flag.tenantAllow.includes(tenantId)) return true;
  if (!flag.enabled) return false;
  if (flag.plans.length && (!planCode || !flag.plans.includes(planCode))) return false;
  if (flag.rolloutPercent >= 100) return true;
  return rolloutBucket(flag.key, tenantId) < flag.rolloutPercent;
}

/**
 * Feature flags for gradual rollouts, separate from plan entitlements: an
 * entitlement is what a workspace pays for, a flag is whether code it is
 * entitled to is switched on for it yet. Flags are platform-wide rows
 * (no tenant column); the rules are read through a 30-second cache.
 */
@Injectable()
export class FeatureFlagService {
  private cache: { at: number; flags: FlagRule[] } | null = null;

  constructor(private readonly prisma: PrismaService) {}

  private async rules(): Promise<FlagRule[]> {
    if (this.cache && Date.now() - this.cache.at < CACHE_MS) return this.cache.flags;
    const flags = await this.prisma.asSystem(() => this.prisma.client.featureFlag.findMany({ orderBy: { key: 'asc' } }));
    this.cache = { at: Date.now(), flags };
    return flags;
  }

  invalidate(): void {
    this.cache = null;
  }

  /** Every flag resolved for one workspace. */
  async resolveFor(tenantId: string, planCode: string | null): Promise<Record<string, boolean>> {
    const flags = await this.rules();
    return Object.fromEntries(flags.map((flag) => [flag.key, evaluateFlag(flag, tenantId, planCode)]));
  }

  async isEnabled(key: string, tenantId: string, planCode: string | null): Promise<boolean> {
    const flag = (await this.rules()).find((row) => row.key === key);
    return flag ? evaluateFlag(flag, tenantId, planCode) : false;
  }

  async list(): Promise<FeatureFlagItem[]> {
    const [flags, tenants] = await this.prisma.asSystem(() =>
      Promise.all([
        this.prisma.client.featureFlag.findMany({ orderBy: { key: 'asc' } }),
        this.prisma.client.tenant.findMany({
          where: { isPlatform: false, deletedAt: null },
          select: { id: true, subscription: { select: { plan: { select: { code: true } } } } },
        }),
      ]),
    );
    return flags.map((flag) => ({
      ...toInput(flag),
      updatedAt: flag.updatedAt.toISOString(),
      enabledTenants: tenants.filter((tenant) => evaluateFlag(flag, tenant.id, tenant.subscription?.plan.code ?? null)).length,
    }));
  }

  async create(input: FeatureFlagInput): Promise<FeatureFlagItem> {
    const exists = await this.prisma.asSystem(() => this.prisma.client.featureFlag.findUnique({ where: { key: input.key } }));
    if (exists) throw new ConflictError(`A flag called "${input.key}" already exists.`);
    await this.prisma.asSystem(() =>
      this.prisma.client.featureFlag.create({ data: { ...input, updatedById: requestContext.userId ?? null } }),
    );
    this.invalidate();
    return this.get(input.key);
  }

  async update(key: string, input: FeatureFlagUpdate): Promise<FeatureFlagItem> {
    await this.require(key);
    await this.prisma.asSystem(() =>
      this.prisma.client.featureFlag.update({ where: { key }, data: { ...input, updatedById: requestContext.userId ?? null } }),
    );
    this.invalidate();
    return this.get(key);
  }

  async remove(key: string): Promise<{ deleted: true }> {
    await this.require(key);
    await this.prisma.asSystem(() => this.prisma.client.featureFlag.delete({ where: { key } }));
    this.invalidate();
    return { deleted: true };
  }

  private async get(key: string): Promise<FeatureFlagItem> {
    const item = (await this.list()).find((flag) => flag.key === key);
    if (!item) throw new NotFoundError('Feature flag', key);
    return item;
  }

  private async require(key: string): Promise<FeatureFlag> {
    const flag = await this.prisma.asSystem(() => this.prisma.client.featureFlag.findUnique({ where: { key } }));
    if (!flag) throw new NotFoundError('Feature flag', key);
    return flag;
  }
}

function toInput(flag: FeatureFlag): FeatureFlagInput {
  return {
    key: flag.key,
    description: flag.description,
    enabled: flag.enabled,
    rolloutPercent: flag.rolloutPercent,
    plans: flag.plans,
    tenantAllow: flag.tenantAllow,
    tenantDeny: flag.tenantDeny,
  };
}
