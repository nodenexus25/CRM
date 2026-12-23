import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { TemplateEmailPreview, TemplateEmailSummary } from '@talentflow/types';
import { z } from 'zod';

import { ZodParam } from '@/common/decorators/zod.decorator';
import { NotFoundError } from '@/common/errors/domain-errors';
import { SuperAdminGuard } from '@/common/guards/super-admin.guard';
import { EMAIL_SAMPLES, emailSample, SAMPLE_WORKSPACE_BRAND } from '@/infra/mail/email-samples';
import { MailerService } from '@/infra/mail/mailer.service';

const templateParamSchema = z.object({ template: z.string().trim().regex(/^[a-z-]{2,40}$/) });

/**
 * Console → Emails: every transactional email rendered exactly as it is sent
 * (same renderer, same layout), from built-in sample data. Nothing is sent and
 * no customer data is read, so staff can review copy and branding safely.
 */
@ApiTags('admin')
@Controller('admin/emails')
@UseGuards(SuperAdminGuard)
export class EmailPreviewsController {
  constructor(private readonly mailer: MailerService) {}

  @Get()
  @ApiOperation({ summary: 'The transactional email set' })
  list(): TemplateEmailSummary[] {
    return EMAIL_SAMPLES.map(({ template, description, subject, workspaceBranded }) => ({ template, description, subject, workspaceBranded }));
  }

  @Get(':template')
  @ApiOperation({ summary: 'One email rendered from sample data (HTML and text parts)' })
  preview(@ZodParam(templateParamSchema) params: { template: string }): TemplateEmailPreview {
    const sample = emailSample(params.template);
    if (!sample) throw new NotFoundError('Email template', params.template);
    const { html, text } = this.mailer.render(
      sample.template,
      { subject: sample.subject, ...sample.context },
      sample.workspaceBranded ? SAMPLE_WORKSPACE_BRAND : null,
    );
    return { template: sample.template, description: sample.description, subject: sample.subject, workspaceBranded: sample.workspaceBranded, html, text };
  }
}
