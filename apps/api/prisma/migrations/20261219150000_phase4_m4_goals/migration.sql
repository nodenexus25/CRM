-- Phase 4 / Module 4: goals and targets.
-- Progress is evaluated through the metrics layer and never stored.
-- CreateTable
CREATE TABLE "goals" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "metricId" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "userId" TEXT,
    "teamId" TEXT,
    "assigneeKey" TEXT NOT NULL,
    "target" DOUBLE PRECISION NOT NULL,
    "atRiskNotifiedAt" TIMESTAMP(3),
    "summaryNotifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdById" TEXT,
    "updatedById" TEXT,

    CONSTRAINT "goals_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "goals_tenantId_periodStart_periodEnd_idx" ON "goals"("tenantId", "periodStart", "periodEnd");

-- CreateIndex
CREATE INDEX "goals_tenantId_userId_idx" ON "goals"("tenantId", "userId");

-- CreateIndex
CREATE INDEX "goals_tenantId_teamId_idx" ON "goals"("tenantId", "teamId");

-- CreateIndex
CREATE INDEX "goals_periodEnd_summaryNotifiedAt_idx" ON "goals"("periodEnd", "summaryNotifiedAt");

-- CreateIndex
CREATE UNIQUE INDEX "goals_tenantId_metricId_period_periodStart_assigneeKey_key" ON "goals"("tenantId", "metricId", "period", "periodStart", "assigneeKey");

-- AddForeignKey
ALTER TABLE "goals" ADD CONSTRAINT "goals_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "goals" ADD CONSTRAINT "goals_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "goals" ADD CONSTRAINT "goals_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "teams"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Exactly one assignee, and only the four calendar periods.
ALTER TABLE "goals" ADD CONSTRAINT "goals_one_assignee_check"
  CHECK (("userId" IS NOT NULL) <> ("teamId" IS NOT NULL));
ALTER TABLE "goals" ADD CONSTRAINT "goals_period_check"
  CHECK ("period" IN ('week', 'month', 'quarter', 'year'));
ALTER TABLE "goals" ADD CONSTRAINT "goals_target_check" CHECK ("target" > 0);
