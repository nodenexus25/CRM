import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { WebhookEvent, WebhookEventOrPing } from '@talentflow/types';
import type { Queue } from 'bullmq';

import { requestContext } from '@/common/request-context';
import { PrismaService } from '@/infra/prisma/prisma.service';
import { QUEUE_NAMES, type WebhooksJob } from '@/infra/queue/queue.constants';

/** Retries: 1, 2, 4 … 64 minutes apart — about two hours in all. */
export const WEBHOOK_ATTEMPTS = 8;
export const WEBHOOK_BACKOFF_MS = 60_000;

/** What a delivery stores; the delivery id is added when it is sent. */
export interface StoredWebhookPayload {
  event: WebhookEventOrPing;
  createdAt: string;
  workspace: { id: string };
  data: Record<string, unknown>;
}

/**
 * Fans an event out to the workspace's subscribed endpoints (Phase 6 / Module 4).
 *
 * Called by the services that own the change, after their write has
 * committed. It never throws: a webhook problem must not fail the user's
 * action, so errors are logged and the event is dropped for that call.
 * Payloads are deliberately thin (ids and a few non-sensitive fields).
 */
@Injectable()
export class WebhookEmitter {
  private readonly logger = new Logger(WebhookEmitter.name);

  constructor(
    private readonly prisma: PrismaService,
    @InjectQueue(QUEUE_NAMES.webhooks) private readonly queue: Queue<WebhooksJob>,
  ) {}

  async emit(tenantId: string, event: WebhookEvent, data: Record<string, unknown>): Promise<void> {
    try {
      const endpoints = await requestContext.runInTenant(tenantId, () =>
        this.prisma.client.webhookEndpoint.findMany({
          where: { enabled: true, events: { has: event } },
          select: { id: true },
        }),
      );
      if (endpoints.length === 0) return;
      const payload: StoredWebhookPayload = { event, createdAt: new Date().toISOString(), workspace: { id: tenantId }, data };
      for (const endpoint of endpoints) {
        const delivery = await this.createDelivery(tenantId, endpoint.id, payload);
        await this.enqueue(tenantId, delivery.id);
      }
    } catch (error) {
      this.logger.warn(`Could not queue ${event} webhooks: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  createDelivery(tenantId: string, endpointId: string, payload: StoredWebhookPayload): Promise<{ id: string }> {
    return requestContext.runInTenant(tenantId, () =>
      this.prisma.client.webhookDelivery.create({
        data: {
          tenantId,
          endpointId,
          event: payload.event,
          payload: payload as unknown as Prisma.InputJsonValue,
          nextAttemptAt: new Date(),
        },
        select: { id: true },
      }),
    );
  }

  async enqueue(tenantId: string, deliveryId: string): Promise<void> {
    await this.queue.add(
      'deliver',
      { kind: 'deliver', tenantId, deliveryId },
      {
        jobId: `webhook-${deliveryId}`,
        attempts: WEBHOOK_ATTEMPTS,
        backoff: { type: 'exponential', delay: WEBHOOK_BACKOFF_MS },
        removeOnComplete: 200,
        removeOnFail: 500,
      },
    );
  }
}
