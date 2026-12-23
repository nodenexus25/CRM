import { Controller, Delete, Get, Post, Res } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  apiKeyQuerySchema,
  createApiKeySchema,
  idSchema,
  type ApiKeyQuery,
  type ApiKeyView,
  type CreateApiKeyRequest,
  type CreatedApiKey,
} from '@talentflow/types';
import type { Response } from 'express';
import { z } from 'zod';

import type { AuthenticatedUser } from '@/common/auth/principal';
import { AllowNoTenant } from '@/common/decorators/allow-no-tenant.decorator';
import { Audit } from '@/common/decorators/audit.decorator';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { Public } from '@/common/decorators/public.decorator';
import { ZodBody, ZodParam, ZodQuery } from '@/common/decorators/zod.decorator';
import type { AppConfig } from '@/config/configuration';

import { ApiKeysService } from './api-keys.service';
import { buildOpenApiDocument } from './openapi-document';

const idParamSchema = z.object({ id: idSchema });

/**
 * Personal API keys, managed from Settings → API & webhooks. Any signed-in
 * user may hold keys (a key can never do more than its owner); workspace
 * admins (`tenant:manage_settings`) see and revoke everyone's.
 */
@ApiTags('api-keys')
@Controller('api-keys')
export class ApiKeysController {
  constructor(private readonly keys: ApiKeysService) {}

  @Get()
  @ApiOperation({ summary: 'List your API keys (admins: ?all=true for the workspace)' })
  list(@CurrentUser() user: AuthenticatedUser, @ZodQuery(apiKeyQuerySchema) query: ApiKeyQuery): Promise<ApiKeyView[]> {
    return this.keys.list(user, query);
  }

  @Post()
  @Audit({ action: 'CREATE', entity: 'ApiKey', description: 'Created an API key' })
  @ApiOperation({ summary: 'Create an API key; the secret is returned once' })
  create(@CurrentUser() user: AuthenticatedUser, @ZodBody(createApiKeySchema) body: CreateApiKeyRequest): Promise<CreatedApiKey> {
    return this.keys.create(user, body);
  }

  @Delete(':id')
  @Audit({ action: 'DELETE', entity: 'ApiKey', description: 'Revoked an API key' })
  @ApiOperation({ summary: 'Revoke an API key' })
  revoke(@CurrentUser() user: AuthenticatedUser, @ZodParam(idParamSchema) params: { id: string }): Promise<ApiKeyView> {
    return this.keys.revoke(user, params.id);
  }
}

/** The public API's OpenAPI document, readable without a key. */
@ApiTags('open')
@Controller('open')
@Public()
@AllowNoTenant()
export class OpenApiDocsController {
  private readonly document: Record<string, unknown>;

  constructor(config: ConfigService<AppConfig, true>) {
    const base = config.get('apiUrl', { infer: true }).replace(/\/+$/, '');
    const prefix = config.get('apiPrefix', { infer: true }).replace(/^\/+|\/+$/g, '');
    this.document = buildOpenApiDocument(`${base}/${prefix}/open`);
  }

  @Get('openapi.json')
  @ApiOperation({ summary: 'OpenAPI 3.1 description of the public API' })
  serve(@Res() response: Response): void {
    response.status(200).setHeader('Cache-Control', 'public, max-age=300').json(this.document);
  }
}
