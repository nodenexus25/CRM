-- Phase 4 / Module 5: custom reports saved from the report builder.
-- CreateTable
CREATE TABLE "saved_reports" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "entity" TEXT NOT NULL,
    "definition" JSONB NOT NULL,
    "visibility" TEXT NOT NULL DEFAULT 'private',
    "ownerId" TEXT,
    "pinnedBy" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),
    "createdById" TEXT,
    "updatedById" TEXT,

    CONSTRAINT "saved_reports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "saved_reports_tenantId_ownerId_idx" ON "saved_reports"("tenantId", "ownerId");

-- CreateIndex
CREATE INDEX "saved_reports_tenantId_visibility_deletedAt_idx" ON "saved_reports"("tenantId", "visibility", "deletedAt");

-- AddForeignKey
ALTER TABLE "saved_reports" ADD CONSTRAINT "saved_reports_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "saved_reports" ADD CONSTRAINT "saved_reports_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


ALTER TABLE "saved_reports" ADD CONSTRAINT "saved_reports_visibility_check" CHECK ("visibility" IN ('private', 'workspace'));
