-- AlterEnum
ALTER TYPE "PaymentProvider" ADD VALUE 'FAKE';

-- AlterTable
ALTER TABLE "subscriptions" ADD COLUMN     "couponCode" TEXT,
ADD COLUMN     "pastDueSince" TIMESTAMP(3),
ADD COLUMN     "pendingChangeAt" TIMESTAMP(3),
ADD COLUMN     "pendingInterval" "BillingInterval",
ADD COLUMN     "pendingPlanVersionId" TEXT,
ADD COLUMN     "pendingSeats" INTEGER,
ADD COLUMN     "providerUpdatedAt" TIMESTAMP(3),
ADD COLUMN     "remindersSent" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "invoices" ADD COLUMN     "buyerAddress" JSONB,
ADD COLUMN     "buyerGstin" TEXT,
ADD COLUMN     "buyerName" TEXT,
ADD COLUMN     "cgstCents" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "financialYear" TEXT,
ADD COLUMN     "igstCents" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "lutReference" TEXT,
ADD COLUMN     "pdfKey" TEXT,
ADD COLUMN     "placeOfSupply" TEXT,
ADD COLUMN     "providerPaymentId" TEXT,
ADD COLUMN     "sacCode" TEXT,
ADD COLUMN     "sellerGstin" TEXT,
ADD COLUMN     "sequence" INTEGER,
ADD COLUMN     "sgstCents" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "taxType" TEXT NOT NULL DEFAULT 'NONE';

-- AlterTable
ALTER TABLE "tenants" ADD COLUMN     "deletionScheduledAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "billing_details" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "legalName" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "addressLine1" TEXT,
    "addressLine2" TEXT,
    "city" TEXT,
    "state" TEXT,
    "stateCode" TEXT,
    "postalCode" TEXT,
    "country" TEXT NOT NULL DEFAULT 'IN',
    "gstin" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

CONSTRAINT "billing_details_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "coupons" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "description" TEXT,
    "percentOff" INTEGER,
    "amountOffMinor" INTEGER,
    "currency" TEXT,
    "duration" TEXT NOT NULL DEFAULT 'once',
    "durationMonths" INTEGER,
    "maxRedemptions" INTEGER,
    "redeemedCount" INTEGER NOT NULL DEFAULT 0,
    "appliesToPlans" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "expiresAt" TIMESTAMP(3),
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "stripeCouponId" TEXT,
    "razorpayOfferId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

CONSTRAINT "coupons_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "coupon_redemptions" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "couponId" TEXT NOT NULL,
    "redeemedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

CONSTRAINT "coupon_redemptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "billing_webhook_events" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status" TEXT NOT NULL DEFAULT 'received',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "processedAt" TIMESTAMP(3),
    "tenantId" TEXT,
    "payload" JSONB NOT NULL,
    "payloadHash" TEXT NOT NULL,

CONSTRAINT "billing_webhook_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "billing_drift" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "subscriptionId" TEXT NOT NULL,
    "field" TEXT NOT NULL,
    "ours" TEXT,
    "theirs" TEXT,
    "fixed" BOOLEAN NOT NULL DEFAULT false,
    "detectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),

CONSTRAINT "billing_drift_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "invoice_number_sequences" (
    "financialYear" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "next" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMP(3) NOT NULL,

CONSTRAINT "invoice_number_sequences_pkey" PRIMARY KEY ("financialYear")
);

-- CreateTable
CREATE TABLE "cancellation_feedback" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "subscriptionId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "comment" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

CONSTRAINT "cancellation_feedback_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "billing_details_tenantId_key" ON "billing_details"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "coupons_code_key" ON "coupons"("code");

-- CreateIndex
CREATE UNIQUE INDEX "coupon_redemptions_couponId_tenantId_key" ON "coupon_redemptions"("couponId", "tenantId");

-- CreateIndex
CREATE INDEX "billing_webhook_events_status_receivedAt_idx" ON "billing_webhook_events"("status", "receivedAt");

-- CreateIndex
CREATE INDEX "billing_webhook_events_tenantId_idx" ON "billing_webhook_events"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "billing_webhook_events_provider_eventId_key" ON "billing_webhook_events"("provider", "eventId");

-- CreateIndex
CREATE INDEX "billing_drift_resolvedAt_detectedAt_idx" ON "billing_drift"("resolvedAt", "detectedAt");

-- CreateIndex
CREATE INDEX "cancellation_feedback_tenantId_createdAt_idx" ON "cancellation_feedback"("tenantId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "invoices_financialYear_sequence_key" ON "invoices"("financialYear", "sequence");

-- CreateIndex
CREATE UNIQUE INDEX "invoices_provider_providerPaymentId_key" ON "invoices"("provider", "providerPaymentId");

-- AddForeignKey
ALTER TABLE "billing_details" ADD CONSTRAINT "billing_details_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_couponId_fkey" FOREIGN KEY ("couponId") REFERENCES "coupons"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cancellation_feedback" ADD CONSTRAINT "cancellation_feedback_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
