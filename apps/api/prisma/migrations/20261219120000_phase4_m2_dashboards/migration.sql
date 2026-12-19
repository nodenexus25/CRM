-- Phase 4 / Module 2: custom dashboards and per-role home dashboards.
-- System dashboards are defined in code and never stored.

-- CreateTable
CREATE TABLE "dashboards" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "ownerId" TEXT,
    "visibility" TEXT NOT NULL DEFAULT 'private',
    "publishedToRoles" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "publishedToTeams" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "widgets" JSONB NOT NULL DEFAULT '[]',
    "filters" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),
    "createdById" TEXT,
    "updatedById" TEXT,

    CONSTRAINT "dashboards_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dashboard_role_defaults" (
    "tenantId" TEXT NOT NULL,
    "roleId" TEXT NOT NULL,
    "dashboardRef" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedById" TEXT,

    CONSTRAINT "dashboard_role_defaults_pkey" PRIMARY KEY ("tenantId","roleId")
);

-- CreateIndex
CREATE INDEX "dashboards_tenantId_ownerId_idx" ON "dashboards"("tenantId", "ownerId");

-- CreateIndex
CREATE INDEX "dashboards_tenantId_deletedAt_idx" ON "dashboards"("tenantId", "deletedAt");

-- CreateIndex
CREATE INDEX "dashboard_role_defaults_tenantId_dashboardRef_idx" ON "dashboard_role_defaults"("tenantId", "dashboardRef");

-- AddForeignKey
ALTER TABLE "dashboards" ADD CONSTRAINT "dashboards_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dashboards" ADD CONSTRAINT "dashboards_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dashboard_role_defaults" ADD CONSTRAINT "dashboard_role_defaults_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dashboard_role_defaults" ADD CONSTRAINT "dashboard_role_defaults_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "roles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

