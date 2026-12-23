import { createHmac, randomBytes } from 'node:crypto';

import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { ApiKey } from '@prisma/client';
import {
  API_KEY_PREFIX,
  apiKeyPermissions,
  type ApiKeyQuery,
  type ApiKeyStatus,
  type ApiKeyView,
  type ApiScope,
  type CreateApiKeyRequest,
  type CreatedApiKey,
} from '@talentflow/types';

import type { AuthenticatedUser } from '@/common/auth/principal';
import { ConflictError, ForbiddenError, NotFoundError, RateLimitedError, UnauthorizedError } from '@/common/errors/domain-errors';
import { requestContext } from '@/common/request-context';
import type { AppConfig } from '@/config/configuration';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { RedisService } from '@/infra/redis/redis.service';
import { SessionService } from '@/modules/auth/session.service';
import { EntitlementService } from '@/modules/entitlements/entitlement.service';

/** Secret part of a key: 24 random bytes, base64url (32 characters). */
const SECRET_BYTES = 24;
const KEY_PATTERN = /^tf_live_[A-Za-z0-9_-]{32}$/;
/** Characters kept for display (`tf_live_` + 8). */
const DISPLAY_PREFIX_LENGTH = API_KEY_PREFIX.length + 8;
const MAX_ACTIVE_KEYS_PER_USER = 25;
/** `lastUsedAt` is written at most this often per key. */
const TOUCH_INTERVAL_MS = 60_000;
/** Unknown keys tried from one address per minute before it is refused outright. */
const BAD_KEY_LIMIT_PER_MINUTE = 30;

type KeyWithOwner = ApiKey & { user: { id: string; firstName: string; lastName: string } };

/**
 * Personal API keys (Phase 6 / Module 4).
 *
 * Only an HMAC of the key is stored, under the platform encryption key, so a
 * database leak alone yields no usable key. Authentication looks the hash up
 * across workspaces (the key is what tells us the workspace), then resolves the
 * owner exactly as a session would — a disabled user or a suspended workspace
 * stops the key — and narrows the owner's permissions to the key's scopes.
 */
@Injectable()
export class ApiKeysService {
  private readonly logger = new Logger(ApiKeysService.name);
  private readonly hashKey: Buffer;

  constructor(
    private readonly prisma: PrismaService,
    private readonly session: SessionService,
    private readonly entitlements: EntitlementService,
    private readonly redis: RedisService,
    config: ConfigService<AppConfig, true>,
  ) {
    this.hashKey = config.get('security', { infer: true }).encryptionKey;
  }

  async list(user: AuthenticatedUser, query: ApiKeyQuery): Promise<ApiKeyView[]> {
    const everyone = query.all && user.permissions.includes('tenant:manage_settings');
    const keys = await this.prisma.client.apiKey.findMany({
      where: everyone ? {} : { userId: user.id },
      include: { user: { select: { id: true, firstName: true, lastName: true } } },
      orderBy: [{ revokedAt: { sort: 'desc', nulls: 'first' } }, { createdAt: 'desc' }],
      take: 500,
    });
    return keys.map((key) => toView(key));
  }

  async create(user: AuthenticatedUser, input: CreateApiKeyRequest): Promise<CreatedApiKey> {
    await this.assertApiAccess(user.tenantId);

    const active = await this.prisma.client.apiKey.count({
      where: { userId: user.id, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
    });
    if (active >= MAX_ACTIVE_KEYS_PER_USER) {
      throw new ConflictError(`You already have ${MAX_ACTIVE_KEYS_PER_USER} active keys. Revoke one you no longer use first.`);
    }

    const secret = `${API_KEY_PREFIX}${randomBytes(SECRET_BYTES).toString('base64url')}`;
    const key = await this.prisma.client.apiKey.create({
      data: {
        tenantId: user.tenantId,
        userId: user.id,
        name: input.name,
        prefix: secret.slice(0, DISPLAY_PREFIX_LENGTH),
        hash: this.hash(secret),
        scopes: [...new Set(input.scopes)],
        expiresAt: input.expiresInDays ? new Date(Date.now() + input.expiresInDays * 86_400_000) : null,
      },
      include: { user: { select: { id: true, firstName: true, lastName: true } } },
    });
    return { key: toView(key), secret };
  }

  /** Owners revoke their own keys; workspace admins revoke anyone's. */
  async revoke(user: AuthenticatedUser, keyId: string): Promise<ApiKeyView> {
    const key = await this.prisma.client.apiKey.findFirst({
      where: { id: keyId },
      include: { user: { select: { id: true, firstName: true, lastName: true } } },
    });
    if (!key) throw new NotFoundError('API key');
    if (key.userId !== user.id && !user.permissions.includes('tenant:manage_settings')) {
      throw new ForbiddenError('You can only revoke your own API keys.');
    }
    if (key.revokedAt) return toView(key);

    const revoked = await this.prisma.client.apiKey.update({
      where: { id: key.id },
      data: { revokedAt: new Date(), revokedById: user.id },
      include: { user: { select: { id: true, firstName: true, lastName: true } } },
    });
    return toView(revoked);
  }

  /**
   * Turns a raw key into a principal. Called by `JwtAuthGuard` on API routes.
   * The returned principal is never a super admin, whatever the owner is:
   * platform powers do not travel on a key.
   */
  async authenticate(raw: string, ip: string | undefined): Promise<AuthenticatedUser> {
    const candidate = raw.trim();
    if (!KEY_PATTERN.test(candidate)) {
      await this.countBadAttempt(ip);
      throw new UnauthorizedError('Invalid API key.');
    }

    // The key is what names the workspace, so this lookup cannot be tenant-scoped (SECURITY.md §3).
    const key = await this.prisma.asSystem(() =>
      this.prisma.client.apiKey.findUnique({ where: { hash: this.hash(candidate) } }),
    );
    if (!key) {
      await this.countBadAttempt(ip);
      throw new UnauthorizedError('Invalid API key.');
    }
    if (key.revokedAt) throw new UnauthorizedError('This API key was revoked.');
    if (key.expiresAt && key.expiresAt.getTime() <= Date.now()) throw new UnauthorizedError('This API key has expired.');

    requestContext.patch({ tenantId: key.tenantId, userId: key.userId, authMethod: 'apikey', apiKeyId: key.id });
    const owner = await this.session.resolveAuthenticatedUser({
      sub: key.userId,
      tid: key.tenantId,
      sid: `apikey:${key.id}`,
      amr: 'apikey',
    });
    if (owner.tenantId !== key.tenantId) throw new UnauthorizedError('Invalid API key.');

    await this.touch(key, ip);

    return {
      ...owner,
      isSuperAdmin: false,
      isImpersonating: false,
      permissions: apiKeyPermissions(owner.permissions, key.scopes),
      apiKey: { id: key.id, scopes: key.scopes },
    };
  }

  /** 402 when the plan includes no API calls (Starter). */
  async assertApiAccess(tenantId: string): Promise<void> {
    const limit = await this.entitlements.limit(tenantId, 'apiCallsPerMonth');
    if (limit === 0) await this.entitlements.assertWithinLimit(tenantId, 'apiCallsPerMonth', 1);
  }

  hash(secret: string): string {
    return createHmac('sha256', this.hashKey).update(`api-key:${secret}`).digest('hex');
  }

  private async touch(key: ApiKey, ip: string | undefined): Promise<void> {
    if (key.lastUsedAt && Date.now() - key.lastUsedAt.getTime() < TOUCH_INTERVAL_MS && key.lastUsedIp === (ip ?? null)) return;
    try {
      await requestContext.runInTenant(key.tenantId, () =>
        this.prisma.client.apiKey.update({ where: { id: key.id }, data: { lastUsedAt: new Date(), lastUsedIp: ip ?? null } }),
      );
    } catch (error) {
      this.logger.warn(`Could not record API key use: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** Slows key guessing from one address. Fails open if Redis is down. */
  private async countBadAttempt(ip: string | undefined): Promise<void> {
    if (!ip) return;
    const bucket = `apikey:bad:${ip}:${Math.floor(Date.now() / 60_000)}`;
    let count = 0;
    try {
      const results = (await this.redis.client.multi().incr(bucket).expire(bucket, 90).exec()) ?? [];
      count = Number(results[0]?.[1] ?? 0);
    } catch {
      return;
    }
    if (count > BAD_KEY_LIMIT_PER_MINUTE) {
      throw new RateLimitedError('Too many invalid API keys from this address. Try again in a minute.', 60);
    }
  }
}

export function apiKeyStatus(key: Pick<ApiKey, 'revokedAt' | 'expiresAt'>, now = new Date()): ApiKeyStatus {
  if (key.revokedAt) return 'revoked';
  if (key.expiresAt && key.expiresAt.getTime() <= now.getTime()) return 'expired';
  return 'active';
}

function toView(key: KeyWithOwner): ApiKeyView {
  return {
    id: key.id,
    name: key.name,
    prefix: key.prefix,
    scopes: key.scopes as ApiScope[],
    owner: { id: key.user.id, fullName: `${key.user.firstName} ${key.user.lastName}`.trim() },
    status: apiKeyStatus(key),
    lastUsedAt: key.lastUsedAt?.toISOString() ?? null,
    lastUsedIp: key.lastUsedIp,
    expiresAt: key.expiresAt?.toISOString() ?? null,
    revokedAt: key.revokedAt?.toISOString() ?? null,
    createdAt: key.createdAt.toISOString(),
  };
}
