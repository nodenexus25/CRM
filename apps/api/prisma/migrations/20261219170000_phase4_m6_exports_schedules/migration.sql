-- Phase 4 / Module 6: background exports, report schedules and their deliveries.
-- CreateTable
CREATE TABLE "export_jobs" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "reportKey" TEXT,
    "savedReportId" TEXT,
    "params" JSONB NOT NULL DEFAULT '{}',
    "name" TEXT NOT NULL,
    "format" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "progress" INTEGER NOT NULL DEFAULT 0,
    "rowCount" INTEGER,
    "fileKey" TEXT,
    "fileName" TEXT,
    "fileSize" INTEGER,
    "error" TEXT,
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "export_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "report_schedules" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "reportKey" TEXT,
    "savedReportId" TEXT,
    "params" JSONB NOT NULL DEFAULT '{}',
    "format" TEXT NOT NULL DEFAULT 'pdf',
    "frequency" TEXT NOT NULL,
    "hour" INTEGER NOT NULL DEFAULT 8,
    "minute" INTEGER NOT NULL DEFAULT 0,
    "dayOfWeek" INTEGER,
    "dayOfMonth" INTEGER,
    "timezone" TEXT NOT NULL,
    "recipients" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "skipIfEmpty" BOOLEAN NOT NULL DEFAULT true,
    "status" TEXT NOT NULL DEFAULT 'active',
    "nextRunAt" TIMESTAMP(3),
    "lastRunAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),
    "createdById" TEXT,
    "updatedById" TEXT,

    CONSTRAINT "report_schedules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "report_deliveries" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "scheduleId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "dueAt" TIMESTAMP(3) NOT NULL,
    "recipients" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "rowCount" INTEGER,
    "fileKey" TEXT,
    "error" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "report_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "export_jobs_tenantId_userId_createdAt_idx" ON "export_jobs"("tenantId", "userId", "createdAt");

-- CreateIndex
CREATE INDEX "export_jobs_status_expiresAt_idx" ON "export_jobs"("status", "expiresAt");

-- CreateIndex
CREATE INDEX "report_schedules_tenantId_ownerId_idx" ON "report_schedules"("tenantId", "ownerId");

-- CreateIndex
CREATE INDEX "report_schedules_status_nextRunAt_idx" ON "report_schedules"("status", "nextRunAt");

-- CreateIndex
CREATE INDEX "report_deliveries_tenantId_scheduleId_startedAt_idx" ON "report_deliveries"("tenantId", "scheduleId", "startedAt");

-- AddForeignKey
ALTER TABLE "export_jobs" ADD CONSTRAINT "export_jobs_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "export_jobs" ADD CONSTRAINT "export_jobs_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_schedules" ADD CONSTRAINT "report_schedules_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_schedules" ADD CONSTRAINT "report_schedules_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_deliveries" ADD CONSTRAINT "report_deliveries_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_deliveries" ADD CONSTRAINT "report_deliveries_scheduleId_fkey" FOREIGN KEY ("scheduleId") REFERENCES "report_schedules"("id") ON DELETE CASCADE ON UPDATE CASCADE;


ALTER TABLE "export_jobs" ADD CONSTRAINT "export_jobs_status_check" CHECK ("status" IN ('QUEUED', 'RUNNING', 'COMPLETED', 'FAILED', 'EXPIRED'));
ALTER TABLE "export_jobs" ADD CONSTRAINT "export_jobs_format_check" CHECK ("format" IN ('csv', 'xlsx', 'pdf'));
ALTER TABLE "report_schedules" ADD CONSTRAINT "report_schedules_frequency_check" CHECK ("frequency" IN ('daily', 'weekly', 'monthly'));
ALTER TABLE "report_schedules" ADD CONSTRAINT "report_schedules_status_check" CHECK ("status" IN ('active', 'paused'));
ALTER TABLE "report_schedules" ADD CONSTRAINT "report_schedules_time_check"
  CHECK ("hour" BETWEEN 0 AND 23 AND "minute" BETWEEN 0 AND 59
     AND ("dayOfWeek" IS NULL OR "dayOfWeek" BETWEEN 0 AND 6)
     AND ("dayOfMonth" IS NULL OR "dayOfMonth" BETWEEN 1 AND 28));
ALTER TABLE "report_deliveries" ADD CONSTRAINT "report_deliveries_status_check" CHECK ("status" IN ('SENT', 'SKIPPED', 'FAILED'));
