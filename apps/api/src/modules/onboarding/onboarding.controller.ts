import { Controller, Delete, Get, HttpCode, Patch, Post, Put } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  createSupportTicketSchema,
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
import { ZodBody, ZodParam } from '@/common/decorators/zod.decorator';

import { OnboardingService } from './onboarding.service';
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
  @ApiOperation({ summary: 'One support request' })
  get(@ZodParam(ticketIdParamSchema) params: { id: string }): Promise<SupportTicketItem> {
    return this.support.get(params.id);
  }

  @Post()
  @RequirePermissions('tenant:read')
  @ApiOperation({ summary: 'Open a support request (assisted migration, problem, question…)' })
  create(@ZodBody(createSupportTicketSchema) body: CreateSupportTicketRequest): Promise<SupportTicketItem> {
    return this.support.create(body);
  }
}
