import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { SessionItem, TrustedDeviceItem } from '@talentflow/types';

import { AuditService } from '@/common/audit/audit.service';
import { NotFoundError } from '@/common/errors/domain-errors';
import type { AppConfig } from '@/config/configuration';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { RedisService } from '@/infra/redis/redis.service';
import { parseDurationToSeconds } from '@/modules/auth/token.service';

import { describeUserAgent } from './user-agent';

const revokedKey = (sid: string) => `session:revoked:${sid}`;

/**
 * Sessions are refresh-token families. Revoking one revokes every token in
 * the family (so it cannot refresh) and marks the family id in Redis for the
 * lifetime of an access token, so the access token already in that browser
 * stops working on its next request instead of after up to 15 minutes.
 */
@Injectable()
export class SessionsService {
  private readonly logger = new Logger(SessionsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly audit: AuditService,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  async list(userId: string, currentSessionId: string | null): Promise<SessionItem[]> {
    const now = new Date();
    const active = await this.prisma.client.refreshToken.findMany({
      where: { userId, revokedAt: null, expiresAt: { gt: now } },
      orderBy: { createdAt: 'desc' },
    });
    const familyIds = [...new Set(active.map((token) => token.familyId))];
    if (familyIds.length === 0) return [];
    const starts = await this.prisma.client.refreshToken.groupBy({
      by: ['familyId'],
      where: { userId, familyId: { in: familyIds } },
      _min: { createdAt: true },
    });
    const startedAt = new Map(starts.map((row) => [row.familyId, row._min.createdAt]));

    const seen = new Set<string>();
    const items: SessionItem[] = [];
    for (const token of active) {
      if (seen.has(token.familyId)) continue;
      seen.add(token.familyId);
      const lastActive = token.lastUsedAt && token.lastUsedAt > token.createdAt ? token.lastUsedAt : token.createdAt;
      items.push({
        id: token.familyId,
        current: token.familyId === currentSessionId,
        userAgent: token.userAgent,
        device: describeUserAgent(token.userAgent),
        ip: token.ip,
        authMethod: token.authMethod,
        startedAt: (startedAt.get(token.familyId) ?? token.createdAt).toISOString(),
        lastActiveAt: lastActive.toISOString(),
        expiresAt: token.expiresAt.toISOString(),
      });
    }
    return items.sort((a, b) => Number(b.current) - Number(a.current) || b.lastActiveAt.localeCompare(a.lastActiveAt));
  }

  async revoke(userId: string, sessionId: string): Promise<void> {
    const result = await this.prisma.client.refreshToken.updateMany({
      where: { userId, familyId: sessionId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (result.count === 0) throw new NotFoundError('Session', sessionId);
    await this.markRevoked([sessionId]);
    await this.audit.record({ action: 'LOGOUT', entity: 'User', entityId: userId, description: 'Signed out a session' });
  }

  /** "Sign out everywhere else". Returns how many sessions ended. */
  async revokeOthers(userId: string, currentSessionId: string | null): Promise<number> {
    const families = await this.activeFamilies(userId);
    const others = families.filter((id) => id !== currentSessionId);
    if (others.length === 0) return 0;
    await this.prisma.client.refreshToken.updateMany({
      where: { userId, familyId: { in: others }, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    await this.markRevoked(others);
    await this.audit.record({
      action: 'LOGOUT',
      entity: 'User',
      entityId: userId,
      description: `Signed out ${others.length} other session(s)`,
    });
    return others.length;
  }

  /** Every session of a user: password change, 2FA reset, deactivation. */
  async revokeAll(userId: string): Promise<number> {
    const families = await this.activeFamilies(userId);
    if (families.length === 0) return 0;
    await this.prisma.client.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    await this.markRevoked(families);
    return families.length;
  }

  /** Admin action: sign a member of this workspace out everywhere. 404 for anyone outside it. */
  async signOutMember(userId: string): Promise<number> {
    const target = await this.prisma.client.user.findFirst({ where: { id: userId, deletedAt: null }, select: { id: true } });
    if (!target) throw new NotFoundError('User', userId);
    const revoked = await this.revokeAll(userId);
    await this.audit.record({ action: 'LOGOUT', entity: 'User', entityId: userId, description: 'Signed the member out of every session' });
    return revoked;
  }

  async isRevoked(sessionId: string): Promise<boolean> {
    try {
      return (await this.redis.client.exists(revokedKey(sessionId))) === 1;
    } catch {
      // Redis unavailable: the refresh-token check still ends the session within one access-token lifetime.
      return false;
    }
  }

  async markRevoked(sessionIds: string[]): Promise<void> {
    const ttl = parseDurationToSeconds(this.config.get('jwt', { infer: true }).accessTtl, 900) + 60;
    try {
      const pipeline = this.redis.client.pipeline();
      for (const id of sessionIds) pipeline.set(revokedKey(id), '1', 'EX', ttl);
      await pipeline.exec();
    } catch (error) {
      this.logger.warn(`Could not mark sessions revoked: ${(error as Error).message}`);
    }
  }

  // ---------------------------------------------------------------------------
  // Trusted devices ("remember this device")
  // ---------------------------------------------------------------------------

  async listTrustedDevices(userId: string): Promise<TrustedDeviceItem[]> {
    const devices = await this.prisma.client.trustedDevice.findMany({
      where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
    });
    return devices.map((device) => ({
      id: device.id,
      label: device.label,
      ip: device.ip,
      createdAt: device.createdAt.toISOString(),
      lastUsedAt: device.lastUsedAt?.toISOString() ?? null,
      expiresAt: device.expiresAt.toISOString(),
    }));
  }

  async revokeTrustedDevice(userId: string, deviceId: string): Promise<void> {
    const result = await this.prisma.client.trustedDevice.updateMany({
      where: { id: deviceId, userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (result.count === 0) throw new NotFoundError('Trusted device', deviceId);
  }

  async revokeAllTrustedDevices(userId: string): Promise<void> {
    await this.prisma.client.trustedDevice.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
  }

  private async activeFamilies(userId: string): Promise<string[]> {
    const rows = await this.prisma.client.refreshToken.findMany({
      where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
      select: { familyId: true },
      distinct: ['familyId'],
    });
    return rows.map((row) => row.familyId);
  }
}
