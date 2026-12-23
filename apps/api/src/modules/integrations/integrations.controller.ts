import { Controller, Delete, Get, HttpCode, Patch, Post, Query, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  idSchema,
  mailboxProviderSchema,
  updateMailboxSchema,
  type ConnectMailboxResponse,
  type IntegrationsOverview,
  type MailboxConnectionView,
  type MailboxProvider,
  type UpdateMailboxRequest,
} from '@talentflow/types';
import type { Response } from 'express';
import { z } from 'zod';

import type { AuthenticatedUser } from '@/common/auth/principal';
import { AllowNoTenant } from '@/common/decorators/allow-no-tenant.decorator';
import { Audit } from '@/common/decorators/audit.decorator';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { Public } from '@/common/decorators/public.decorator';
import { ZodBody, ZodParam } from '@/common/decorators/zod.decorator';

import { IntegrationsService } from './integrations.service';

const idParamSchema = z.object({ id: idSchema });
const providerParamSchema = z.object({ provider: z.string().transform((value) => value.toUpperCase()).pipe(mailboxProviderSchema) });

/**
 * A user's own connected Google / Microsoft accounts (Settings → Integrations).
 * Personal: everyone manages only their own connections.
 */
@ApiTags('integrations')
@Controller('integrations/mailboxes')
export class IntegrationsController {
  constructor(private readonly integrations: IntegrationsService) {}

  @Get()
  @ApiOperation({ summary: 'Providers available and your connected accounts' })
  overview(@CurrentUser() user: AuthenticatedUser): Promise<IntegrationsOverview> {
    return this.integrations.overview(user);
  }

  @Post(':provider/connect')
  @HttpCode(200)
  @ApiOperation({ summary: 'Start connecting an account; send the browser to the returned URL' })
  connect(@CurrentUser() user: AuthenticatedUser, @ZodParam(providerParamSchema) params: { provider: MailboxProvider }): ConnectMailboxResponse {
    return this.integrations.connect(user, params.provider);
  }

  @Patch(':id')
  update(
    @CurrentUser() user: AuthenticatedUser,
    @ZodParam(idParamSchema) params: { id: string },
    @ZodBody(updateMailboxSchema) body: UpdateMailboxRequest,
  ): Promise<MailboxConnectionView> {
    return this.integrations.update(user, params.id, body);
  }

  @Post(':id/sync')
  @HttpCode(202)
  sync(@CurrentUser() user: AuthenticatedUser, @ZodParam(idParamSchema) params: { id: string }): Promise<{ queued: true }> {
    return this.integrations.syncNow(user, params.id);
  }

  @Delete(':id')
  @Audit({ action: 'DELETE', entity: 'MailboxConnection', description: 'Disconnected a mailbox' })
  disconnect(@CurrentUser() user: AuthenticatedUser, @ZodParam(idParamSchema) params: { id: string }): Promise<{ disconnected: true }> {
    return this.integrations.disconnect(user, params.id);
  }
}

/**
 * Where Google and Microsoft send the browser back after consent. Public: the
 * signed `state` is the only thing trusted, and the answer is always a
 * redirect to the web app's integrations page.
 */
@ApiTags('integrations')
@Controller('integrations/oauth')
@Public()
@AllowNoTenant()
export class OAuthCallbackController {
  constructor(private readonly integrations: IntegrationsService) {}

  @Get('callback')
  async callback(
    @Query('code') code: string | undefined,
    @Query('state') state: string | undefined,
    @Query('error') error: string | undefined,
    @Res() response: Response,
  ): Promise<void> {
    const target = await this.integrations.completeConnect(
      typeof code === 'string' ? code : undefined,
      typeof state === 'string' ? state : undefined,
      typeof error === 'string' ? error : undefined,
    );
    response.redirect(303, target);
  }
}
