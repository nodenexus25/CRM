-- Permanently failed background jobs, surfaced to platform super admins.
CREATE TABLE "dead_letter_jobs" (
    "id" TEXT NOT NULL,
    "queue" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "jobName" TEXT NOT NULL,
    "tenantId" TEXT,
    "attemptsMade" INTEGER NOT NULL,
    "maxAttempts" INTEGER NOT NULL,
    "errorName" TEXT NOT NULL,
    "errorMessage" TEXT NOT NULL,
    "failedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    "resolvedById" TEXT,

    CONSTRAINT "dead_letter_jobs_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "dead_letter_jobs_queue_jobId_key" ON "dead_letter_jobs"("queue", "jobId");
CREATE INDEX "dead_letter_jobs_resolvedAt_failedAt_idx" ON "dead_letter_jobs"("resolvedAt", "failedAt");
CREATE INDEX "dead_letter_jobs_tenantId_idx" ON "dead_letter_jobs"("tenantId");
