import { timingSafeEqual } from 'node:crypto';

import { Controller, Delete, Get, HttpCode, Post, Req, Res } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiExcludeEndpoint, ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import {
  bounceWebhookSchema,
  createEmailOptOutSchema,
  emailOptOutQuerySchema,
  idSchema,
  type BounceWebhookRequest,
  type CreateEmailOptOutRequest,
  type EmailOptOutItem,
  type EmailOptOutQuery,
  type Paginated,
} from '@talentflow/types';
import type { Request, Response } from 'express';
import { z } from 'zod';

import { AllowDuringMaintenance } from '@/common/decorators/maintenance.decorator';
import { Audit } from '@/common/decorators/audit.decorator';
import { NoEnvelope } from '@/common/decorators/no-envelope.decorator';
import { Public } from '@/common/decorators/public.decorator';
import { RequirePermissions } from '@/common/decorators/require-permissions.decorator';
import { ZodBody, ZodParam, ZodQuery } from '@/common/decorators/zod.decorator';
import { ForbiddenError } from '@/common/errors/domain-errors';
import type { AppConfig } from '@/config/configuration';

import { EmailTrackingService } from './email-tracking.service';
import { escapeHtml, isTrackableUrl, TRANSPARENT_GIF } from './tracking';

const tokenParamSchema = z.object({ token: z.string().trim().min(1).max(80) });
const idParamSchema = z.object({ id: idSchema });

/**
 * Public tracking endpoints (`/t/…`): no session, no envelope, no CSRF. Every
 * response is cache-busting so a client that caches images still reports opens.
 */
@ApiTags('email-tracking')
@AllowDuringMaintenance()
@Controller('t')
@Public()
@NoEnvelope()
@SkipThrottle()
export class EmailTrackingController {
  constructor(private readonly tracking: EmailTrackingService) {}

  @Get('o/:token')
  @ApiExcludeEndpoint()
  async open(@ZodParam(tokenParamSchema) params: { token: string }, @Res() response: Response): Promise<void> {
    await this.tracking.recordOpen(params.token.replace(/\.gif$/, '')).catch(() => undefined);
    response
      .status(200)
      .set({
        'Content-Type': 'image/gif',
        'Cache-Control': 'no-store, no-cache, must-revalidate, private',
        Pragma: 'no-cache',
      })
      .end(TRANSPARENT_GIF);
  }

  @Get('c/:token')
  @ApiExcludeEndpoint()
  async click(
    @ZodParam(tokenParamSchema) params: { token: string },
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    const url = typeof request.query.u === 'string' ? request.query.u : '';
    const signature = typeof request.query.s === 'string' ? request.query.s : '';
    const destination =
      isTrackableUrl(url) ? await this.tracking.recordClick(params.token, url, signature) : null;
    if (!destination) {
      response.status(400).type('html').send(page('Link not available', 'This link is invalid or has expired.'));
      return;
    }
    response.set('Cache-Control', 'no-store').redirect(302, destination);
  }

  @Get('u/:token')
  @ApiExcludeEndpoint()
  async unsubscribePage(
    @ZodParam(tokenParamSchema) params: { token: string },
    @Res() response: Response,
  ): Promise<void> {
    const details = await this.tracking.describeUnsubscribe(params.token);
    if (!details) {
      response.status(404).type('html').send(page('Link not available', 'This unsubscribe link is invalid.'));
      return;
    }
    // A GET never unsubscribes: mail scanners prefetch links. The form POSTs.
    const list = details.masked.map((email) => `<li>${escapeHtml(email)}</li>`).join('');
    response
      .status(200)
      .type('html')
      .set('Cache-Control', 'no-store')
      .send(
        page(
          'Unsubscribe',
          `<p>Stop receiving emails from this sender at:</p><ul>${list}</ul>` +
            `<form method="post"><button type="submit" style="padding:8px 16px;font-size:14px">Unsubscribe</button></form>`,
          true,
        ),
      );
  }

  @Post('u/:token')
  @HttpCode(200)
  @ApiExcludeEndpoint()
  async unsubscribe(@ZodParam(tokenParamSchema) params: { token: string }, @Res() response: Response): Promise<void> {
    const result = await this.tracking.unsubscribe(params.token);
    if (result === null) {
      response.status(404).type('html').send(page('Link not available', 'This unsubscribe link is invalid.'));
      return;
    }
    response
      .status(200)
      .type('html')
      .send(page('Unsubscribed', 'You will no longer receive emails from this sender.'));
  }
}

/** Opt-out list management and the provider bounce webhook. */
@ApiTags('email')
@Controller('email')
export class EmailOptOutsController {
  private readonly webhookSecret: string | null;

  constructor(
    private readonly tracking: EmailTrackingService,
    config: ConfigService<AppConfig, true>,
  ) {
    this.webhookSecret = config.get('mail', { infer: true }).webhookSecret;
  }

  @Get('opt-outs')
  @RequirePermissions('email:send')
  @ApiOperation({ summary: 'Addresses this workspace will not email (unsubscribed, bounced, manual)' })
  list(@ZodQuery(emailOptOutQuerySchema) query: EmailOptOutQuery): Promise<Paginated<EmailOptOutItem>> {
    return this.tracking.listOptOuts(query);
  }

  @Post('opt-outs')
  @RequirePermissions('email:send')
  @Audit({ action: 'CREATE', entity: 'EmailOptOut', description: 'Suppressed an email address' })
  @ApiOperation({ summary: 'Suppress an address manually' })
  add(@ZodBody(createEmailOptOutSchema) body: CreateEmailOptOutRequest): Promise<{ added: number }> {
    return this.tracking.addOptOut(body);
  }

  @Delete('opt-outs/:id')
  @RequirePermissions('tenant:manage_settings')
  @Audit({ action: 'DELETE', entity: 'EmailOptOut', description: 'Removed an email suppression' })
  @ApiOperation({ summary: 'Remove a suppression so the address can be emailed again' })
  remove(@ZodParam(idParamSchema) params: { id: string }): Promise<{ deleted: true }> {
    return this.tracking.removeOptOut(params.id);
  }

  @Post('webhooks/bounce')
  @Public()
  @AllowDuringMaintenance()
  @HttpCode(200)
  @ApiOperation({ summary: 'Provider bounce notification (shared secret in x-webhook-secret)' })
  async bounce(
    @Req() request: Request,
    @ZodBody(bounceWebhookSchema) body: BounceWebhookRequest,
  ): Promise<{ matched: boolean }> {
    const provided = request.headers['x-webhook-secret'];
    if (!this.webhookSecret || typeof provided !== 'string' || !safeEqual(provided, this.webhookSecret)) {
      throw new ForbiddenError('Webhook secret missing or invalid.');
    }
    return this.tracking.recordBounce(body);
  }
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function page(title: string, body: string, raw = false): string {
  const content = raw ? body : `<p>${escapeHtml(body)}</p>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(title)}</title></head><body style="font-family:Arial,Helvetica,sans-serif;max-width:480px;margin:64px auto;padding:0 16px;color:#222"><h1 style="font-size:20px">${escapeHtml(title)}</h1>${content}</body></html>`;
}
