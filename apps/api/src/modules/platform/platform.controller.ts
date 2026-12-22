import { Controller, Delete, Get, HttpCode, Patch, Post, Put, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  announcementIdParamSchema,
  announcementSchema,
  featureFlagKeySchema,
  featureFlagSchema,
  featureFlagUpdateSchema,
  maintenanceSchema,
  platformAuditQuerySchema,
  queueJobStateSchema,
  tenantDirectoryQuerySchema,
  tenantExtendTrialSchema,
  tenantIdParamSchema,
  tenantNoteSchema,
  tenantSuspendSchema,
  type AnnouncementAdminItem,
  type AnnouncementInput,
  type AnnouncementItem,
  type DeliverabilityReport,
  type FeatureFlagInput,
  type FeatureFlagItem,
  type FeatureFlagUpdate,
  type MaintenanceRequest,
  type MaintenanceState,
  type Paginated,
  type PlatformAuditItem,
  type PlatformAuditQuery,
  type PlatformMetricsSummary,
  type PlatformStatus,
  type PlatformTenantDetail,
  type QueueJobItem,
  type QueueJobState,
  type QueueOverview,
  type TenantDirectoryItem,
  type TenantDirectoryQuery,
} from '@talentflow/types';
import { z } from 'zod';

import type { AuthenticatedUser } from '@/common/auth/principal';
import { AllowNoTenant } from '@/common/decorators/allow-no-tenant.decorator';
import { Audit } from '@/common/decorators/audit.decorator';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { AllowWhenReadOnly, AllowWhenSuspended } from '@/common/decorators/entitlements.decorator';
import { AllowDuringMaintenance } from '@/common/decorators/maintenance.decorator';
import { Public } from '@/common/decorators/public.decorator';
import { ZodBody, ZodParam, ZodQuery } from '@/common/decorators/zod.decorator';
import { SuperAdminGuard } from '@/common/guards/super-admin.guard';
import { requestContext } from '@/common/request-context';
import { EntitlementService } from '@/modules/entitlements/entitlement.service';

import { AnnouncementsService } from './announcements.service';
import { DeliverabilityService } from './deliverability.service';
import { FeatureFlagService } from './feature-flags.service';
import { MaintenanceService } from './maintenance.service';
import { PlatformAuditService } from './platform-audit.service';
import { PlatformMetricsService } from './platform-metrics.service';
import { QueueAdminService } from './queue-admin.service';
import { TenantDirectoryService } from './tenant-directory.service';

const flagKeyParamSchema = z.object({ key: featureFlagKeySchema });
const queueParamSchema = z.object({ name: z.string().trim().min(1).max(64) });
const queueJobParamSchema = queueParamSchema.extend({ jobId: z.string().trim().min(1).max(128) });
const queueJobsQuerySchema = z.object({
  state: queueJobStateSchema.default('failed'),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
const deliverabilityQuerySchema = z.object({ days: z.coerce.number().int().min(1).max(90).default(30) });

/** Public platform status: maintenance mode, for the app's banner and the status page. */
@ApiTags('platform')
@Controller('status')
@Public()
@AllowNoTenant()
@AllowDuringMaintenance()
export class PlatformStatusController {
  constructor(private readonly maintenance: MaintenanceService) {}

  @Get()
  @ApiOperation({ summary: 'Whether the platform is in maintenance' })
  async status(): Promise<PlatformStatus> {
    return { maintenance: await this.maintenance.state() };
  }
}

/** What the signed-in member's workspace sees of the console: feature flags and announcements. */
@ApiTags('platform')
@Controller()
@AllowWhenSuspended()
@AllowDuringMaintenance()
export class WorkspacePlatformController {
  constructor(
    private readonly flags: FeatureFlagService,
    private readonly announcements: AnnouncementsService,
    private readonly entitlements: EntitlementService,
  ) {}

  @Get('features')
  @ApiOperation({ summary: 'Feature flags resolved for this workspace' })
  async features(): Promise<Record<string, boolean>> {
    const tenantId = requestContext.getOrThrow().tenantId as string;
    const entitlements = await this.entitlements.get(tenantId);
    return this.flags.resolveFor(tenantId, entitlements.managed ? entitlements.planCode : null);
  }

  @Get('announcements')
  @ApiOperation({ summary: 'Announcements for the signed-in member, right now' })
  current(@CurrentUser() user: AuthenticatedUser): Promise<AnnouncementItem[]> {
    return this.announcements.forCurrentUser(user.permissions);
  }

  @Post('announcements/:id/dismiss')
  @HttpCode(200)
  @AllowWhenReadOnly()
  @ApiOperation({ summary: 'Close an announcement for the signed-in member' })
  dismiss(@ZodParam(announcementIdParamSchema) params: { id: string }): Promise<{ dismissed: true }> {
    return this.announcements.dismiss(params.id);
  }
}

/**
 * The super admin console (Phase 5 / Module 5). `SuperAdminGuard` requires a
 * platform session (`POST /auth/admin/login`, 2FA) from an allowed network.
 */
@ApiTags('admin')
@Controller('admin')
@UseGuards(SuperAdminGuard)
export class PlatformAdminController {
  constructor(
    private readonly metrics: PlatformMetricsService,
    private readonly directory: TenantDirectoryService,
    private readonly flags: FeatureFlagService,
    private readonly queues: QueueAdminService,
    private readonly deliverability: DeliverabilityService,
    private readonly maintenance: MaintenanceService,
    private readonly announcements: AnnouncementsService,
    private readonly audit: PlatformAuditService,
  ) {}

  // -- Metrics ----------------------------------------------------------------

  @Get('metrics')
  @ApiOperation({ summary: 'MRR, ARR, NRR, churn, trial conversion, ARPA and AI cost by month' })
  summary(): Promise<PlatformMetricsSummary> {
    return this.metrics.summary();
  }

  @Post('metrics/refresh')
  @HttpCode(200)
  @ApiOperation({ summary: "Recompute this month's snapshot of every workspace now" })
  refresh(): Promise<{ tenants: number; month: string }> {
    return this.metrics.rollup();
  }

  // -- Tenants ----------------------------------------------------------------

  @Get('tenants')
  @ApiOperation({ summary: 'Every customer workspace with plan, MRR, health and activity' })
  tenants(@ZodQuery(tenantDirectoryQuerySchema) query: TenantDirectoryQuery): Promise<Paginated<TenantDirectoryItem>> {
    return this.directory.list(query);
  }

  @Get('tenants/:tenantId')
  @ApiOperation({ summary: 'One workspace: subscription, usage, health, admins, notes and recent audit' })
  tenant(@ZodParam(tenantIdParamSchema) params: { tenantId: string }): Promise<PlatformTenantDetail> {
    return this.directory.detail(params.tenantId);
  }

  @Post('tenants/:tenantId/suspend')
  @HttpCode(200)
  @ApiOperation({ summary: 'Suspend a workspace (reason required; members are signed out on their next request)' })
  suspend(
    @ZodParam(tenantIdParamSchema) params: { tenantId: string },
    @ZodBody(tenantSuspendSchema) body: { reason: string },
  ): Promise<PlatformTenantDetail> {
    return this.directory.suspend(params.tenantId, body.reason);
  }

  @Post('tenants/:tenantId/unsuspend')
  @HttpCode(200)
  @ApiOperation({ summary: 'Lift a suspension' })
  unsuspend(@ZodParam(tenantIdParamSchema) params: { tenantId: string }): Promise<PlatformTenantDetail> {
    return this.directory.unsuspend(params.tenantId);
  }

  @Post('tenants/:tenantId/extend-trial')
  @HttpCode(200)
  @ApiOperation({ summary: 'Extend a trial by 1–60 days' })
  extendTrial(
    @ZodParam(tenantIdParamSchema) params: { tenantId: string },
    @ZodBody(tenantExtendTrialSchema) body: { days: number },
  ): Promise<PlatformTenantDetail> {
    return this.directory.extendTrial(params.tenantId, body.days);
  }

  @Post('tenants/:tenantId/notes')
  @ApiOperation({ summary: 'Add an internal note to a workspace (never shown to the customer)' })
  addNote(
    @ZodParam(tenantIdParamSchema) params: { tenantId: string },
    @ZodBody(tenantNoteSchema) body: { body: string },
  ): Promise<PlatformTenantDetail['notes'][number]> {
    return this.directory.addNote(params.tenantId, body.body);
  }

  // -- Feature flags ----------------------------------------------------------

  @Get('flags')
  @ApiOperation({ summary: 'Feature flags and how many workspaces each is on for' })
  listFlags(): Promise<FeatureFlagItem[]> {
    return this.flags.list();
  }

  @Post('flags')
  @Audit({ action: 'CREATE', entity: 'FeatureFlag', description: 'Created a feature flag', idParam: 'key' })
  @ApiOperation({ summary: 'Create a feature flag' })
  createFlag(@ZodBody(featureFlagSchema) body: FeatureFlagInput): Promise<FeatureFlagItem> {
    return this.flags.create(body);
  }

  @Patch('flags/:key')
  @Audit({ action: 'UPDATE', entity: 'FeatureFlag', description: 'Changed a feature flag', idParam: 'key' })
  @ApiOperation({ summary: 'Change a flag: switch, rollout %, plans, allow and deny lists' })
  updateFlag(@ZodParam(flagKeyParamSchema) params: { key: string }, @ZodBody(featureFlagUpdateSchema) body: FeatureFlagUpdate): Promise<FeatureFlagItem> {
    return this.flags.update(params.key, body);
  }

  @Delete('flags/:key')
  @HttpCode(200)
  @Audit({ action: 'DELETE', entity: 'FeatureFlag', description: 'Deleted a feature flag', idParam: 'key' })
  @ApiOperation({ summary: 'Delete a flag (it resolves to off everywhere)' })
  deleteFlag(@ZodParam(flagKeyParamSchema) params: { key: string }): Promise<{ deleted: true }> {
    return this.flags.remove(params.key);
  }

  // -- Queues -----------------------------------------------------------------

  @Get('queues')
  @ApiOperation({ summary: 'Every background queue with its job counts' })
  queueOverview(): Promise<QueueOverview[]> {
    return this.queues.overview();
  }

  @Get('queues/:name/jobs')
  @ApiOperation({ summary: "A queue's jobs in one state (ids, names, tenant and failure reason; never the payload)" })
  queueJobs(
    @ZodParam(queueParamSchema) params: { name: string },
    @ZodQuery(queueJobsQuerySchema) query: { state: QueueJobState; limit: number },
  ): Promise<QueueJobItem[]> {
    return this.queues.jobs(params.name, query.state, query.limit);
  }

  @Post('queues/:name/pause')
  @HttpCode(200)
  @Audit({ action: 'UPDATE', entity: 'Queue', description: 'Paused a background queue', idParam: 'name' })
  @ApiOperation({ summary: 'Pause a queue (workers stop taking new jobs)' })
  pauseQueue(@ZodParam(queueParamSchema) params: { name: string }): Promise<QueueOverview> {
    return this.queues.pause(params.name);
  }

  @Post('queues/:name/resume')
  @HttpCode(200)
  @Audit({ action: 'UPDATE', entity: 'Queue', description: 'Resumed a background queue', idParam: 'name' })
  @ApiOperation({ summary: 'Resume a paused queue' })
  resumeQueue(@ZodParam(queueParamSchema) params: { name: string }): Promise<QueueOverview> {
    return this.queues.resume(params.name);
  }

  @Post('queues/:name/jobs/:jobId/retry')
  @HttpCode(200)
  @Audit({ action: 'UPDATE', entity: 'Queue', description: 'Retried a failed background job', idParam: 'jobId' })
  @ApiOperation({ summary: 'Retry a failed job' })
  retryJob(@ZodParam(queueJobParamSchema) params: { name: string; jobId: string }): Promise<{ retried: true }> {
    return this.queues.retry(params.name, params.jobId);
  }

  // -- Deliverability ---------------------------------------------------------

  @Get('deliverability')
  @ApiOperation({ summary: 'Outbound email sent, bounced and failed, opt-outs and the email backlog' })
  deliverabilityReport(@ZodQuery(deliverabilityQuerySchema) query: { days: number }): Promise<DeliverabilityReport> {
    return this.deliverability.report(query.days);
  }

  // -- Maintenance ------------------------------------------------------------

  @Get('maintenance')
  @ApiOperation({ summary: 'Current maintenance mode' })
  getMaintenance(): Promise<MaintenanceState> {
    return this.maintenance.state();
  }

  @Put('maintenance')
  @Audit({ action: 'UPDATE', entity: 'PlatformSetting', description: 'Changed platform maintenance mode' })
  @ApiOperation({ summary: 'Switch maintenance off, read-only or full' })
  setMaintenance(@ZodBody(maintenanceSchema) body: MaintenanceRequest): Promise<MaintenanceState> {
    return this.maintenance.set(body);
  }

  // -- Announcements ----------------------------------------------------------

  @Get('announcements')
  @ApiOperation({ summary: 'Every announcement, newest first' })
  listAnnouncements(): Promise<AnnouncementAdminItem[]> {
    return this.announcements.list();
  }

  @Post('announcements')
  @Audit({ action: 'CREATE', entity: 'Announcement', description: 'Published an announcement' })
  @ApiOperation({ summary: 'Publish an announcement' })
  createAnnouncement(@ZodBody(announcementSchema) body: AnnouncementInput): Promise<AnnouncementAdminItem> {
    return this.announcements.create(body);
  }

  @Put('announcements/:id')
  @Audit({ action: 'UPDATE', entity: 'Announcement', description: 'Edited an announcement' })
  @ApiOperation({ summary: 'Edit an announcement' })
  updateAnnouncement(
    @ZodParam(announcementIdParamSchema) params: { id: string },
    @ZodBody(announcementSchema) body: AnnouncementInput,
  ): Promise<AnnouncementAdminItem> {
    return this.announcements.update(params.id, body);
  }

  @Post('announcements/:id/end')
  @HttpCode(200)
  @Audit({ action: 'UPDATE', entity: 'Announcement', description: 'Ended an announcement' })
  @ApiOperation({ summary: 'End an announcement now' })
  endAnnouncement(@ZodParam(announcementIdParamSchema) params: { id: string }): Promise<AnnouncementAdminItem> {
    return this.announcements.end(params.id);
  }

  @Delete('announcements/:id')
  @HttpCode(200)
  @Audit({ action: 'DELETE', entity: 'Announcement', description: 'Deleted an announcement' })
  @ApiOperation({ summary: 'Delete an announcement' })
  deleteAnnouncement(@ZodParam(announcementIdParamSchema) params: { id: string }): Promise<{ deleted: true }> {
    return this.announcements.remove(params.id);
  }

  // -- Audit ------------------------------------------------------------------

  @Get('audit')
  @ApiOperation({ summary: 'What platform staff did, across every workspace' })
  auditLog(@ZodQuery(platformAuditQuerySchema) query: PlatformAuditQuery): Promise<Paginated<PlatformAuditItem>> {
    return this.audit.list(query);
  }
}
