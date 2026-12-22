import { createHash } from 'node:crypto';

import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { AppConfig } from '@/config/configuration';
import { RedisService } from '@/infra/redis/redis.service';

/**
 * Redis response cache for metric queries.
 *
 * Keys embed a per-tenant version counter (`metrics:{tenant}:{version}:{hash}`),
 * so invalidating a tenant is one `INCR` — no key scans — and stale entries
 * simply age out under their TTL. Every cache failure degrades to a miss.
 */
@Injectable()
export class MetricsCacheService {
  private readonly logger = new Logger(MetricsCacheService.name);
  private readonly ttlSeconds: number;

  constructor(
    private readonly redis: RedisService,
    config: ConfigService<AppConfig, true>,
  ) {
    this.ttlSeconds = config.get('metrics', { infer: true }).cacheTtlSeconds;
  }

  async version(tenantId: string): Promise<string> {
    try {
      return (await this.redis.client.get(versionKey(tenantId))) ?? '0';
    } catch {
      return 'unavailable';
    }
  }

  async bump(tenantId: string): Promise<void> {
    try {
      await this.redis.client.incr(versionKey(tenantId));
    } catch (error) {
      this.logger.warn(`Could not bump metrics version: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** Fire-and-forget bump, for write hooks that must not wait on Redis. */
  bumpSoon(tenantId: string): void {
    void this.bump(tenantId);
  }

  key(tenantId: string, version: string, payload: unknown): string {
    const hash = createHash('sha1').update(JSON.stringify(payload)).digest('base64url');
    return `metrics:${tenantId}:${version}:${hash}`;
  }

  async get<T>(key: string): Promise<T | null> {
    if (this.ttlSeconds === 0 || key.includes(':unavailable:')) return null;
    try {
      const raw = await this.redis.client.get(key);
      return raw ? (JSON.parse(raw) as T) : null;
    } catch {
      return null;
    }
  }

  async set(key: string, value: unknown): Promise<void> {
    if (this.ttlSeconds === 0 || key.includes(':unavailable:')) return;
    try {
      await this.redis.client.set(key, JSON.stringify(value), 'EX', this.ttlSeconds);
    } catch {
      // A cache write failure only costs the next request a recompute.
    }
  }
}

function versionKey(tenantId: string): string {
  return `metrics:ver:${tenantId}`;
}
