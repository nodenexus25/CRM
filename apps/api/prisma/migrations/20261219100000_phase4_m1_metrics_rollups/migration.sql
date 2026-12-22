-- Phase 4 / Module 1 — metrics rollups (metric_daily, metric_rollup_state).
-- RLS for both tables is applied by `prisma/rls.sql`.

-- CreateTable
CREATE TABLE "metric_daily" (
    "tenantId" TEXT NOT NULL,
    "metricId" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "userId" TEXT NOT NULL DEFAULT '',
    "clientId" TEXT NOT NULL DEFAULT '',
    "jobId" TEXT NOT NULL DEFAULT '',
    "source" TEXT NOT NULL DEFAULT '',
    "jobType" TEXT NOT NULL DEFAULT '',
    "valueSum" DECIMAL(20,4) NOT NULL,
    "countSum" INTEGER NOT NULL,

    CONSTRAINT "metric_daily_pkey" PRIMARY KEY ("tenantId","metricId","day","userId","clientId","jobId","source","jobType")
);

-- CreateTable
CREATE TABLE "metric_rollup_state" (
    "tenantId" TEXT NOT NULL,
    "coveredFrom" DATE,
    "coveredTo" DATE,
    "fingerprint" TEXT NOT NULL DEFAULT '',
    "lastFullRefreshAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "metric_rollup_state_pkey" PRIMARY KEY ("tenantId")
);

-- CreateIndex
CREATE INDEX "metric_daily_tenantId_day_idx" ON "metric_daily"("tenantId", "day");

-- AddForeignKey
ALTER TABLE "metric_daily" ADD CONSTRAINT "metric_daily_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "metric_rollup_state" ADD CONSTRAINT "metric_rollup_state_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

