import { BullModule } from '@nestjs/bullmq';
import { Global, Module } from '@nestjs/common';

import { QUEUE_NAMES } from '@/infra/queue/queue.constants';

import { WebhookEmitter } from './webhook-emitter';
import { WebhooksController } from './webhooks.controller';
import { WebhooksProcessor } from './webhooks.processor';
import { WebhooksService } from './webhooks.service';

/**
 * Outgoing webhooks (Phase 6 / Module 4). Global so the services that own a
 * change (candidates, jobs, applications, placements) can inject
 * `WebhookEmitter` without import cycles.
 */
@Global()
@Module({
  imports: [BullModule.registerQueue({ name: QUEUE_NAMES.webhooks })],
  controllers: [WebhooksController],
  providers: [WebhookEmitter, WebhooksService, WebhooksProcessor],
  exports: [WebhookEmitter],
})
export class WebhooksModule {}
