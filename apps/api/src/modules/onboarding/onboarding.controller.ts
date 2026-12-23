import { Controller, Delete, Get, HttpCode, Patch, Post, Put, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  adminSupportReplySchema,
  adminSupportTicketQuerySchema,
  createSupportTicketSchema,
  replySupportTicketSchema,
  updateSupportTicketSchema,
  type AdminSupportReplyRequest,
  type AdminSupportTicketDetail,
  type AdminSupportTicketItem,
  type AdminSupportTicketQuery,
  type Paginated,
  type ReplySupportTicketRequest,
  type SupportTicketDetail,
  type UpdateSupportTicketRequest,
  onboardingProfileSchema,
  onboardingStepUpdateSchema,
  tourParamSchema,
  type CreateSupportTicketRequest,
  type OnboardingProfileRequest,
  type OnboardingState,
  type OnboardingStep,
  type SupportTicketItem,
  type TourKey,
  type UiState,
} from '@talentflow/types';
import { z } from 'zod';

import { AllowWhenReadOnly, AllowWhenSuspended } from '@/common/decorators/entitlements.decorator';
import { RequirePermissions } from '@/common/decorators/require-permissions.decorator';
import { ZodBody, ZodParam, ZodQuery } from '@/common/decorators/zod.decorator';
import { SuperAdminGuard } from '@/common/guards/super-admin.guard';

import { OnboardingService } from './onboarding.service';
import { SupportAdminService } from './support-admin.service';
import { SupportService } from './support.service';

const ticketIdParamSchema = z.object({ id: z.string().trim().min(1).max(64) });
const checklistSchema = z.object({ dismissed: z.boolean() });

/** First-run wizard, getting-started checklist, sample data (Phase 5 / Module 3). */
@ApiTags('onboarding')
@Controller('onboarding')
export class OnboardingController {
  constructor(private readonly onboarding: OnboardingService) {}

  @Get()
  @AllowWhenReadOnly()
  @RequirePermissions('tenant:read')
  @ApiOperation({ summary: 'Wizard progress, getting-started checklist and sample-data state' })
  state(): Promise<OnboardingState> {
    return this.onboarding.state();
  }

  @Put('profile')
  @RequirePermissions('tenant:update')
  @ApiOperation({ summary: 'Wizard step 1: country, size and hiring model; applies the locale preset' })
  saveProfile(@ZodBody(onboardingProfileSchema) body: OnboardingProfileRequest): Promise<OnboardingState> {
    return this.onboarding.saveProfile(body);
  }

  @Patch('step')
  @RequirePermissions('tenant:update')
  @ApiOperation({ summary: 'Move the wizard to a step (`done` completes it)' })
  setStep(@ZodBody(onboardingStepUpdateSchema) body: { step: OnboardingStep }): Promise<OnboardingState> {
    return this.onboarding.setStep(body.step);
  }

  @Post('skip')
  @HttpCode(200)
  @RequirePermissions('tenant:update')
  @ApiOperation({ summary: 'Close the wizard without finishing it' })
  skip(): Promise<OnboardingState> {
    return this.onboarding.skipWizard();
  }

  @Patch('checklist')
  @AllowWhenReadOnly()
  @RequirePermissions('tenant:read')
  @ApiOperation({ summary: 'Hide or show the getting-started checklist' })
  checklist(@ZodBody(checklistSchema) body: { dismissed: boolean }): Promise<OnboardingState> {
    return this.onboarding.setChecklistDismissed(body.dismissed);
  }

  @Post('sample-data')
  @HttpCode(200)
  @RequirePermissions('tenant:update')
  @ApiOperation({ summary: 'Load the sample dataset (once)' })
  loadSample(): Promise<OnboardingState> {
    return this.onboarding.loadSampleData();
  }

  @Delete('sample-data')
  @AllowWhenReadOnly()
  @RequirePermissions('tenant:update')
  @ApiOperation({ summary: 'Remove exactly the rows the sample load created' })
  removeSample(): Promise<OnboardingState> {
    return this.onboarding.removeSampleData();
  }

  @Get('ui-state')
  @AllowWhenReadOnly()
  @AllowWhenSuspended()
  @ApiOperation({ summary: 'Product tours the signed-in user has seen' })
  uiState(): Promise<UiState> {
    return this.onboarding.uiState();
  }

  @Post('tours/:tour/seen')
  @HttpCode(200)
  @AllowWhenReadOnly()
  @AllowWhenSuspended()
  @ApiOperation({ summary: 'Mark a product tour as seen for the signed-in user' })
  tourSeen(@ZodParam(tourParamSchema) params: { tour: TourKey }): Promise<UiState> {
    return this.onboarding.markTourSeen(params.tour);
  }

  @Delete('tours')
  @AllowWhenReadOnly()
  @AllowWhenSuspended()
  @ApiOperation({ summary: 'Show every product tour again' })
  resetTours(): Promise<UiState> {
    return this.onboarding.resetTours();
  }
}

/**
 * Requests to the TalentFlow team. Open even when the workspace is read-only
 * or suspended for billing: that is exactly when people need to reach us.
 */
@ApiTags('support')
@Controller('support/tickets')
@AllowWhenReadOnly()
@AllowWhenSuspended()
export class SupportController {
  constructor(private readonly support: SupportService) {}

  @Get()
  @RequirePermissions('tenant:read')
  @ApiOperation({ summary: 'Support requests opened from this workspace' })
  list(): Promise<SupportTicketItem[]> {
    return this.support.list();
  }

  @Get(':id')
  @RequirePermissions('tenant:read')
  @ApiOperation({ summary: 'One support request with its conversation' })
  get(@ZodParam(ticketIdParamSchema) params: { id: string }): Promise<SupportTicketDetail> {
    return this.support.get(params.id);
  }

  @Post(':id/messages')
  @RequirePermissions('tenant:read')
  @ApiOperation({ summary: 'Reply on a support request' })
  reply(
    @ZodParam(ticketIdParamSchema) params: { id: string },
    @ZodBody(replySupportTicketSchema) body: ReplySupportTicketRequest,
  ): Promise<SupportTicketDetail> {
    return this.support.reply(params.id, body);
  }

  @Post()
  @RequirePermissions('tenant:read')
  @ApiOperation({ summary: 'Open a support request (assisted migration, problem, question…)' })
  create(@ZodBody(createSupportTicketSchema) body: CreateSupportTicketRequest): Promise<SupportTicketItem> {
    return this.support.create(body);
  }
}

/** Console → Support: every workspace's requests (Phase 5 / Module 8). */
@ApiTags('admin')
@Controller('admin/support/tickets')
@UseGuards(SuperAdminGuard)
export class SupportAdminController {
  constructor(private readonly support: SupportAdminService) {}

  @Get()
  @ApiOperation({ summary: 'Support requests across workspaces, most recently active first' })
  list(@ZodQuery(adminSupportTicketQuerySchema) query: AdminSupportTicketQuery): Promise<Paginated<AdminSupportTicketItem>> {
    return this.support.list(query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'One request with the full thread, internal notes included' })
  get(@ZodParam(ticketIdParamSchema) params: { id: string }): Promise<AdminSupportTicketDetail> {
    return this.support.get(params.id);
  }

  @Post(':id/messages')
  @ApiOperation({ summary: 'Reply to the requester (emailed) or add an internal note' })
  reply(
    @ZodParam(ticketIdParamSchema) params: { id: string },
    @ZodBody(adminSupportReplySchema) body: AdminSupportReplyRequest,
  ): Promise<AdminSupportTicketDetail> {
    return this.support.reply(params.id, body);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Change the status of a request' })
  update(
    @ZodParam(ticketIdParamSchema) params: { id: string },
    @ZodBody(updateSupportTicketSchema) body: UpdateSupportTicketRequest,
  ): Promise<AdminSupportTicketDetail> {
    return this.support.update(params.id, body);
  }
}
