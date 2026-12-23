-- CreateTable
CREATE TABLE "leads" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'DEMO',
    "status" TEXT NOT NULL DEFAULT 'NEW',
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "company" TEXT NOT NULL,
    "phone" TEXT,
    "country" TEXT,
    "teamSize" TEXT NOT NULL,
    "currentSystem" TEXT,
    "message" TEXT,
    "marketingConsent" BOOLEAN NOT NULL DEFAULT false,
    "utm" JSONB,
    "page" TEXT,
    "ipHash" TEXT,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "leads_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "leads_status_createdAt_idx" ON "leads"("status", "createdAt");

-- CreateIndex
CREATE INDEX "leads_email_idx" ON "leads"("email");
