import { Controller, Delete, Get, HttpCode, Post, Put, Res, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  idSchema,
  jobBoardSchema,
  postJobSchema,
  publicApplySchema,
  publicUploadCompleteSchema,
  slugSchema,
  jobSlugSchema,
  updateCareersSettingsSchema,
  updateJobPublishingSchema,
  type CareersSettingsView,
  type JobBoard,
  type JobPublishingView,
  type PostJobRequest,
  type PublicApplyRequest,
  type PublicApplyResponse,
  type PublicCareersSite,
  type PublicJobDetail,
  type PublicUploadCompleteRequest,
  type UpdateCareersSettingsRequest,
  type UpdateJobPublishingRequest,
} from '@talentflow/types';
import type { Response } from 'express';
import { z } from 'zod';

import { AllowNoTenant } from '@/common/decorators/allow-no-tenant.decorator';
import { Audit } from '@/common/decorators/audit.decorator';
import { CurrentTenantId } from '@/common/decorators/current-user.decorator';
import { Public } from '@/common/decorators/public.decorator';
import { RequirePermissions } from '@/common/decorators/require-permissions.decorator';
import { ZodBody, ZodParam } from '@/common/decorators/zod.decorator';
import { HumanCheckGuard } from '@/common/guards/human-check.guard';
import { AuthRateLimit } from '@/common/http/rate-limit';

import { CareersApplyService } from './careers-apply.service';
import { CareersService } from './careers.service';

const jobParamSchema = z.object({ id: idSchema });
const postingParamSchema = z.object({ id: idSchema, board: jobBoardSchema });
const siteParamSchema = z.object({ tenant: slugSchema });
const jobPageParamSchema = z.object({ tenant: slugSchema, job: jobSlugSchema });
const feedParamSchema = z.object({ tenant: slugSchema, file: z.string().regex(/^[a-z]+\.(xml|rss)$/) });

/** Careers page settings and job publishing, inside the app (Phase 6 / Module 3). */
@ApiTags('careers')
@Controller()
export class CareersController {
  constructor(private readonly careers: CareersService) {}

  @Get('careers/settings')
  @RequirePermissions('tenant:read')
  @ApiOperation({ summary: 'Careers page settings, public URLs and the boards available' })
  settings(@CurrentTenantId() tenantId: string): Promise<CareersSettingsView> {
    return this.careers.settings(tenantId);
  }

  @Put('careers/settings')
  @RequirePermissions('tenant:manage_settings')
  @Audit({ action: 'UPDATE', entity: 'CareersSettings', description: 'Updated the careers page' })
  @ApiOperation({ summary: 'Turn the careers page on or off and edit its text' })
  updateSettings(@CurrentTenantId() tenantId: string, @ZodBody(updateCareersSettingsSchema) body: UpdateCareersSettingsRequest): Promise<CareersSettingsView> {
    return this.careers.updateSettings(tenantId, body);
  }

  @Get('jobs/:id/publishing')
  @RequirePermissions('job:update')
  @ApiOperation({ summary: 'Where a job is published' })
  publishing(@CurrentTenantId() tenantId: string, @ZodParam(jobParamSchema) params: { id: string }): Promise<JobPublishingView> {
    return this.careers.publishing(tenantId, params.id);
  }

  @Put('jobs/:id/publishing')
  @RequirePermissions('job:update')
  @Audit({ action: 'UPDATE', entity: 'Job', description: 'Changed careers-page publishing' })
  @ApiOperation({ summary: 'Put a job on the careers page (or take it off)' })
  updatePublishing(
    @CurrentTenantId() tenantId: string,
    @ZodParam(jobParamSchema) params: { id: string },
    @ZodBody(updateJobPublishingSchema) body: UpdateJobPublishingRequest,
  ): Promise<JobPublishingView> {
    return this.careers.updatePublishing(tenantId, params.id, body);
  }

  @Post('jobs/:id/postings')
  @HttpCode(200)
  @RequirePermissions('job:update')
  @Audit({ action: 'CREATE', entity: 'JobPosting', description: 'Posted a job to a board' })
  @ApiOperation({ summary: 'Post a job to a board' })
  post(@CurrentTenantId() tenantId: string, @ZodParam(jobParamSchema) params: { id: string }, @ZodBody(postJobSchema) body: PostJobRequest): Promise<JobPublishingView> {
    return this.careers.post(tenantId, params.id, body.board);
  }

  @Delete('jobs/:id/postings/:board')
  @RequirePermissions('job:update')
  @Audit({ action: 'DELETE', entity: 'JobPosting', description: 'Removed a job from a board' })
  @ApiOperation({ summary: 'Take a job off a board' })
  remove(@CurrentTenantId() tenantId: string, @ZodParam(postingParamSchema) params: { id: string; board: JobBoard }): Promise<JobPublishingView> {
    return this.careers.remove(tenantId, params.id, params.board);
  }
}

/**
 * The public careers page, its application form and the job feeds. No
 * session and no CSRF (nothing ambient to forge). The form is rate-limited
 * per IP and behind Turnstile when it is configured.
 */
@ApiTags('public')
@Controller('public')
@Public()
@AllowNoTenant()
export class PublicCareersController {
  constructor(
    private readonly careers: CareersService,
    private readonly apply: CareersApplyService,
  ) {}

  @Get('careers/:tenant')
  @ApiOperation({ summary: "A workspace's careers page" })
  site(@ZodParam(siteParamSchema) params: { tenant: string }): Promise<PublicCareersSite> {
    return this.careers.publicSite(params.tenant);
  }

  @Get('careers/:tenant/jobs/:job')
  @ApiOperation({ summary: 'One public job, with schema.org JobPosting data' })
  job(@ZodParam(jobPageParamSchema) params: { tenant: string; job: string }): Promise<PublicJobDetail> {
    return this.careers.publicJob(params.tenant, params.job);
  }

  @Post('careers/:tenant/jobs/:job/apply')
  @HttpCode(202)
  @AuthRateLimit()
  @UseGuards(HumanCheckGuard)
  @ApiOperation({ summary: 'Apply for a job from the careers page' })
  applyForJob(@ZodParam(jobPageParamSchema) params: { tenant: string; job: string }, @ZodBody(publicApplySchema) body: PublicApplyRequest): Promise<PublicApplyResponse> {
    return this.apply.apply(params.tenant, params.job, body);
  }

  @Post('careers/:tenant/uploads/complete')
  @HttpCode(202)
  @AuthRateLimit()
  @ApiOperation({ summary: "Confirm an applicant's résumé upload" })
  completeUpload(@ZodParam(siteParamSchema) params: { tenant: string }, @ZodBody(publicUploadCompleteSchema) body: PublicUploadCompleteRequest): Promise<{ received: true }> {
    return this.apply.completeUpload(params.tenant, body.token);
  }

  @Get('feeds/:tenant/:file')
  @ApiOperation({ summary: 'Job feed for a board (indeed.xml, linkedin.xml, jobs.rss)' })
  async feed(@ZodParam(feedParamSchema) params: { tenant: string; file: string }, @Res() response: Response): Promise<void> {
    const xml = await this.careers.feed(params.tenant, params.file);
    response
      .status(200)
      .set({
        'Content-Type': params.file.endsWith('.rss') ? 'application/rss+xml; charset=utf-8' : 'application/xml; charset=utf-8',
        'Cache-Control': 'public, max-age=900',
        'X-Robots-Tag': 'noindex',
      })
      .send(xml);
  }
}
