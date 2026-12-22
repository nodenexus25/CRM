import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma, TenantSecurityPolicy } from '@prisma/client';
import type { SecurityPolicyView, SsoProtocol, UpdateSecurityPolicyRequest } from '@talentflow/types';

import { AuditService } from '@/common/audit/audit.service';
import { ValidationError } from '@/common/errors/domain-errors';
import { requestContext } from '@/common/request-context';
import type { AppConfig } from '@/config/configuration';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { RedisService } from '@/infra/redis/redis.service';
import { EntitlementService } from '@/modules/entitlements/entitlement.service';

import { encryptSecret } from './crypto.util';
import { ipAllowed, normalizeIp, parseRange } from './ip-allowlist';

/** What the guard and the auth flow read on every request: no secrets. */
export interface EffectivePolicy {
  require2fa: boolean;
  ipAllowlist: string[];
  passwordMinLength: number;
  passwordBreachCheck: boolean;
  passwordMaxAgeDays: number | null;
  sessionMaxAgeDays: number | null;
  ssoEnforced: boolean;
  candidateRetentionMonths: number | null;
  auditRetentionDays: number | null;
}

const DEFAULT_POLICY: EffectivePolicy = {
  require2fa: false,
  ipAllowlist: [],
  passwordMinLength: 10,
  passwordBreachCheck: true,
  passwordMaxAgeDays: null,
  sessionMaxAgeDays: null,
  ssoEnforced: false,
  candidateRetentionMonths: null,
  auditRetentionDays: null,
};

const cacheKey = (tenantId: string) => `security:policy:${tenantId}`;
const CACHE_TTL_SECONDS = 60;

interface SsoConfig {
  saml?: { entityId?: string; ssoUrl?: string; certificate?: string };
  oidc?: { issuer?: string; clientId?: string; clientSecretEncrypted?: string };
}

/**
 * Per-workspace security settings (Phase 5 / Module 4). Reads are cached in
 * Redis for a minute because the auth guard consults the policy on every
 * request; a write drops the cache so a new allowlist takes effect at once.
 */
@Injectable()
export class SecurityPolicyService {
  private readonly logger = new Logger(SecurityPolicyService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly audit: AuditService,
    private readonly config: ConfigService<AppConfig, true>,
    private readonly entitlements: EntitlementService,
  ) {}

  async get(tenantId: string): Promise<EffectivePolicy> {
    try {
      const cached = await this.redis.client.get(cacheKey(tenantId));
      if (cached) return JSON.parse(cached) as EffectivePolicy;
    } catch {
      // Redis down: fall through to the database.
    }
    const row = await this.prisma.client.tenantSecurityPolicy.findFirst({ where: { tenantId } });
    const policy = row ? toEffective(row) : DEFAULT_POLICY;
    try {
      await this.redis.client.set(cacheKey(tenantId), JSON.stringify(policy), 'EX', CACHE_TTL_SECONDS);
    } catch {
      // best effort
    }
    return policy;
  }

  async view(tenantId: string): Promise<SecurityPolicyView> {
    const [row, membersWithoutTwoFactor] = await Promise.all([
      this.prisma.client.tenantSecurityPolicy.findFirst({ where: { tenantId } }),
      this.prisma.client.user.count({
        where: { deletedAt: null, status: 'ACTIVE', OR: [{ twoFactor: null }, { twoFactor: { enabledAt: null } }] },
      }),
    ]);
    const policy = row ? toEffective(row) : DEFAULT_POLICY;
    const sso = (row?.ssoConfig ?? {}) as SsoConfig;
    const tenant = await this.prisma.client.tenant.findFirstOrThrow({ where: { id: tenantId }, select: { slug: true } });
    const planAuditRetentionDays = (await this.entitlements.get(tenantId)).auditRetentionDays;
    const apiBase = `${this.config.get('apiUrl', { infer: true })}/${this.config.get('apiPrefix', { infer: true })}`;
    return {
      ...policy,
      sso: {
        protocol: (row?.ssoProtocol as SsoProtocol | null) ?? null,
        saml: {
          entityId: sso.saml?.entityId ?? '',
          ssoUrl: sso.saml?.ssoUrl ?? '',
          certificate: sso.saml?.certificate ?? '',
        },
        oidc: {
          issuer: sso.oidc?.issuer ?? '',
          clientId: sso.oidc?.clientId ?? '',
          clientSecretSet: Boolean(sso.oidc?.clientSecretEncrypted),
        },
        enforced: policy.ssoEnforced,
        serviceProvider: {
          entityId: `${apiBase}/auth/sso/${tenant.slug}/metadata`,
          acsUrl: `${apiBase}/auth/sso/${tenant.slug}/acs`,
          redirectUri: `${apiBase}/auth/sso/${tenant.slug}/callback`,
        },
        available: false,
      },
      planAuditRetentionDays,
      yourIp: normalizeIp(requestContext.get()?.ip),
      membersWithoutTwoFactor,
    };
  }

  async update(tenantId: string, input: UpdateSecurityPolicyRequest): Promise<SecurityPolicyView> {
    const existing = await this.prisma.client.tenantSecurityPolicy.findFirst({ where: { tenantId } });

    if (input.ipAllowlist) {
      for (const entry of input.ipAllowlist) {
        try {
          parseRange(entry);
        } catch (error) {
          throw new ValidationError((error as Error).message, [
            { path: 'ipAllowlist', message: (error as Error).message, code: 'invalid_range' },
          ]);
        }
      }
      // Never let an admin lock themselves out with the save that applies the list.
      const ip = requestContext.get()?.ip;
      if (input.ipAllowlist.length > 0 && !ipAllowed(input.ipAllowlist, ip)) {
        throw new ValidationError(
          `Your current address (${normalizeIp(ip) ?? 'unknown'}) is not in the list. Add it first, or you would be signed out.`,
          [{ path: 'ipAllowlist', message: 'Include your current IP address', code: 'self_lockout' }],
        );
      }
    }

    if (input.auditRetentionDays) {
      const plan = (await this.entitlements.get(tenantId)).auditRetentionDays;
      if (input.auditRetentionDays > plan) {
        throw new ValidationError(`Your plan keeps the audit log for ${plan} days; choose that or less.`, [
          { path: 'auditRetentionDays', message: `At most ${plan} days on your plan`, code: 'above_plan' },
        ]);
      }
    }

    if (input.ssoEnforced) {
      throw new ValidationError('SSO sign-in is not available yet, so it cannot be enforced. Save the settings and we will switch it on with you.', [
        { path: 'ssoEnforced', message: 'Not available yet', code: 'sso_unavailable' },
      ]);
    }

    if (input.require2fa) {
      // The admin turning it on must already have it, or they lock themselves out.
      const userId = requestContext.userId;
      const own = userId
        ? await this.prisma.client.userTwoFactor.findFirst({ where: { userId, enabledAt: { not: null } } })
        : null;
      if (!own) {
        throw new ValidationError('Set up two-factor authentication on your own account before requiring it for everyone.', [
          { path: 'require2fa', message: 'Enable 2FA for yourself first', code: 'self_2fa_missing' },
        ]);
      }
    }

    const sso = { ...((existing?.ssoConfig ?? {}) as SsoConfig) };
    if (input.saml) sso.saml = { ...input.saml };
    if (input.oidc) {
      const key = this.config.get('security', { infer: true }).encryptionKey;
      sso.oidc = {
        issuer: input.oidc.issuer,
        clientId: input.oidc.clientId,
        clientSecretEncrypted: input.oidc.clientSecret
          ? encryptSecret(input.oidc.clientSecret, key)
          : sso.oidc?.clientSecretEncrypted,
      };
    }

    const data = {
      ...(input.require2fa !== undefined ? { require2fa: input.require2fa } : {}),
      ...(input.ipAllowlist !== undefined ? { ipAllowlist: input.ipAllowlist.map((entry) => entry.trim()) } : {}),
      ...(input.passwordMinLength !== undefined ? { passwordMinLength: input.passwordMinLength } : {}),
      ...(input.passwordBreachCheck !== undefined ? { passwordBreachCheck: input.passwordBreachCheck } : {}),
      ...(input.passwordMaxAgeDays !== undefined ? { passwordMaxAgeDays: input.passwordMaxAgeDays } : {}),
      ...(input.sessionMaxAgeDays !== undefined ? { sessionMaxAgeDays: input.sessionMaxAgeDays } : {}),
      ...(input.ssoProtocol !== undefined ? { ssoProtocol: input.ssoProtocol } : {}),
      ...(input.saml || input.oidc ? { ssoConfig: sso as Prisma.InputJsonValue } : {}),
      ...(input.candidateRetentionMonths !== undefined ? { candidateRetentionMonths: input.candidateRetentionMonths } : {}),
      ...(input.auditRetentionDays !== undefined ? { auditRetentionDays: input.auditRetentionDays } : {}),
      updatedById: requestContext.userId ?? null,
    };

    await this.prisma.client.tenantSecurityPolicy.upsert({
      where: { tenantId },
      update: data,
      create: { tenantId, ...data },
    });
    await this.invalidate(tenantId);

    const { oidc, ...loggable } = input;
    await this.audit.record({
      action: 'UPDATE',
      entity: 'TenantSecurityPolicy',
      entityId: tenantId,
      description: 'Updated the workspace security policy',
      changes: { ...loggable, ...(oidc ? { oidc: { issuer: oidc.issuer, clientId: oidc.clientId, clientSecret: oidc.clientSecret ? '[set]' : undefined } } : {}) } as Record<string, unknown>,
    });
    return this.view(tenantId);
  }

  async invalidate(tenantId: string): Promise<void> {
    try {
      await this.redis.client.del(cacheKey(tenantId));
    } catch (error) {
      this.logger.warn(`Could not drop the policy cache for ${tenantId}: ${(error as Error).message}`);
    }
  }
}

function toEffective(row: TenantSecurityPolicy): EffectivePolicy {
  return {
    require2fa: row.require2fa,
    ipAllowlist: row.ipAllowlist,
    passwordMinLength: row.passwordMinLength,
    passwordBreachCheck: row.passwordBreachCheck,
    passwordMaxAgeDays: row.passwordMaxAgeDays,
    sessionMaxAgeDays: row.sessionMaxAgeDays,
    ssoEnforced: row.ssoEnforced,
    candidateRetentionMonths: row.candidateRetentionMonths,
    auditRetentionDays: row.auditRetentionDays,
  };
}
