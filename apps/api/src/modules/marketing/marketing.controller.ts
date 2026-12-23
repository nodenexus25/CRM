import { Controller, Get, HttpCode, Patch, Post, Req, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  demoRequestSchema,
  idSchema,
  leadQuerySchema,
  updateLeadSchema,
  type DemoRequest,
  type DemoRequestResponse,
  type LeadItem,
  type LeadQuery,
  type Paginated,
  type UpdateLeadRequest,
} from '@talentflow/types';
import type { Request } from 'express';
import { z } from 'zod';

import { AllowNoTenant } from '@/common/decorators/allow-no-tenant.decorator';
import { Audit } from '@/common/decorators/audit.decorator';
import { AllowDuringMaintenance } from '@/common/decorators/maintenance.decorator';
import { Public } from '@/common/decorators/public.decorator';
import { ZodBody, ZodParam, ZodQuery } from '@/common/decorators/zod.decorator';
import { HumanCheckGuard } from '@/common/guards/human-check.guard';
import { SuperAdminGuard } from '@/common/guards/super-admin.guard';
import { AuthRateLimit } from '@/common/http/rate-limit';

import { LeadsService } from './leads.service';

const leadIdParamSchema = z.object({ id: idSchema });

/**
 * Endpoints the marketing site (talentflow.app) calls. No session, no tenant,
 * no CSRF (nothing ambient to forge); rate-limited per IP like sign-in and
 * behind Turnstile when it is configured.
 */
@ApiTags('public')
@Controller('public')
@Public()
@AllowNoTenant()
@AllowDuringMaintenance()
export class PublicMarketingController {
  constructor(private readonly leads: LeadsService) {}

  @Post('demo-requests')
  @HttpCode(202)
  @AuthRateLimit()
  @UseGuards(HumanCheckGuard)
  @ApiOperation({ summary: 'Book a demo / contact sales from the marketing site' })
  request(@Req() request: Request, @ZodBody(demoRequestSchema) body: DemoRequest): Promise<DemoRequestResponse> {
    return this.leads.request(body, request.ip);
  }
}

/** Super admin console → Leads. */
@ApiTags('admin')
@Controller('admin/leads')
@UseGuards(SuperAdminGuard)
export class LeadsAdminController {
  constructor(private readonly leads: LeadsService) {}

  @Get()
  @ApiOperation({ summary: 'Marketing leads, newest first' })
  list(@ZodQuery(leadQuerySchema) query: LeadQuery): Promise<Paginated<LeadItem>> {
    return this.leads.list(query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'One lead' })
  get(@ZodParam(leadIdParamSchema) params: { id: string }): Promise<LeadItem> {
    return this.leads.get(params.id);
  }

  @Patch(':id')
  @Audit({ action: 'UPDATE', entity: 'Lead', description: 'Updated a marketing lead' })
  @ApiOperation({ summary: 'Change a lead status or its notes' })
  update(@ZodParam(leadIdParamSchema) params: { id: string }, @ZodBody(updateLeadSchema) body: UpdateLeadRequest): Promise<LeadItem> {
    return this.leads.update(params.id, body);
  }
}
