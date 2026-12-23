import { z } from 'zod';

import { emailSchema } from './common';

/**
 * Super admin console (Phase 5 / Module 5): SaaS metrics, tenant directory,
 * feature flags, queues, deliverability, maintenance, announcements and the
 * platform audit log. Every route is super admin only and needs a session from
 * the platform sign-in (`POST /auth/admin/login`, 2FA mandatory).
 */

// ---------------------------------------------------------------------------
// Platform sign-in
// ---------------------------------------------------------------------------

export const adminLoginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, 'Enter your password').max(128),
});
export type AdminLoginRequest = z.infer<typeof adminLoginSchema>;

// ---------------------------------------------------------------------------
// SaaS metrics
// ---------------------------------------------------------------------------

export interface MrrMovements {
  newUsdCents: number;
  expansionUsdCents: number;
  contractionUsdCents: number;
  churnedUsdCents: number;
  reactivationUsdCents: number;
}

export interface MonthMetrics extends MrrMovements {
  /** `YYYY-MM`. */
  month: string;
  mrrUsdCents: number;
  payingTenants: number;
  newPayingTenants: number;
  churnedTenants: number;
  trialsStarted: number;
  /** Trials started this month that have paid since. */
  trialsConverted: number;
  arpaUsdCents: number;
  /** Net revenue retention vs the same paying cohort a month earlier; null when there was none. */
  nrr: number | null;
  /** Share of last month's paying workspaces that stopped paying. */
  logoChurnRate: number | null;
  aiCostUsdCents: number;
  /** AI cost as a share of MRR. */
  aiCostShare: number | null;
}

export interface PlatformMetricsSummary {
  months: MonthMetrics[];
  current: {
    mrrUsdCents: number;
    arrUsdCents: number;
    payingTenants: number;
    trialingTenants: number;
    pastDueTenants: number;
    totalTenants: number;
    /** 12-month NRR: MRR now of the workspaces that paid 12 months ago ÷ their MRR then. */
    nrr12: number | null;
    trialConversion90d: number | null;
  };
  /** When the snapshots were last written. */
  computedAt: string | null;
  /** FX used for non-USD subscriptions, e.g. `{ INR: 0.012 }`. */
  fxRates: Record<string, number>;
}

// ---------------------------------------------------------------------------
// Tenant directory
// ---------------------------------------------------------------------------

export const tenantDirectoryQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  q: z.string().trim().max(200).optional(),
  status: z.enum(['TRIAL', 'ACTIVE', 'PAST_DUE', 'SUSPENDED', 'CANCELLED', 'ALL']).default('ALL'),
  plan: z.string().trim().max(32).optional(),
  sort: z.enum(['created', 'mrr', 'health', 'name']).default('created'),
});
export type TenantDirectoryQuery = z.infer<typeof tenantDirectoryQuerySchema>;

export interface HealthFactors {
  /** 0–40: share of seats that were active in the last 14 days. */
  adoption: number;
  /** 0–25: core work in the last 30 days (jobs, candidates, applications, submissions). */
  activity: number;
  /** 0–15: billing in good standing. */
  billing: number;
  /** 0–10: setup done (onboarded, an import or real records, billing details). */
  setup: number;
  /** 0–10: no open support tickets, no failed jobs this week. */
  support: number;
}

export interface TenantDirectoryItem {
  id: string;
  name: string;
  slug: string;
  status: string;
  planCode: string | null;
  subscriptionStatus: string | null;
  mrrUsdCents: number;
  seats: number;
  users: number;
  healthScore: number | null;
  lastActiveAt: string | null;
  createdAt: string;
  trialEndsAt: string | null;
}

export interface PlatformTenantDetail extends TenantDirectoryItem {
  primaryDomain: string | null;
  suspendedReason: string | null;
  deletionScheduledAt: string | null;
  onboardedAt: string | null;
  subscription: {
    status: string;
    planCode: string;
    planVersion: number | null;
    interval: string;
    currency: string;
    seats: number;
    provider: string;
    mrrMinor: number;
    currentPeriodEnd: string | null;
    trialEndsAt: string | null;
    cancelAtPeriodEnd: boolean;
    pastDueSince: string | null;
  } | null;
  health: { score: number; factors: HealthFactors } | null;
  usage: Record<string, { used: number; limit: number | null }>;
  counts: { candidates: number; jobs: number; clients: number; applications: number; placements: number };
  admins: Array<{ id: string; name: string; email: string; lastLoginAt: string | null; twoFactor: boolean }>;
  openTickets: number;
  deletionRequestedFor: string | null;
  notes: Array<{ id: string; body: string; authorEmail: string; createdAt: string }>;
  recentAudit: PlatformAuditItem[];
  flags: string[];
  mrrHistory: Array<{ month: string; mrrUsdCents: number }>;
}

export const tenantSuspendSchema = z.object({ reason: z.string().trim().min(3).max(500) });
export const tenantExtendTrialSchema = z.object({ days: z.number().int().min(1).max(60) });
export const tenantNoteSchema = z.object({ body: z.string().trim().min(1).max(4000) });

// ---------------------------------------------------------------------------
// Feature flags
// ---------------------------------------------------------------------------

export const featureFlagKeySchema = z
  .string()
  .trim()
  .min(2)
  .max(64)
  .regex(/^[a-z][a-z0-9_.-]*$/, 'Lower-case letters, digits, dots, dashes and underscores');

export const featureFlagSchema = z.object({
  key: featureFlagKeySchema,
  description: z.string().trim().max(500).default(''),
  enabled: z.boolean().default(false),
  rolloutPercent: z.number().int().min(0).max(100).default(0),
  plans: z.array(z.string().trim().min(1).max(32)).max(20).default([]),
  tenantAllow: z.array(z.string().trim().min(1).max(64)).max(500).default([]),
  tenantDeny: z.array(z.string().trim().min(1).max(64)).max(500).default([]),
});
export type FeatureFlagInput = z.infer<typeof featureFlagSchema>;
export const featureFlagUpdateSchema = featureFlagSchema.omit({ key: true }).partial();
export type FeatureFlagUpdate = z.infer<typeof featureFlagUpdateSchema>;

export interface FeatureFlagItem extends FeatureFlagInput {
  updatedAt: string;
  /** Workspaces it resolves to on for, right now (computed). */
  enabledTenants: number;
}

// ---------------------------------------------------------------------------
// Queues
// ---------------------------------------------------------------------------

export interface QueueOverview {
  name: string;
  paused: boolean;
  counts: { waiting: number; active: number; delayed: number; failed: number; completed: number; prioritized: number };
}

export const queueJobStateSchema = z.enum(['failed', 'waiting', 'active', 'delayed', 'completed']);
export type QueueJobState = z.infer<typeof queueJobStateSchema>;

export interface QueueJobItem {
  id: string;
  name: string;
  tenantId: string | null;
  attemptsMade: number;
  failedReason: string | null;
  timestamp: string;
  finishedOn: string | null;
}

// ---------------------------------------------------------------------------
// Deliverability
// ---------------------------------------------------------------------------

export interface DeliverabilityReport {
  windowDays: number;
  totals: { sent: number; failed: number; bounced: number; optOuts: number };
  bounceRate: number | null;
  daily: Array<{ day: string; sent: number; bounced: number; failed: number }>;
  topTenants: Array<{ tenantId: string; tenantName: string; sent: number; bounced: number; bounceRate: number }>;
  emailQueue: { waiting: number; failed: number };
}

// ---------------------------------------------------------------------------
// Maintenance & public status
// ---------------------------------------------------------------------------

export const MAINTENANCE_MODES = ['off', 'read_only', 'full'] as const;
export const maintenanceModeSchema = z.enum(MAINTENANCE_MODES);
export type MaintenanceMode = z.infer<typeof maintenanceModeSchema>;

export const maintenanceSchema = z.object({
  mode: maintenanceModeSchema,
  message: z.string().trim().max(500).default(''),
  /** Expected end, shown to users. */
  until: z.coerce.date().nullable().optional(),
});
export type MaintenanceRequest = z.infer<typeof maintenanceSchema>;

export interface MaintenanceState {
  mode: MaintenanceMode;
  message: string;
  until: string | null;
  updatedAt: string | null;
}

export interface PlatformStatus {
  maintenance: MaintenanceState;
}

// ---------------------------------------------------------------------------
// Announcements
// ---------------------------------------------------------------------------

export const announcementLevelSchema = z.enum(['info', 'warning', 'critical']);

export const announcementSchema = z.object({
  title: z.string().trim().min(1).max(120),
  body: z.string().trim().min(1).max(2000),
  level: announcementLevelSchema.default('info'),
  plans: z.array(z.string().trim().min(1).max(32)).max(20).default([]),
  tenantIds: z.array(z.string().trim().min(1).max(64)).max(500).default([]),
  permission: z.string().trim().max(64).nullable().optional(),
  linkUrl: z.string().trim().url().max(500).nullable().optional(),
  linkLabel: z.string().trim().max(40).nullable().optional(),
  startsAt: z.coerce.date().optional(),
  endsAt: z.coerce.date().nullable().optional(),
  dismissible: z.boolean().default(true),
});
export type AnnouncementInput = z.infer<typeof announcementSchema>;

export interface AnnouncementItem {
  id: string;
  title: string;
  body: string;
  level: 'info' | 'warning' | 'critical';
  linkUrl: string | null;
  linkLabel: string | null;
  dismissible: boolean;
  startsAt: string;
  endsAt: string | null;
}

export interface AnnouncementAdminItem extends AnnouncementItem {
  plans: string[];
  tenantIds: string[];
  permission: string | null;
  createdAt: string;
}

export const announcementIdParamSchema = z.object({ id: z.string().trim().min(1).max(64) });

// ---------------------------------------------------------------------------
// Platform audit log
// ---------------------------------------------------------------------------

export const platformAuditQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
  tenantId: z.string().trim().max(64).optional(),
  actorEmail: z.string().trim().max(254).optional(),
  /** `staff` (default): actions by platform staff, impersonated or not; `all`: everything. */
  scope: z.enum(['staff', 'all']).default('staff'),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});
export type PlatformAuditQuery = z.infer<typeof platformAuditQuerySchema>;

export interface PlatformAuditItem {
  id: string;
  createdAt: string;
  tenant: { id: string; name: string } | null;
  action: string;
  entity: string;
  entityId: string | null;
  description: string | null;
  actorEmail: string | null;
  isImpersonated: boolean;
  ipAddress: string | null;
}

// ---------------------------------------------------------------------------
// Console → Emails: previews of the transactional set (Phase 5 / Module 8)
// ---------------------------------------------------------------------------

export interface TemplateEmailSummary {
  template: string;
  description: string;
  subject: string;
  /** Carries the workspace's logo and colour; otherwise TalentFlow's. */
  workspaceBranded: boolean;
}

export interface TemplateEmailPreview extends TemplateEmailSummary {
  html: string;
  text: string;
}
