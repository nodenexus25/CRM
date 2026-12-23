-- AlterTable
ALTER TABLE "email_messages" ADD COLUMN     "externalThreadId" TEXT,
ADD COLUMN     "mailboxConnectionId" TEXT;

-- CreateTable
CREATE TABLE "mailbox_connections" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "emailAddress" TEXT NOT NULL,
    "accessTokenSealed" TEXT,
    "refreshTokenSealed" TEXT,
    "tokenExpiresAt" TIMESTAMP(3),
    "scopes" TEXT[],
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "mailSyncEnabled" BOOLEAN NOT NULL DEFAULT true,
    "calendarSyncEnabled" BOOLEAN NOT NULL DEFAULT true,
    "sendViaMailbox" BOOLEAN NOT NULL DEFAULT false,
    "mailCursor" TEXT,
    "lastMailSyncAt" TIMESTAMP(3),
    "lastCalendarSyncAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "mailbox_connections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "calendar_event_links" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "interviewId" TEXT NOT NULL,
    "externalEventId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "calendar_event_links_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "mailbox_connections_status_idx" ON "mailbox_connections"("status");

-- CreateIndex
CREATE UNIQUE INDEX "mailbox_connections_tenantId_userId_provider_key" ON "mailbox_connections"("tenantId", "userId", "provider");

-- CreateIndex
CREATE INDEX "calendar_event_links_tenantId_interviewId_idx" ON "calendar_event_links"("tenantId", "interviewId");

-- CreateIndex
CREATE UNIQUE INDEX "calendar_event_links_connectionId_interviewId_key" ON "calendar_event_links"("connectionId", "interviewId");

-- CreateIndex
CREATE UNIQUE INDEX "email_messages_mailboxConnectionId_providerMessageId_key" ON "email_messages"("mailboxConnectionId", "providerMessageId");

-- AddForeignKey
ALTER TABLE "email_messages" ADD CONSTRAINT "email_messages_mailboxConnectionId_fkey" FOREIGN KEY ("mailboxConnectionId") REFERENCES "mailbox_connections"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mailbox_connections" ADD CONSTRAINT "mailbox_connections_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mailbox_connections" ADD CONSTRAINT "mailbox_connections_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "calendar_event_links" ADD CONSTRAINT "calendar_event_links_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "calendar_event_links" ADD CONSTRAINT "calendar_event_links_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "mailbox_connections"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "calendar_event_links" ADD CONSTRAINT "calendar_event_links_interviewId_fkey" FOREIGN KEY ("interviewId") REFERENCES "interviews"("id") ON DELETE CASCADE ON UPDATE CASCADE;

