-- Phase 4 / Module 1a — revenue & BD primitives.
-- Deals, commission splits, monthly exchange rates, email opt-outs, email
-- engagement columns (click / bounce / counters / tracking token) and a
-- per-placement burden override. RLS for the four new tables is applied by
-- `prisma/rls.sql` (`pnpm db:rls`).

-- CreateEnum
CREATE TYPE "DealStage" AS ENUM ('LEAD', 'QUALIFIED', 'PROPOSAL', 'NEGOTIATION', 'WON', 'LOST');

-- CreateEnum
CREATE TYPE "CommissionRole" AS ENUM ('RECRUITER', 'ACCOUNT_MANAGER', 'SOURCER', 'BUSINESS_DEVELOPER', 'OTHER');

-- AlterTable
ALTER TABLE "placements" ADD COLUMN     "burdenPercent" DECIMAL(5,2);

-- AlterTable
ALTER TABLE "email_messages" ADD COLUMN     "bouncedAt" TIMESTAMP(3),
ADD COLUMN     "clickCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "clickedAt" TIMESTAMP(3),
ADD COLUMN     "openCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "trackingToken" TEXT;

-- CreateTable
CREATE TABLE "commission_splits" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "placementId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" "CommissionRole" NOT NULL,
    "percentage" DECIMAL(5,2) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdById" TEXT,
    "updatedById" TEXT,

    CONSTRAINT "commission_splits_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "deals" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "clientId" TEXT,
    "contactId" TEXT,
    "ownerId" TEXT,
    "stage" "DealStage" NOT NULL DEFAULT 'LEAD',
    "valueCents" INTEGER NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "probability" INTEGER,
    "expectedCloseDate" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    "lostReason" TEXT,
    "source" TEXT,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),
    "createdById" TEXT,
    "updatedById" TEXT,

    CONSTRAINT "deals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "exchange_rates" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "month" DATE NOT NULL,
    "fromCurrency" TEXT NOT NULL,
    "toCurrency" TEXT NOT NULL,
    "rate" DECIMAL(18,8) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdById" TEXT,
    "updatedById" TEXT,

    CONSTRAINT "exchange_rates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "email_opt_outs" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "reason" TEXT,
    "emailMessageId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdById" TEXT,

    CONSTRAINT "email_opt_outs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "commission_splits_tenantId_userId_idx" ON "commission_splits"("tenantId", "userId");

-- CreateIndex
CREATE INDEX "commission_splits_tenantId_placementId_idx" ON "commission_splits"("tenantId", "placementId");

-- CreateIndex
CREATE UNIQUE INDEX "commission_splits_placementId_userId_role_key" ON "commission_splits"("placementId", "userId", "role");

-- CreateIndex
CREATE INDEX "deals_tenantId_stage_idx" ON "deals"("tenantId", "stage");

-- CreateIndex
CREATE INDEX "deals_tenantId_ownerId_idx" ON "deals"("tenantId", "ownerId");

-- CreateIndex
CREATE INDEX "deals_tenantId_clientId_idx" ON "deals"("tenantId", "clientId");

-- CreateIndex
CREATE INDEX "deals_tenantId_closedAt_idx" ON "deals"("tenantId", "closedAt");

-- CreateIndex
CREATE INDEX "deals_tenantId_deletedAt_idx" ON "deals"("tenantId", "deletedAt");

-- CreateIndex
CREATE INDEX "exchange_rates_tenantId_fromCurrency_toCurrency_month_idx" ON "exchange_rates"("tenantId", "fromCurrency", "toCurrency", "month");

-- CreateIndex
CREATE UNIQUE INDEX "exchange_rates_tenantId_month_fromCurrency_toCurrency_key" ON "exchange_rates"("tenantId", "month", "fromCurrency", "toCurrency");

-- CreateIndex
CREATE INDEX "email_opt_outs_tenantId_createdAt_idx" ON "email_opt_outs"("tenantId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "email_opt_outs_tenantId_email_key" ON "email_opt_outs"("tenantId", "email");

-- CreateIndex
CREATE UNIQUE INDEX "email_messages_trackingToken_key" ON "email_messages"("trackingToken");

-- CreateIndex
CREATE INDEX "email_messages_tenantId_createdById_createdAt_idx" ON "email_messages"("tenantId", "createdById", "createdAt");

-- AddForeignKey
ALTER TABLE "commission_splits" ADD CONSTRAINT "commission_splits_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commission_splits" ADD CONSTRAINT "commission_splits_placementId_fkey" FOREIGN KEY ("placementId") REFERENCES "placements"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commission_splits" ADD CONSTRAINT "commission_splits_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deals" ADD CONSTRAINT "deals_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deals" ADD CONSTRAINT "deals_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "clients"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deals" ADD CONSTRAINT "deals_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "client_contacts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deals" ADD CONSTRAINT "deals_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exchange_rates" ADD CONSTRAINT "exchange_rates_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_opt_outs" ADD CONSTRAINT "email_opt_outs_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

