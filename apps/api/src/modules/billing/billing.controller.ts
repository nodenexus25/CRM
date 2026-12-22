import { Controller, Delete, Get, HttpCode, Param, Post, Put, Req, UseGuards, type RawBodyRequest } from '@nestjs/common';
import { ApiExcludeEndpoint, ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import {
  addOnPurchaseSchema,
  billingDetailsSchema,
  cancelSchema,
  checkoutSchema,
  couponCheckSchema,
  fakeCheckoutCompleteSchema,
  fakeCheckoutParamSchema,
  invoiceIdParamSchema,
  planChangeSchema,
  webhookEventIdParamSchema,
  webhookEventQuerySchema,
  type AddOnPurchaseRequest,
  type BillingDetailsInput,
  type BillingDetailsView,
  type BillingDriftItem,
  type BillingSummary,
  type CancelRequest,
  type CheckoutRequest,
  type CheckoutResponse,
  type CouponView,
  type FakeCheckoutCompleteRequest,
  type FakeCheckoutResult,
  type FakeCheckoutSession,
  type InvoiceItem,
  type PlanChangePreview,
  type PlanChangeRequest,
  type WebhookEventItem,
  type WebhookEventQuery,
} from '@talentflow/types';
import type { Request } from 'express';
import { z } from 'zod';

import { AllowDuringMaintenance } from '@/common/decorators/maintenance.decorator';
import { Audit } from '@/common/decorators/audit.decorator';
import { AllowWhenReadOnly, AllowWhenSuspended } from '@/common/decorators/entitlements.decorator';
import { Public } from '@/common/decorators/public.decorator';
import { RequireAnyPermission, RequirePermissions } from '@/common/decorators/require-permissions.decorator';
import { ZodBody, ZodParam, ZodQuery } from '@/common/decorators/zod.decorator';
import { ForbiddenError, NotFoundError } from '@/common/errors/domain-errors';
import { SuperAdminGuard } from '@/common/guards/super-admin.guard';
import { requestContext } from '@/common/request-context';

import { BillingEventsService } from './billing-events.service';
import { BillingReconcileService } from './billing-reconcile.service';
import { BillingService } from './billing.service';
import { FakePaymentProvider } from './providers/fake.provider';

/**
 * Settings → Plan & billing. Every route works while the workspace is
 * read-only or suspended: paying is how a workspace gets out of either.
 */
@ApiTags('billing')
@AllowWhenReadOnly()
@AllowWhenSuspended()
@Controller('billing')
export class BillingController {
  constructor(
    private readonly billing: BillingService,
    private readonly events: BillingEventsService,
    private readonly fake: FakePaymentProvider,
  ) {}

  @Get()
  @RequireAnyPermission('billing:read', 'billing:manage')
  @ApiOperation({ summary: 'Subscription, billing details, add-ons and the payment providers available' })
  summary(): Promise<BillingSummary> {
    return this.billing.summary();
  }

  @Get('details')
  @RequireAnyPermission('billing:read', 'billing:manage')
  @ApiOperation({ summary: 'Who the tax invoice is addressed to' })
  details(): Promise<BillingDetailsView | null> {
    return this.billing.details();
  }

  @Put('details')
  @RequirePermissions('billing:manage')
  @Audit({ action: 'UPDATE', entity: 'BillingDetails', description: 'Updated billing details' })
  @ApiOperation({ summary: 'Set the legal name, address, state (place of supply) and GSTIN' })
  saveDetails(@ZodBody(billingDetailsSchema) body: BillingDetailsInput): Promise<BillingDetailsView> {
    return this.billing.saveDetails(body);
  }

  @Get('invoices')
  @RequireAnyPermission('billing:read', 'billing:manage')
  @ApiOperation({ summary: 'Tax invoices, newest first' })
  invoices(): Promise<InvoiceItem[]> {
    return this.billing.listInvoices();
  }

  @Get('invoices/:id/pdf')
  @RequireAnyPermission('billing:read', 'billing:manage')
  @ApiOperation({ summary: 'A short-lived link to an invoice PDF' })
  invoicePdf(@ZodParam(invoiceIdParamSchema) params: { id: string }): Promise<{ url: string; fileName: string }> {
    return this.billing.invoicePdf(params.id);
  }

  @Post('coupons/check')
  @HttpCode(200)
  @RequirePermissions('billing:manage')
  @ApiOperation({ summary: 'Validate a discount code for a plan' })
  checkCoupon(@ZodBody(couponCheckSchema) body: { code: string; planCode: string }): Promise<CouponView> {
    return this.billing.checkCoupon(body.code, body.planCode);
  }

  @Post('checkout')
  @HttpCode(200)
  @RequirePermissions('billing:manage')
  @Audit({ action: 'CREATE', entity: 'Subscription', description: 'Started checkout' })
  @ApiOperation({ summary: "Start paying: returns the provider's hosted checkout page" })
  checkout(@ZodBody(checkoutSchema) body: CheckoutRequest): Promise<CheckoutResponse> {
    return this.billing.checkout(body);
  }

  @Post('change/preview')
  @HttpCode(200)
  @RequirePermissions('billing:manage')
  @ApiOperation({ summary: 'What a plan, interval or seat change would cost and when it applies' })
  preview(@ZodBody(planChangeSchema) body: PlanChangeRequest): Promise<PlanChangePreview> {
    return this.billing.previewChange(body);
  }

  @Post('change')
  @HttpCode(200)
  @RequirePermissions('billing:manage')
  @Audit({ action: 'UPDATE', entity: 'Subscription', description: 'Changed plan or seats' })
  @ApiOperation({ summary: 'Upgrade now (prorated) or schedule a downgrade for the period end' })
  change(@ZodBody(planChangeSchema) body: PlanChangeRequest): Promise<BillingSummary> {
    return this.billing.change(body);
  }

  @Delete('change')
  @HttpCode(200)
  @RequirePermissions('billing:manage')
  @Audit({ action: 'UPDATE', entity: 'Subscription', description: 'Cancelled a scheduled plan change' })
  @ApiOperation({ summary: 'Drop a scheduled downgrade' })
  cancelPending(): Promise<BillingSummary> {
    return this.billing.cancelPendingChange();
  }

  @Post('cancel')
  @HttpCode(200)
  @RequirePermissions('billing:manage')
  @Audit({ action: 'UPDATE', entity: 'Subscription', description: 'Cancelled the subscription' })
  @ApiOperation({ summary: 'Cancel at the end of the period, with the exit survey' })
  cancel(@ZodBody(cancelSchema) body: CancelRequest): Promise<BillingSummary> {
    return this.billing.cancel(body);
  }

  @Post('reactivate')
  @HttpCode(200)
  @RequirePermissions('billing:manage')
  @Audit({ action: 'UPDATE', entity: 'Subscription', description: 'Reactivated the subscription' })
  @ApiOperation({ summary: 'Undo a cancellation before the period ends' })
  reactivate(): Promise<BillingSummary> {
    return this.billing.reactivate();
  }

  @Post('portal')
  @HttpCode(200)
  @RequirePermissions('billing:manage')
  @ApiOperation({ summary: "The provider's page to update the payment method (Stripe); null when there is none" })
  portal(): Promise<{ url: string | null }> {
    return this.billing.portal();
  }

  @Post('add-ons')
  @HttpCode(200)
  @RequirePermissions('billing:manage')
  @Audit({ action: 'CREATE', entity: 'TenantAddOn', description: 'Started an add-on purchase' })
  @ApiOperation({ summary: 'Buy a top-up pack: returns the hosted payment page' })
  buyAddOn(@ZodBody(addOnPurchaseSchema) body: AddOnPurchaseRequest): Promise<CheckoutResponse> {
    return this.billing.buyAddOn(body);
  }

  // --- The fake provider's hosted page (development and tests only) ---------

  @Get('fake/sessions/:sessionId')
  @RequirePermissions('billing:manage')
  @ApiExcludeEndpoint()
  async fakeSession(@ZodParam(fakeCheckoutParamSchema) params: { sessionId: string }): Promise<FakeCheckoutSession> {
    const session = await this.fakeSessionFor(params.sessionId);
    return {
      sessionId: session.sessionId,
      kind: session.kind,
      amountMinor: session.amountMinor,
      currency: session.currency,
      planCode: session.planCode ?? null,
      interval: session.interval ?? null,
      seats: session.seats ?? null,
    };
  }

  @Post('fake/sessions/:sessionId/complete')
  @HttpCode(200)
  @RequirePermissions('billing:manage')
  @ApiExcludeEndpoint()
  async fakeComplete(
    @ZodParam(fakeCheckoutParamSchema) params: { sessionId: string },
    @ZodBody(fakeCheckoutCompleteSchema) body: FakeCheckoutCompleteRequest,
  ): Promise<FakeCheckoutResult> {
    await this.fakeSessionFor(params.sessionId);
    const result = await this.fake.completeSession(params.sessionId, body.outcome);
    // The "provider" delivers its webhooks through the same verified path as Stripe's.
    for (const delivery of result.deliveries) await this.events.receive('fake', delivery.rawBody, delivery.headers);
    return { redirectUrl: result.redirectUrl };
  }

  private async fakeSessionFor(sessionId: string) {
    if (!this.fake.isEnabled()) throw new NotFoundError('Checkout session', sessionId);
    const session = await this.fake.describeSession(sessionId);
    if (session.tenantId !== requestContext.getOrThrow().tenantId) throw new ForbiddenError('That checkout belongs to another workspace.');
    return session;
  }
}

/**
 * Provider webhooks. Public (the provider cannot sign in), unthrottled (a
 * provider retrying a backlog must not be rate-limited), and authenticated by
 * the HMAC signature over the raw body instead.
 */
@ApiTags('billing')
@Public()
@SkipThrottle()
@AllowDuringMaintenance()
@Controller('billing/webhooks')
export class BillingWebhooksController {
  constructor(private readonly events: BillingEventsService) {}

  @Post(':provider')
  @HttpCode(200)
  @ApiOperation({ summary: 'Razorpay / Stripe webhook endpoint (signature-verified)' })
  receive(@Param('provider') provider: string, @Req() request: RawBodyRequest<Request>): Promise<{ received: true; duplicate: boolean }> {
    return this.events.receive(provider, request.rawBody, request.headers);
  }
}

const driftQuerySchema = z.object({ open: z.enum(['true', 'false']).default('true') });

/** Super admin: the webhook log, replay and reconciliation drift. */
@ApiTags('admin')
@UseGuards(SuperAdminGuard)
@Controller('admin/billing')
export class BillingAdminController {
  constructor(
    private readonly events: BillingEventsService,
    private readonly reconcile: BillingReconcileService,
  ) {}

  @Get('webhooks')
  @ApiOperation({ summary: 'Provider webhooks received, newest first' })
  webhooks(@ZodQuery(webhookEventQuerySchema) query: WebhookEventQuery): Promise<{ items: WebhookEventItem[]; total: number }> {
    return this.events.list(query);
  }

  @Post('webhooks/:id/replay')
  @HttpCode(200)
  @Audit({ action: 'UPDATE', entity: 'BillingWebhookEvent', description: 'Replayed a billing webhook' })
  @ApiOperation({ summary: 'Put a stored webhook through the handler again' })
  replay(@ZodParam(webhookEventIdParamSchema) params: { id: string }): Promise<{ queued: true }> {
    return this.events.replay(params.id);
  }

  @Get('drift')
  @ApiOperation({ summary: 'Differences the nightly reconciliation found' })
  drift(@ZodQuery(driftQuerySchema) query: { open: 'true' | 'false' }): Promise<BillingDriftItem[]> {
    return this.reconcile.list(query.open === 'true');
  }
}
