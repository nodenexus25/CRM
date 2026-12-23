/**
 * Every model that carries a `tenantId` column.
 *
 * The tenancy extension in `tenancy.extension.ts` uses this set to decide which
 * queries must be rewritten. A model missing from this list would be a silent
 * isolation hole, so the set is asserted against the generated Prisma client at
 * boot (`assertTenantModelCoverage`).
 */
export const TENANT_MODELS: ReadonlySet<string> = new Set([
  // Billing
  'Subscription',
  'Invoice',
  // Identity & access
  'User',
  'Role',
  'RolePermission',
  'UserRole',
  'Team',
  'TeamMember',
  'RefreshToken',
  'AuthToken',
  // CRM
  'Client',
  'ClientContact',
  // ATS
  'Skill',
  'Job',
  'JobPipelineStage',
  'JobAssignment',
  'JobSkill',
  // Candidates
  'Candidate',
  'CandidateResume',
  'CandidateEmail',
  'CandidatePhone',
  'CandidateExperience',
  'CandidateEducation',
  'CandidateSkill',
  'CandidateCertification',
  'CandidateLanguage',
  // Talent pools / hotlists
  'CandidateList',
  'CandidateListMember',
  // Applications
  'Application',
  'StageHistory',
  'Interview',
  'InterviewInterviewer',
  'Offer',
  'Placement',
  'CommissionSplit',
  // Pipeline configuration
  'RejectionReason',
  'TenantSequence',
  // Engagement
  'Activity',
  'Task',
  'Note',
  'Attachment',
  'Tag',
  'TagLink',
  // Email & notifications
  'EmailTemplate',
  'EmailMessage',
  'Notification',
  // Extensibility
  'CustomField',
  'CustomFieldValue',
  'SavedSearch',
  'ImportJob',
  'ImportTemplate',
  'BulkOperation',
  // Business development & reporting money (Phase 4)
  'Deal',
  'ExchangeRate',
  'EmailOptOut',
  // Metrics rollups
  'MetricDaily',
  'MetricRollupState',
  // Dashboards (Phase 4)
  'Dashboard',
  'DashboardRoleDefault',
  // Goals (Phase 4)
  'Goal',
  // Custom reports (Phase 4)
  'SavedReport',
  // Exports & schedules (Phase 4)
  'ExportJob',
  'ReportSchedule',
  'ReportDelivery',
  // Governance
  'AuditLog',
  // AI
  'CandidateEmbedding',
  // Entitlements & usage (Phase 5)
  'TenantEntitlementOverride',
  'TenantAddOn',
  'UsageEvent',
  'UsageCounter',
  'UsageAlert',
  // Billing (Phase 5)
  'BillingDetails',
  'CouponRedemption',
  'CancellationFeedback',
  // Onboarding & support (Phase 5 / Module 3)
  'SampleRecord',
  'SupportTicket',
  // Support threads (Phase 5 / Module 8)
  'SupportTicketMessage',
  // AI (Phase 6 / Module 0)
  'AiRequest',
  // Matching (Phase 6 / Module 1)
  'MatchRun',
  // AI writing (Phase 6 / Module 2)
  'AiSummary',
  // Careers page & job boards (Phase 6 / Module 3)
  'CareersSettings',
  'JobPosting',
  // Public API & webhooks (Phase 6 / Module 4)
  'ApiKey',
  'WebhookEndpoint',
  'WebhookDelivery',
  // Mailbox & calendar sync (Phase 6 / Module 5)
  'MailboxConnection',
  'CalendarEventLink',
  // Candidate and client portals (Phase 6 / Module 6)
  'PortalAccessToken',
  'ClientFeedback',
  // Account security & compliance (Phase 5 / Module 4)
  'UserTwoFactor',
  'TrustedDevice',
  'TenantSecurityPolicy',
  'DataExportJob',
  'ErasureRecord',
  'TenantDeletionRequest',
]);

/**
 * Models that deliberately have no tenant scope. Anything not in either set is
 * reported by `assertTenantModelCoverage` so a new model cannot be added without
 * an explicit isolation decision.
 */
export const PLATFORM_MODELS: ReadonlySet<string> = new Set([
  'Plan',
  'Tenant',
  'Permission',
  // Super-admin operations view of permanently failed jobs (all workspaces).
  'DeadLetterJob',
  // Plan catalogue (Phase 5): revisions and purchasable add-on packs.
  'PlanVersion',
  'AddOnPack',
  // Billing (Phase 5): coupons are a catalogue; webhook log, drift and invoice
  // numbering are platform operations rows (tenantId, where present, is a label).
  'Coupon',
  'BillingWebhookEvent',
  'BillingDrift',
  'InvoiceNumberSequence',
  // Compliance (Phase 5 / Module 4): outlive the deleted workspace.
  'DeletionCertificate',
  'RetainedInvoice',
  // Super admin console (Phase 5 / Module 5): platform operations data; the
  // tenantId on snapshots and notes is a label, read only by platform staff.
  'PlatformMetricSnapshot',
  'FeatureFlag',
  'PlatformSetting',
  'Announcement',
  'PlatformTenantNote',
  // Marketing site (Phase 5 / Module 7): demo and sales enquiries, staff-only.
  'Lead',
]);

/**
 * Fails fast when a Prisma model exists that is neither tenant-scoped nor an
 * explicit platform model. Without this guard a new `tenantId`-bearing model
 * added in a later phase would silently escape the extension.
 */
export function assertTenantModelCoverage(modelNames: readonly string[]): string[] {
  return modelNames.filter((name) => !TENANT_MODELS.has(name) && !PLATFORM_MODELS.has(name));
}
