import { Controller, Delete, Get, HttpCode, Patch, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  createWebhookSchema,
  idSchema,
  updateWebhookSchema,
  webhookDeliveryQuerySchema,
  type CreateWebhookRequest,
  type Paginated,
  type UpdateWebhookRequest,
  type WebhookDeliveryDetail,
  type WebhookDeliveryQuery,
  type WebhookDeliveryView,
  type WebhookEndpointView,
  type WebhookWithSecret,
} from '@talentflow/types';
import { z } from 'zod';

import { Audit } from '@/common/decorators/audit.decorator';
import { RequirePermissions } from '@/common/decorators/require-permissions.decorator';
import { ZodBody, ZodParam, ZodQuery } from '@/common/decorators/zod.decorator';

import { WebhooksService } from './webhooks.service';

const idParamSchema = z.object({ id: idSchema });
const deliveryParamSchema = z.object({ id: idSchema, deliveryId: idSchema });

/** Webhook endpoints and their delivery log (Settings → API & webhooks). Admins only. */
@ApiTags('webhooks')
@Controller('webhooks')
@RequirePermissions('tenant:manage_settings')
export class WebhooksController {
  constructor(private readonly webhooks: WebhooksService) {}

  @Get()
  @ApiOperation({ summary: 'List webhook endpoints' })
  list(): Promise<WebhookEndpointView[]> {
    return this.webhooks.list();
  }

  @Post()
  @Audit({ action: 'CREATE', entity: 'WebhookEndpoint' })
  @ApiOperation({ summary: 'Add an endpoint; the signing secret is returned once' })
  create(@ZodBody(createWebhookSchema) body: CreateWebhookRequest): Promise<WebhookWithSecret> {
    return this.webhooks.create(body);
  }

  @Patch(':id')
  @Audit({ action: 'UPDATE', entity: 'WebhookEndpoint' })
  update(@ZodParam(idParamSchema) params: { id: string }, @ZodBody(updateWebhookSchema) body: UpdateWebhookRequest): Promise<WebhookEndpointView> {
    return this.webhooks.update(params.id, body);
  }

  @Delete(':id')
  @Audit({ action: 'DELETE', entity: 'WebhookEndpoint' })
  remove(@ZodParam(idParamSchema) params: { id: string }): Promise<{ deleted: true }> {
    return this.webhooks.remove(params.id);
  }

  @Post(':id/rotate-secret')
  @HttpCode(200)
  @Audit({ action: 'UPDATE', entity: 'WebhookEndpoint', description: 'Rotated the signing secret' })
  rotate(@ZodParam(idParamSchema) params: { id: string }): Promise<WebhookWithSecret> {
    return this.webhooks.rotateSecret(params.id);
  }

  @Post(':id/test')
  @HttpCode(200)
  @ApiOperation({ summary: 'Send a ping now and return the result' })
  test(@ZodParam(idParamSchema) params: { id: string }): Promise<WebhookDeliveryDetail> {
    return this.webhooks.test(params.id);
  }

  @Get(':id/deliveries')
  deliveries(
    @ZodParam(idParamSchema) params: { id: string },
    @ZodQuery(webhookDeliveryQuerySchema) query: WebhookDeliveryQuery,
  ): Promise<Paginated<WebhookDeliveryView>> {
    return this.webhooks.deliveries(params.id, query);
  }

  @Get(':id/deliveries/:deliveryId')
  delivery(@ZodParam(deliveryParamSchema) params: { id: string; deliveryId: string }): Promise<WebhookDeliveryDetail> {
    return this.webhooks.delivery(params.id, params.deliveryId);
  }

  @Post(':id/deliveries/:deliveryId/replay')
  @HttpCode(202)
  replay(@ZodParam(deliveryParamSchema) params: { id: string; deliveryId: string }): Promise<WebhookDeliveryView> {
    return this.webhooks.replay(params.id, params.deliveryId);
  }
}
