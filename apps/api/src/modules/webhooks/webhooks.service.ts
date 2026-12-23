import { randomBytes } from 'node:crypto';

import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma, WebhookDelivery, WebhookEndpoint } from '@prisma/client';
import {
  WEBHOOK_DELIVERY_HEADER,
  WEBHOOK_EVENT_HEADER,
  WEBHOOK_SIGNATURE_HEADER,
  buildPaginationMeta,
  type CreateWebhookRequest,
  type Paginated,
  type UpdateWebhookRequest,
  type WebhookDeliveryDetail,
  type WebhookDeliveryQuery,
  type WebhookDeliveryStatus,
  type WebhookDeliveryView,
  type WebhookEndpointView,
  type WebhookEvent,
  type WebhookEventOrPing,
  type WebhookPayload,
  type WebhookWithSecret,
} from '@talentflow/types';

import { ConflictError, NotFoundError, ValidationError } from '@/common/errors/domain-errors';
import { requestContext } from '@/common/request-context';
import type { AppConfig } from '@/config/configuration';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { EntitlementService } from '@/modules/entitlements/entitlement.service';
import { decryptSecret, encryptSecret } from '@/modules/security/crypto.util';

import { WEBHOOK_ATTEMPTS, WEBHOOK_BACKOFF_MS, WebhookEmitter, type StoredWebhookPayload } from './webhook-emitter';
import { sendWebhook, signWebhook, WebhookSendError, type WebhookResponse } from './webhook-sender';
import { assertPublicHost, parseWebhookUrl, WebhookTargetError } from './webhook-target';

const MAX_ENDPOINTS = 20;
/** An endpoint is switched off after this many deliveries in a row fail every attempt. */
export const AUTO_DISABLE_AFTER = 5;
/** Delivery log retention. */
export const DELIVERY_RETENTION_DAYS = 30;

type EndpointWithCreator = WebhookEndpoint & { createdBy: { id: string; firstName: string; lastName: string } | null };

export type DeliveryOutcome = 'SUCCEEDED' | 'RETRY' | 'FAILED' | 'SKIPPED';

/** Thrown by `deliver` when BullMQ should try again later. */
export class WebhookRetryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WebhookRetryError';
  }
}

/**
 * Webhook endpoints, deliveries and the delivery itself (Phase 6 / Module 4).
 * Management routes require `tenant:manage_settings`; secrets are sealed with
 * the platform encryption key and shown once, at creation and rotation.
 */
@Injectable()
export class WebhooksService {
  private readonly logger = new Logger(WebhooksService.name);
  private readonly sealKey: Buffer;
  private readonly allowPrivate: boolean;
  private readonly timeoutMs: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly emitter: WebhookEmitter,
    private readonly entitlements: EntitlementService,
    config: ConfigService<AppConfig, true>,
  ) {
    this.sealKey = config.get('security', { infer: true }).encryptionKey;
    const openApi = config.get('openApi', { infer: true });
    this.allowPrivate = openApi.allowPrivateTargets;
    this.timeoutMs = openApi.webhookTimeoutMs;
  }

  // --- Endpoints -----------------------------------------------------------

  async list(): Promise<WebhookEndpointView[]> {
    const endpoints = await this.prisma.client.webhookEndpoint.findMany({
      include: { createdBy: { select: { id: true, firstName: true, lastName: true } } },
      orderBy: { createdAt: 'asc' },
    });
    return endpoints.map(toEndpointView);
  }

  async create(input: CreateWebhookRequest): Promise<WebhookWithSecret> {
    const tenantId = requestContext.getOrThrow().tenantId as string;
    await this.assertPlan(tenantId);
    if ((await this.prisma.client.webhookEndpoint.count()) >= MAX_ENDPOINTS) {
      throw new ConflictError(`A workspace can have up to ${MAX_ENDPOINTS} webhook endpoints.`);
    }
    const url = await this.checkUrl(input.url);
    const secret = newSecret();
    const endpoint = await this.prisma.client.webhookEndpoint.create({
      data: {
        tenantId,
        url,
        description: input.description ?? null,
        events: [...new Set(input.events)],
        enabled: input.enabled,
        secretSealed: encryptSecret(secret, this.sealKey),
        createdById: requestContext.userId ?? null,
      },
      include: { createdBy: { select: { id: true, firstName: true, lastName: true } } },
    });
    return { endpoint: toEndpointView(endpoint), secret };
  }

  async update(endpointId: string, input: UpdateWebhookRequest): Promise<WebhookEndpointView> {
    const current = await this.find(endpointId);
    const data: Prisma.WebhookEndpointUpdateInput = {};
    if (input.url !== undefined && input.url !== current.url) data.url = await this.checkUrl(input.url);
    if (input.description !== undefined) data.description = input.description;
    if (input.events !== undefined) data.events = [...new Set(input.events)];
    if (input.enabled !== undefined) {
      data.enabled = input.enabled;
      // Turning an endpoint back on clears the automatic switch-off.
      if (input.enabled) Object.assign(data, { disabledAt: null, disabledReason: null, failureCount: 0 });
      else Object.assign(data, { disabledAt: new Date(), disabledReason: 'Turned off by an admin.' });
    }
    const endpoint = await this.prisma.client.webhookEndpoint.update({
      where: { id: current.id },
      data,
      include: { createdBy: { select: { id: true, firstName: true, lastName: true } } },
    });
    return toEndpointView(endpoint);
  }

  async remove(endpointId: string): Promise<{ deleted: true }> {
    const endpoint = await this.find(endpointId);
    await this.prisma.client.webhookEndpoint.delete({ where: { id: endpoint.id } });
    return { deleted: true };
  }

  async rotateSecret(endpointId: string): Promise<WebhookWithSecret> {
    const current = await this.find(endpointId);
    const secret = newSecret();
    const endpoint = await this.prisma.client.webhookEndpoint.update({
      where: { id: current.id },
      data: { secretSealed: encryptSecret(secret, this.sealKey) },
      include: { createdBy: { select: { id: true, firstName: true, lastName: true } } },
    });
    return { endpoint: toEndpointView(endpoint), secret };
  }

  /** "Send test": a `ping`, delivered now (one attempt) so the result shows at once. */
  async test(endpointId: string): Promise<WebhookDeliveryDetail> {
    const endpoint = await this.find(endpointId);
    const tenantId = endpoint.tenantId;
    const payload: StoredWebhookPayload = {
      event: 'ping',
      createdAt: new Date().toISOString(),
      workspace: { id: tenantId },
      data: { endpointId: endpoint.id, message: 'This is a test delivery from TalentFlow.' },
    };
    const delivery = await this.emitter.createDelivery(tenantId, endpoint.id, payload);
    await this.deliver(tenantId, delivery.id, { finalAttempt: true, force: true });
    return this.delivery(endpoint.id, delivery.id);
  }

  // --- Deliveries ----------------------------------------------------------

  async deliveries(endpointId: string, query: WebhookDeliveryQuery): Promise<Paginated<WebhookDeliveryView>> {
    const endpoint = await this.find(endpointId);
    const where: Prisma.WebhookDeliveryWhereInput = { endpointId: endpoint.id, ...(query.status ? { status: query.status } : {}) };
    const [total, rows] = await Promise.all([
      this.prisma.client.webhookDelivery.count({ where }),
      this.prisma.client.webhookDelivery.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
    ]);
    return { items: rows.map(toDeliveryView), meta: buildPaginationMeta(total, query.page, query.pageSize) };
  }

  async delivery(endpointId: string, deliveryId: string): Promise<WebhookDeliveryDetail> {
    const row = await this.prisma.client.webhookDelivery.findFirst({ where: { id: deliveryId, endpointId } });
    if (!row) throw new NotFoundError('Delivery');
    return { ...toDeliveryView(row), payload: bodyOf(row), responseBody: row.responseBody };
  }

  /** Sends a past delivery's payload again, as a new delivery with its own id. */
  async replay(endpointId: string, deliveryId: string): Promise<WebhookDeliveryView> {
    const endpoint = await this.find(endpointId);
    const original = await this.prisma.client.webhookDelivery.findFirst({ where: { id: deliveryId, endpointId: endpoint.id } });
    if (!original) throw new NotFoundError('Delivery');
    if (!endpoint.enabled) throw new ConflictError('Turn the endpoint on before replaying deliveries.');
    const payload = original.payload as unknown as StoredWebhookPayload;
    const copy = await this.emitter.createDelivery(endpoint.tenantId, endpoint.id, { ...payload, createdAt: new Date().toISOString() });
    await this.emitter.enqueue(endpoint.tenantId, copy.id);
    const row = await this.prisma.client.webhookDelivery.findFirstOrThrow({ where: { id: copy.id } });
    return toDeliveryView(row);
  }

  /**
   * One attempt at a delivery (the `webhooks` queue calls this). Throws
   * `WebhookRetryError` when BullMQ should retry; on the final attempt it
   * records the failure instead, so a customer's broken receiver never
   * dead-letters into the platform's failed-jobs table.
   */
  async deliver(
    tenantId: string,
    deliveryId: string,
    options: { finalAttempt: boolean; force?: boolean },
  ): Promise<DeliveryOutcome> {
    return requestContext.runInTenant(tenantId, async () => {
      const row = await this.prisma.client.webhookDelivery.findFirst({ where: { id: deliveryId }, include: { endpoint: true } });
      if (!row || row.status !== 'PENDING') return 'SKIPPED';
      const endpoint = row.endpoint;
      if (!endpoint.enabled && !options.force) {
        await this.prisma.client.webhookDelivery.update({
          where: { id: row.id },
          data: { status: 'FAILED', error: 'The endpoint is turned off.', nextAttemptAt: null },
        });
        return 'FAILED';
      }

      const body = JSON.stringify(bodyOf(row));
      const timestamp = Math.floor(Date.now() / 1000);
      let response: WebhookResponse | null = null;
      let error: string | null = null;
      let durationMs: number | null = null;
      try {
        const secret = decryptSecret(endpoint.secretSealed, this.sealKey);
        response = await sendWebhook(
          endpoint.url,
          body,
          {
            [WEBHOOK_SIGNATURE_HEADER]: signWebhook(secret, timestamp, body),
            [WEBHOOK_EVENT_HEADER]: row.event,
            [WEBHOOK_DELIVERY_HEADER]: row.id,
          },
          { timeoutMs: this.timeoutMs, allowPrivate: this.allowPrivate },
        );
        durationMs = response.durationMs;
        if (response.status < 200 || response.status >= 300) error = `Receiver answered ${response.status}`;
      } catch (caught) {
        error = caught instanceof Error ? caught.message : String(caught);
        if (caught instanceof WebhookSendError) durationMs = caught.durationMs;
      }

      const attempts = row.attempts + 1;
      const now = new Date();
      const result = {
        attempts,
        responseStatus: response?.status ?? null,
        responseBody: response?.body ?? null,
        durationMs,
        error,
      };

      if (!error) {
        await this.prisma.client.webhookDelivery.update({
          where: { id: row.id },
          data: { ...result, status: 'SUCCEEDED', deliveredAt: now, nextAttemptAt: null },
        });
        await this.prisma.client.webhookEndpoint.update({
          where: { id: endpoint.id },
          data: { failureCount: 0, lastDeliveryAt: now },
        });
        return 'SUCCEEDED';
      }

      if (!options.finalAttempt) {
        await this.prisma.client.webhookDelivery.update({
          where: { id: row.id },
          data: { ...result, nextAttemptAt: new Date(now.getTime() + WEBHOOK_BACKOFF_MS * 2 ** (attempts - 1)) },
        });
        throw new WebhookRetryError(error);
      }

      await this.prisma.client.webhookDelivery.update({
        where: { id: row.id },
        data: { ...result, status: 'FAILED', nextAttemptAt: null },
      });
      // A test ping does not count towards switching the endpoint off.
      if (row.event !== 'ping') {
        const failures = endpoint.failureCount + 1;
        const disable = failures >= AUTO_DISABLE_AFTER && endpoint.enabled;
        await this.prisma.client.webhookEndpoint.update({
          where: { id: endpoint.id },
          data: {
            failureCount: failures,
            lastDeliveryAt: now,
            ...(disable
              ? {
                  enabled: false,
                  disabledAt: now,
                  disabledReason: `Turned off after ${failures} deliveries in a row failed (${WEBHOOK_ATTEMPTS} attempts each).`,
                }
              : {}),
          },
        });
        if (disable) this.logger.warn(`Webhook endpoint ${endpoint.id} turned off after ${failures} failed deliveries`);
      }
      return 'FAILED';
    });
  }

  /** Nightly: drops delivery logs older than the retention window, across workspaces (SECURITY.md §3). */
  async cleanup(now = new Date()): Promise<{ deleted: number }> {
    const cutoff = new Date(now.getTime() - DELIVERY_RETENTION_DAYS * 86_400_000);
    const result = await this.prisma.asSystem(() =>
      this.prisma.client.webhookDelivery.deleteMany({ where: { createdAt: { lt: cutoff }, status: { not: 'PENDING' } } }),
    );
    return { deleted: result.count };
  }

  // --- Helpers -------------------------------------------------------------

  private async find(endpointId: string): Promise<EndpointWithCreator> {
    const endpoint = await this.prisma.client.webhookEndpoint.findFirst({
      where: { id: endpointId },
      include: { createdBy: { select: { id: true, firstName: true, lastName: true } } },
    });
    if (!endpoint) throw new NotFoundError('Webhook endpoint');
    return endpoint;
  }

  private async checkUrl(raw: string): Promise<string> {
    try {
      const url = parseWebhookUrl(raw, this.allowPrivate);
      await assertPublicHost(url, this.allowPrivate);
      return url.toString();
    } catch (error) {
      if (error instanceof WebhookTargetError) {
        throw new ValidationError(error.message, { field: 'url' });
      }
      throw error;
    }
  }

  /** Webhooks ride on API access: a plan without API calls (Starter) cannot add endpoints. */
  private async assertPlan(tenantId: string): Promise<void> {
    const limit = await this.entitlements.limit(tenantId, 'apiCallsPerMonth');
    if (limit === 0) await this.entitlements.assertWithinLimit(tenantId, 'apiCallsPerMonth', 1);
  }
}

function newSecret(): string {
  return `whsec_${randomBytes(24).toString('base64url')}`;
}

function bodyOf(row: WebhookDelivery): WebhookPayload {
  const stored = row.payload as unknown as StoredWebhookPayload;
  return { id: row.id, event: stored.event, createdAt: stored.createdAt, workspace: stored.workspace, data: stored.data };
}

function toEndpointView(endpoint: EndpointWithCreator): WebhookEndpointView {
  return {
    id: endpoint.id,
    url: endpoint.url,
    description: endpoint.description,
    events: endpoint.events as WebhookEvent[],
    enabled: endpoint.enabled,
    failureCount: endpoint.failureCount,
    disabledAt: endpoint.disabledAt?.toISOString() ?? null,
    disabledReason: endpoint.disabledReason,
    lastDeliveryAt: endpoint.lastDeliveryAt?.toISOString() ?? null,
    createdBy: endpoint.createdBy
      ? { id: endpoint.createdBy.id, fullName: `${endpoint.createdBy.firstName} ${endpoint.createdBy.lastName}`.trim() }
      : null,
    createdAt: endpoint.createdAt.toISOString(),
  };
}

function toDeliveryView(row: WebhookDelivery): WebhookDeliveryView {
  return {
    id: row.id,
    endpointId: row.endpointId,
    event: row.event as WebhookEventOrPing,
    status: row.status as WebhookDeliveryStatus,
    attempts: row.attempts,
    responseStatus: row.responseStatus,
    error: row.error,
    durationMs: row.durationMs,
    nextAttemptAt: row.nextAttemptAt?.toISOString() ?? null,
    deliveredAt: row.deliveredAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}
