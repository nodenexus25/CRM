import { randomUUID } from 'node:crypto';

import { CanActivate, ExecutionContext, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Response } from 'express';

import { RateLimitedError, UnauthorizedError } from '@/common/errors/domain-errors';
import { requestContext } from '@/common/request-context';
import type { AppConfig } from '@/config/configuration';
import { RedisService } from '@/infra/redis/redis.service';
import { EntitlementService } from '@/modules/entitlements/entitlement.service';
import { UsageService } from '@/modules/entitlements/usage.service';

/**
 * Runs on every public API route after the global guards (Phase 6 / Module 4):
 *
 * 1. a per-key rate limit (fixed one-minute window in Redis), reported in
 *    `X-RateLimit-*` headers and answered with 429 + `Retry-After` past it;
 * 2. the plan's monthly `apiCallsPerMonth` limit (402 past it);
 * 3. meters the call. Each request is its own unit of work, so the usage
 *    idempotency key is random — a client-chosen request id could otherwise
 *    be replayed to dodge metering.
 */
@Injectable()
export class ApiQuotaGuard implements CanActivate {
  private readonly logger = new Logger(ApiQuotaGuard.name);
  private readonly limitPerMinute: number;

  constructor(
    private readonly redis: RedisService,
    private readonly entitlements: EntitlementService,
    private readonly usage: UsageService,
    config: ConfigService<AppConfig, true>,
  ) {
    this.limitPerMinute = config.get('openApi', { infer: true }).rateLimitPerMinute;
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const current = requestContext.get();
    const keyId = current?.apiKeyId;
    const tenantId = current?.tenantId;
    if (!keyId || !tenantId) throw new UnauthorizedError('Send an API key.');

    const response = context.switchToHttp().getResponse<Response>();
    const now = Date.now();
    const window = Math.floor(now / 60_000);
    const resetAt = (window + 1) * 60;
    const count = await this.hit(`apikey:rl:${keyId}:${window}`);

    response.setHeader('X-RateLimit-Limit', String(this.limitPerMinute));
    response.setHeader('X-RateLimit-Remaining', String(Math.max(0, this.limitPerMinute - count)));
    response.setHeader('X-RateLimit-Reset', String(resetAt));
    if (count > this.limitPerMinute) {
      const retryAfter = Math.max(1, resetAt - Math.floor(now / 1000));
      response.setHeader('Retry-After', String(retryAfter));
      throw new RateLimitedError(`This API key is limited to ${this.limitPerMinute} requests a minute.`, retryAfter);
    }

    await this.entitlements.assertWithinLimit(tenantId, 'apiCallsPerMonth', 1);
    await this.usage.record({
      tenantId,
      key: 'apiCallsPerMonth',
      idempotencyKey: `api:${randomUUID()}`,
      metadata: { apiKeyId: keyId },
    });
    return true;
  }

  /** Fails open (count 0) when Redis is unreachable: a cache outage must not become an API outage. */
  private async hit(bucket: string): Promise<number> {
    try {
      const results = (await this.redis.client.multi().incr(bucket).expire(bucket, 90).exec()) ?? [];
      return Number(results[0]?.[1] ?? 0);
    } catch (error) {
      this.logger.warn(`API rate-limit check failed: ${error instanceof Error ? error.message : String(error)}`);
      return 0;
    }
  }
}
