import { Controller, Delete, Get, HttpCode, Post, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  entitlementOverrideSchema,
  overrideIdParamSchema,
  planCatalogQuerySchema,
  tenantIdParamSchema,
  usageHistoryQuerySchema,
  type EntitlementOverrideInput,
  type EntitlementOverrideItem,
  type EntitlementsView,
  type PlanCatalogQuery,
  type PlanCatalogResponse,
  type UsageHistoryQuery,
  type UsageHistoryResponse,
} from '@talentflow/types';

import { Audit } from '@/common/decorators/audit.decorator';
import { AllowWhenSuspended } from '@/common/decorators/entitlements.decorator';
import { Public } from '@/common/decorators/public.decorator';
import { ZodBody, ZodParam, ZodQuery } from '@/common/decorators/zod.decorator';
import { SuperAdminGuard } from '@/common/guards/super-admin.guard';
import { requestContext } from '@/common/request-context';

import { EntitlementService } from './entitlement.service';
import { OverridesService } from './overrides.service';
import { PlanCatalogService } from './plan-catalog.service';
import { UsageService } from './usage.service';

/** The public plan catalogue: pricing page, marketing site and signup. */
@ApiTags('plans')
@Controller('plans')
export class PlansController {
  constructor(private readonly catalog: PlanCatalogService) {}

  @Get()
  @Public()
  @ApiOperation({ summary: 'Public plans with prices, limits and features (live)' })
  list(@ZodQuery(planCatalogQuerySchema) query: PlanCatalogQuery): Promise<PlanCatalogResponse> {
    return this.catalog.catalog(query.currency);
  }
}

/**
 * What the signed-in workspace may do. Any member can read it: the web app
 * uses it to hide what the plan does not include and to explain a 402.
 */
@ApiTags('entitlements')
@AllowWhenSuspended()
@Controller('entitlements')
export class EntitlementsController {
  constructor(
    private readonly entitlements: EntitlementService,
    private readonly usage: UsageService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Plan, access state, features and live usage against limits' })
  view(): Promise<EntitlementsView> {
    return this.entitlements.view(requestContext.getOrThrow().tenantId as string);
  }

  @Get('usage-history')
  @ApiOperation({ summary: 'Monthly totals for one metered key' })
  history(@ZodQuery(usageHistoryQuerySchema) query: UsageHistoryQuery): Promise<UsageHistoryResponse> {
    return this.usage.history(requestContext.getOrThrow().tenantId as string, query.key, query.months);
  }
}

/** Super admin: per-workspace entitlements and overrides. */
@ApiTags('admin')
@Controller('admin/tenants/:tenantId')
@UseGuards(SuperAdminGuard)
export class EntitlementsAdminController {
  constructor(
    private readonly entitlements: EntitlementService,
    private readonly overrides: OverridesService,
  ) {}

  @Get('entitlements')
  @ApiOperation({ summary: "A workspace's effective entitlements and usage" })
  view(@ZodParam(tenantIdParamSchema) params: { tenantId: string }): Promise<EntitlementsView> {
    return this.entitlements.view(params.tenantId);
  }

  @Get('overrides')
  @ApiOperation({ summary: 'Entitlement overrides granted to a workspace' })
  list(@ZodParam(tenantIdParamSchema) params: { tenantId: string }): Promise<EntitlementOverrideItem[]> {
    return this.overrides.list(params.tenantId);
  }

  @Post('overrides')
  @Audit({ action: 'UPDATE', entity: 'TenantEntitlementOverride', description: 'Granted an entitlement override' })
  @ApiOperation({ summary: 'Raise a limit, toggle a feature or extend a trial (reason required, optional expiry)' })
  create(
    @ZodParam(tenantIdParamSchema) params: { tenantId: string },
    @ZodBody(entitlementOverrideSchema) body: EntitlementOverrideInput,
  ): Promise<EntitlementOverrideItem> {
    return this.overrides.create(params.tenantId, body);
  }

  @Delete('overrides/:overrideId')
  @HttpCode(200)
  @Audit({ action: 'UPDATE', entity: 'TenantEntitlementOverride', description: 'Revoked an entitlement override' })
  @ApiOperation({ summary: 'Revoke an override now' })
  revoke(@ZodParam(overrideIdParamSchema) params: { tenantId: string; overrideId: string }): Promise<{ revoked: true }> {
    return this.overrides.revoke(params.tenantId, params.overrideId);
  }
}
