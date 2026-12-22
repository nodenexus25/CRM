import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';

import { QUEUE_NAMES } from '@/infra/queue/queue.constants';

import { BillingEventsService } from './billing-events.service';
import { BillingLifecycleService } from './billing-lifecycle.service';
import { BillingNoticesService } from './billing-notices.service';
import { BillingReconcileService } from './billing-reconcile.service';
import { BillingAdminController, BillingController, BillingWebhooksController } from './billing.controller';
import { BillingProcessor } from './billing.processor';
import { BillingService } from './billing.service';
import { InvoicesService } from './invoices.service';
import { FakePaymentProvider } from './providers/fake.provider';
import { PaymentProviderRegistry } from './providers/provider-registry';
import { RazorpayProvider } from './providers/razorpay.provider';
import { StripeProvider } from './providers/stripe.provider';

/** Billing & payments (Phase 5 / Module 2). */
@Module({
  imports: [BullModule.registerQueue({ name: QUEUE_NAMES.billing })],
  controllers: [BillingController, BillingWebhooksController, BillingAdminController],
  providers: [
    RazorpayProvider,
    StripeProvider,
    FakePaymentProvider,
    PaymentProviderRegistry,
    InvoicesService,
    BillingNoticesService,
    BillingEventsService,
    BillingService,
    BillingLifecycleService,
    BillingReconcileService,
    BillingProcessor,
  ],
  exports: [BillingService, BillingEventsService, BillingLifecycleService, BillingReconcileService, FakePaymentProvider, InvoicesService],
})
export class BillingModule {}
