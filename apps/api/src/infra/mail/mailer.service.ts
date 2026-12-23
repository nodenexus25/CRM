import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import nodemailer, { type Transporter } from 'nodemailer';

import { ServiceUnavailableError } from '@/common/errors/domain-errors';
import type { AppConfig } from '@/config/configuration';

import { EmailBrandingService } from './email-branding.service';
import { renderEmail, type EmailBrand, type RenderedEmail } from './email-renderer';

/** Templates shipped in `src/infra/mail/templates`. */
export type MailTemplate =
  | 'verify-email'
  | 'reset-password'
  | 'invite'
  | 'welcome'
  | 'password-changed'
  | 'task-reminder'
  | 'task-assigned'
  | 'goal-update'
  | 'report-delivery'
  | 'export-ready'
  | 'billing-notice'
  | 'support-ticket'
  | 'account-notice'
  | 'security-alert'
  | 'portal-link';

export interface MailAttachment {
  filename: string;
  content: Buffer;
  contentType: string;
}

export interface SendMailInput {
  to: string | string[];
  subject: string;
  template: MailTemplate;
  context?: Record<string, unknown>;
  replyTo?: string;
  /** Sent inline only (never through the email queue: Redis is no place for files). */
  attachments?: MailAttachment[];
  /** The workspace the message is about; picks its branding for workspace-branded templates. */
  tenantId?: string;
  /** Explicit branding (previews); otherwise resolved from `tenantId`. */
  brand?: EmailBrand | null;
}

/**
 * A message whose subject and body the tenant composed itself. Unlike
 * `SendMailInput` nothing is rendered from a shipped `.hbs` file — the caller
 * owns the copy, and the merge fields were already resolved server-side.
 */
export interface SendRawMailInput {
  to: string | string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  text: string;
  html?: string;
  replyTo?: string;
  /** Extra headers, e.g. `List-Unsubscribe` on tracked messages. */
  headers?: Record<string, string>;
}

/**
 * Nodemailer + Handlebars. Locally every message lands in Mailpit
 * (`MAILPIT_UI_URL`), so no external SMTP account is needed to develop.
 */
@Injectable()
export class MailerService {
  private readonly logger = new Logger(MailerService.name);
  private readonly transporter: Transporter;
  private readonly from: string;
  private readonly appName: string;
  private readonly appUrl: string;
  /** SES configuration set that publishes bounces and complaints (Phase 5 / Module 6). */
  private readonly sesConfigurationSet: string | null;
  private readonly companyAddress: string | null;

  constructor(
    config: ConfigService<AppConfig, true>,
    @Optional() private readonly branding?: EmailBrandingService,
  ) {
    const mail = config.get('mail', { infer: true });
    this.from = mail.from;
    this.appName = config.get('appName', { infer: true });
    this.appUrl = config.get('appUrl', { infer: true });
    this.sesConfigurationSet = config.get('ses', { infer: true })?.configurationSet ?? null;
    this.companyAddress = mail.companyAddress ?? null;

    this.transporter = nodemailer.createTransport({
      host: mail.host,
      port: mail.port,
      secure: mail.secure,
      auth: mail.user ? { user: mail.user, pass: mail.password } : undefined,
      // Local Mailpit speaks plain SMTP without TLS.
      tls: mail.secure ? undefined : { rejectUnauthorized: false },
    });
  }

  /** The envelope sender, so callers can record it against the message row. */
  get fromAddress(): string {
    return this.from;
  }

  async send(input: SendMailInput): Promise<void> {
    const brand = input.brand !== undefined ? input.brand : await this.branding?.brandFor(input.template, input.tenantId);
    const { html, text } = this.render(input.template, { subject: input.subject, ...input.context }, brand ?? null);

    try {
      await this.transporter.sendMail({
        from: this.from,
        to: input.to,
        subject: input.subject,
        html,
        text,
        replyTo: input.replyTo,
        headers: this.providerHeaders(),
        attachments: input.attachments?.map((attachment) => ({
          filename: attachment.filename,
          content: attachment.content,
          contentType: attachment.contentType,
        })),
      });
    } catch (error) {
      this.logger.error(
        `Failed to send "${input.template}" email to ${String(input.to)}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      throw new ServiceUnavailableError('We could not send that email. Please try again.', error);
    }
  }

  /**
   * Delivers a tenant-composed message. There is no template to render, so the
   * plain-text body is used as given and `html` is optional.
   */
  async sendRaw(input: SendRawMailInput): Promise<{ providerMessageId: string | null }> {
    try {
      const info: { messageId?: string; response?: string } = await this.transporter.sendMail({
        from: this.from,
        to: input.to,
        cc: input.cc?.length ? input.cc : undefined,
        bcc: input.bcc?.length ? input.bcc : undefined,
        subject: input.subject,
        text: input.text,
        html: input.html,
        replyTo: input.replyTo,
        headers: { ...this.providerHeaders(), ...input.headers },
      });
      return { providerMessageId: providerMessageId(info) };
    } catch (error) {
      this.logger.error(
        `Failed to send composed message to ${String(input.to)}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      throw new ServiceUnavailableError('We could not send that email. Please try again.', error);
    }
  }

  /** `X-SES-CONFIGURATION-SET` routes the message's bounce/complaint events to our SNS topic. */
  private providerHeaders(): Record<string, string> | undefined {
    return this.sesConfigurationSet ? { 'X-SES-CONFIGURATION-SET': this.sesConfigurationSet } : undefined;
  }

  /** Used by the health module to prove SMTP is reachable. */
  async verifyConnection(): Promise<void> {
    await this.transporter.verify();
  }

  /**
   * HTML and text parts of a shipped template. Public so the console can show
   * exact previews; `brand` null means TalentFlow's own branding.
   */
  render(template: MailTemplate, context: Record<string, unknown>, brand: EmailBrand | null): RenderedEmail {
    return renderEmail(template, {
      appName: this.appName,
      appUrl: this.appUrl,
      year: new Date().getFullYear(),
      companyAddress: this.companyAddress,
      ...context,
      brand: brand ?? { name: this.appName, color: null, logoUrl: null, isWorkspace: false },
    });
  }
}

/**
 * The id the provider will quote in bounce notifications. SES's SMTP endpoint
 * answers `250 Ok <ses-message-id>`; other servers only give us the
 * `Message-ID` header nodemailer generated.
 */
export function providerMessageId(info: { messageId?: string; response?: string }): string | null {
  const ses = /^250 Ok ([0-9a-f]{16}-[0-9a-f-]{20,}-\d{6})$/i.exec(info.response?.trim() ?? '');
  if (ses?.[1]) return ses[1];
  return info.messageId?.replace(/^<|>$/g, '') || null;
}

