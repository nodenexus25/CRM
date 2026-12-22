import { Controller, HttpCode, Logger, Post, Req } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request } from 'express';

import { AllowDuringMaintenance } from '@/common/decorators/maintenance.decorator';
import { Public } from '@/common/decorators/public.decorator';
import { ForbiddenError, ValidationError } from '@/common/errors/domain-errors';
import type { AppConfig } from '@/config/configuration';

import { EmailTrackingService } from './email-tracking.service';
import { isSnsUrl, parseSnsMessage, sesBounces, verifySnsSignature } from './ses-notifications';

const CERT_TTL_MS = 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 5_000;

/**
 * Amazon SES → SNS bounce and complaint feed (`POST /email/webhooks/ses`).
 * Subscribe an HTTPS endpoint to the SNS topic(s) your SES configuration set
 * publishes to, and list them in `SES_SNS_TOPIC_ARNS`; anything else is refused.
 */
@ApiTags('email')
@Controller('email/webhooks')
export class SesWebhookController {
  private readonly logger = new Logger(SesWebhookController.name);
  private readonly topics: ReadonlySet<string>;
  private readonly certificates = new Map<string, { pem: string; expires: number }>();

  /** Swappable in tests. */
  fetcher: (url: string) => Promise<{ ok: boolean; status: number; text(): Promise<string> }> = (url) =>
    fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), redirect: 'error' });

  constructor(
    private readonly tracking: EmailTrackingService,
    config: ConfigService<AppConfig, true>,
  ) {
    this.topics = new Set(config.get('ses', { infer: true }).snsTopicArns);
  }

  @Post('ses')
  @Public()
  @SkipThrottle()
  @AllowDuringMaintenance()
  @HttpCode(200)
  @ApiOperation({ summary: 'Amazon SNS notifications for SES bounces and complaints (signed by SNS)' })
  async ses(@Req() request: Request): Promise<{ received: true; recorded: number }> {
    const message = parseSnsMessage(request.body);
    if (!message) throw new ValidationError('Not an SNS message.');
    if (!this.topics.has(message.TopicArn)) throw new ForbiddenError('SNS topic is not configured for this endpoint.');
    if (!(await verifySnsSignature(message, (url) => this.certificate(url)))) {
      throw new ForbiddenError('SNS signature did not verify.');
    }

    if (message.Type === 'SubscriptionConfirmation') {
      if (!isSnsUrl(message.SubscribeURL)) throw new ForbiddenError('Subscription link is not an SNS URL.');
      const response = await this.fetcher(message.SubscribeURL!);
      if (!response.ok) throw new ValidationError(`SNS subscription confirmation failed (${response.status}).`);
      this.logger.log(`Confirmed SNS subscription to ${message.TopicArn}`);
      return { received: true, recorded: 0 };
    }
    if (message.Type !== 'Notification') return { received: true, recorded: 0 };

    let recorded = 0;
    for (const bounce of sesBounces(message.Message)) {
      const result = await this.tracking.recordBounce(bounce);
      if (result.matched) recorded += 1;
    }
    return { received: true, recorded };
  }

  private async certificate(url: string): Promise<string> {
    const cached = this.certificates.get(url);
    if (cached && cached.expires > Date.now()) return cached.pem;
    const response = await this.fetcher(url);
    if (!response.ok) throw new Error(`Certificate fetch failed (${response.status})`);
    const pem = await response.text();
    if (!/-----BEGIN (CERTIFICATE|PUBLIC KEY)-----/.test(pem)) throw new Error('Not a certificate');
    if (this.certificates.size > 20) this.certificates.clear();
    this.certificates.set(url, { pem, expires: Date.now() + CERT_TTL_MS });
    return pem;
  }
}
