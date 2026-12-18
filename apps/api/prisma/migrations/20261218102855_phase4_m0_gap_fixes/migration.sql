-- AlterTable
ALTER TABLE "applications" ADD COLUMN     "submissionDocumentKey" TEXT;

-- AlterTable
ALTER TABLE "candidates" ADD COLUMN     "timezone" TEXT;

-- AlterTable
ALTER TABLE "client_contacts" ADD COLUMN     "timezone" TEXT;

-- AlterTable
ALTER TABLE "tasks" ADD COLUMN     "reminderSentAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "notificationPreferences" JSONB NOT NULL DEFAULT '{}';

-- CreateIndex
CREATE INDEX "tasks_reminderAt_reminderSentAt_idx" ON "tasks"("reminderAt", "reminderSentAt");

-- Backfill: users still on the column default inherit their workspace timezone,
-- so My Day and reminders line up with the tenant until someone picks a zone.
UPDATE "users" u
SET "timezone" = t."settings"->>'timezone'
FROM "tenants" t
WHERE u."tenantId" = t."id"
  AND u."timezone" = 'UTC'
  AND COALESCE(t."settings"->>'timezone', '') NOT IN ('', 'UTC');

-- Reminders already in the past were delivered (or never will be) under the
-- Phase 3 code path; mark them so the new scheduler does not fire them again.
UPDATE "tasks" SET "reminderSentAt" = "reminderAt"
WHERE "reminderAt" IS NOT NULL AND "reminderAt" < NOW();
