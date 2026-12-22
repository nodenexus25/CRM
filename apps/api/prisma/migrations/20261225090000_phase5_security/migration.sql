-- Phase 5 / Module 4: 2FA, trusted devices, security policy, exports, erasure, workspace deletion.

-- CreateEnum
CREATE TYPE "DataExportKind" AS ENUM ('WORKSPACE', 'CANDIDATE');

-- CreateEnum
CREATE TYPE "DataExportStatus" AS ENUM ('QUEUED', 'RUNNING', 'READY', 'FAILED', 'EXPIRED');

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "passwordChangedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "refresh_tokens" ADD COLUMN     "authMethod" TEXT,
ADD COLUMN     "lastUsedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "user_two_factors" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "secretEncrypted" TEXT NOT NULL,
    "enabledAt" TIMESTAMP(3),
    "recoveryCodes" JSONB NOT NULL DEFAULT '[]',
    "lastUsedStep" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "user_two_factors_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trusted_devices" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "label" TEXT,
    "ip" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "lastUsedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "trusted_devices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tenant_security_policies" (
    "tenantId" TEXT NOT NULL,
    "require2fa" BOOLEAN NOT NULL DEFAULT false,
    "ipAllowlist" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "passwordMinLength" INTEGER NOT NULL DEFAULT 10,
    "passwordBreachCheck" BOOLEAN NOT NULL DEFAULT true,
    "passwordMaxAgeDays" INTEGER,
    "sessionMaxAgeDays" INTEGER,
    "ssoProtocol" TEXT,
    "ssoConfig" JSONB NOT NULL DEFAULT '{}',
    "ssoEnforced" BOOLEAN NOT NULL DEFAULT false,
    "candidateRetentionMonths" INTEGER,
    "auditRetentionDays" INTEGER,
    "updatedById" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tenant_security_policies_pkey" PRIMARY KEY ("tenantId")
);

-- CreateTable
CREATE TABLE "data_export_jobs" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "kind" "DataExportKind" NOT NULL,
    "status" "DataExportStatus" NOT NULL DEFAULT 'QUEUED',
    "subjectId" TEXT,
    "requestedById" TEXT,
    "storageKey" TEXT,
    "sizeBytes" INTEGER,
    "counts" JSONB NOT NULL DEFAULT '{}',
    "error" TEXT,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "data_export_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "erasure_records" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "candidateId" TEXT NOT NULL,
    "subjectHashes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "reason" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "requestedById" TEXT,
    "counts" JSONB NOT NULL DEFAULT '{}',
    "erasedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "erasure_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tenant_deletion_requests" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "requestedById" TEXT,
    "requestedByEmail" TEXT NOT NULL,
    "reason" TEXT,
    "scheduledFor" TIMESTAMP(3) NOT NULL,
    "canceledAt" TIMESTAMP(3),
    "canceledById" TEXT,
    "executedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tenant_deletion_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "deletion_certificates" (
    "id" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "tenantName" TEXT NOT NULL,
    "tenantSlug" TEXT NOT NULL,
    "requestedAt" TIMESTAMP(3) NOT NULL,
    "requestedBy" TEXT NOT NULL,
    "executedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "counts" JSONB NOT NULL DEFAULT '{}',
    "retained" JSONB NOT NULL DEFAULT '{}',
    "sha256" TEXT NOT NULL,

    CONSTRAINT "deletion_certificates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "retained_invoices" (
    "id" TEXT NOT NULL,
    "originalId" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "issuedAt" TIMESTAMP(3) NOT NULL,
    "data" JSONB NOT NULL,
    "pdfKey" TEXT,
    "retainUntil" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "retained_invoices_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "user_two_factors_userId_key" ON "user_two_factors"("userId");

-- CreateIndex
CREATE INDEX "user_two_factors_tenantId_idx" ON "user_two_factors"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "trusted_devices_tokenHash_key" ON "trusted_devices"("tokenHash");

-- CreateIndex
CREATE INDEX "trusted_devices_tenantId_userId_idx" ON "trusted_devices"("tenantId", "userId");

-- CreateIndex
CREATE INDEX "data_export_jobs_tenantId_createdAt_idx" ON "data_export_jobs"("tenantId", "createdAt");

-- CreateIndex
CREATE INDEX "erasure_records_tenantId_erasedAt_idx" ON "erasure_records"("tenantId", "erasedAt");

-- CreateIndex
CREATE INDEX "erasure_records_subjectHashes_idx" ON "erasure_records" USING GIN ("subjectHashes");

-- CreateIndex
CREATE INDEX "tenant_deletion_requests_tenantId_idx" ON "tenant_deletion_requests"("tenantId");

-- CreateIndex
CREATE INDEX "tenant_deletion_requests_scheduledFor_idx" ON "tenant_deletion_requests"("scheduledFor");

-- CreateIndex
CREATE UNIQUE INDEX "deletion_certificates_number_key" ON "deletion_certificates"("number");

-- CreateIndex
CREATE INDEX "deletion_certificates_tenantId_idx" ON "deletion_certificates"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "retained_invoices_originalId_key" ON "retained_invoices"("originalId");

-- CreateIndex
CREATE UNIQUE INDEX "retained_invoices_number_key" ON "retained_invoices"("number");

-- CreateIndex
CREATE INDEX "retained_invoices_tenantId_idx" ON "retained_invoices"("tenantId");

-- AddForeignKey
ALTER TABLE "user_two_factors" ADD CONSTRAINT "user_two_factors_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_two_factors" ADD CONSTRAINT "user_two_factors_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trusted_devices" ADD CONSTRAINT "trusted_devices_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trusted_devices" ADD CONSTRAINT "trusted_devices_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_security_policies" ADD CONSTRAINT "tenant_security_policies_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "data_export_jobs" ADD CONSTRAINT "data_export_jobs_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "erasure_records" ADD CONSTRAINT "erasure_records_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_deletion_requests" ADD CONSTRAINT "tenant_deletion_requests_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

