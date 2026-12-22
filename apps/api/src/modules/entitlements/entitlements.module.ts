import { Global, Module } from '@nestjs/common';

import { EntitlementService } from './entitlement.service';
import { EntitlementsAdminController, EntitlementsController, PlansController } from './entitlements.controller';
import { OverridesService } from './overrides.service';
import { PlanCatalogService } from './plan-catalog.service';
import { UsageMeter } from './usage-meter';
import { UsageService } from './usage.service';

/**
 * Plans, entitlements and usage metering (Phase 5 / Module 1). Global, because
 * every feature module checks limits and records usage.
 */
@Global()
@Module({
  controllers: [PlansController, EntitlementsController, EntitlementsAdminController],
  providers: [EntitlementService, UsageMeter, UsageService, PlanCatalogService, OverridesService],
  exports: [EntitlementService, UsageService, UsageMeter, PlanCatalogService],
})
export class EntitlementsModule {}
