import type { ResumeParserChoice } from '@talentflow/types';

import type { MailTemplate } from '../mail/mailer.service';

/** All BullMQ queue names. Phase 2+ adds resume parsing, CSV import and bulk jobs. */
export const QUEUE_NAMES = {
  email: 'email',
  emailOutbound: 'email-outbound',
  resumeParse: 'resume-parse',
  import: 'import',
  bulk: 'bulk',
  taskReminder: 'task-reminder',
  metrics: 'metrics',
  exports: 'exports',
  reports: 'reports',
  goals: 'goals',
  billing: 'billing',
  compliance: 'compliance',
  platform: 'platform',
  matching: 'matching',
  jobBoards: 'job-boards',
  webhooks: 'webhooks',
  mailboxSync: 'mailbox-sync',
} as const;

export type QueueName = (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES];

export interface EmailJob {
  to: string | string[];
  subject: string;
  template: MailTemplate;
  context?: Record<string, unknown>;
  replyTo?: string;
  /** Recorded on the job for traceability. */
  tenantId?: string;
  requestedBy?: string;
}

/**
 * Enqueued when a tenant composes an email. Only the id travels on the queue —
 * the subject, body and recipients already live on the `EmailMessage` row, so a
 * retry cannot drift from what the user saw.
 */
export interface EmailOutboundJob {
  tenantId: string;
  messageId: string;
  /** The operator who hit send; `null` for system-initiated sends. */
  userId: string | null;
}

/** Enqueued when a resume upload completes so the worker can extract and parse. */
export interface ResumeParseJob {
  tenantId: string;
  resumeId: string;
  /** Null while the upload is detached and awaiting review. */
  candidateId: string | null;
  storageKey: string;
  /** Parser requested for this run: `auto` reads the LLM config. */
  parser: ResumeParserChoice;
}

/** Enqueued when a CSV/Excel import is started so the worker can apply it. */
export interface ImportJobPayload {
  tenantId: string;
  importJobId: string;
  entity: string;
  storageKey: string;
  /** The operator who started the run; `null` for system-initiated runs. */
  userId: string | null;
}

/**
 * A task reminder, delayed until `reminderAt`. The job id encodes the epoch
 * (`reminder-{taskId}-{epoch}`) so moving a reminder schedules a *new* job and
 * the stale one, if its removal ever failed, no longer matches the row and is
 * dropped by the worker. The `sweep` job carries no data.
 */
export type TaskReminderJob =
  | { kind: 'deliver'; tenantId: string; taskId: string; reminderAt: string }
  | { kind: 'sweep' };

/** Enqueued when a `BulkOperation` is created so the worker can apply it. */
export interface BulkOperationJob {
  tenantId: string;
  bulkOperationId: string;
  /** The operator who requested the run; `null` for system-initiated runs. */
  userId: string | null;
}

/**
 * Metrics rollup work. `refresh` and `backfill` carry tenant-local day keys
 * (`YYYY-MM-DD`, `to` exclusive); `nightly` recomputes the trailing window for
 * every tenant.
 */
export type MetricsJob =
  | { kind: 'refresh'; tenantId: string; from: string; to: string }
  | { kind: 'backfill'; tenantId: string; from: string; to: string }
  | { kind: 'nightly' };

/** Goal notifications: the hourly at-risk / period-end check. */
export type GoalsJob = { kind: 'check' };

/** Background report exports (Phase 4, Module 6). */
export type ExportsJob = { kind: 'run'; tenantId: string; exportId: string } | { kind: 'sweep' };

/** Scheduled report deliveries (Phase 4, Module 6). */
export type ReportsJob =
  | { kind: 'sweep' }
  | { kind: 'deliver'; tenantId: string; scheduleId: string; trigger: 'schedule' | 'manual'; dueAt: string };

/**
 * Billing (Phase 5, Module 2): one job per verified provider webhook (5
 * attempts, exponential), plus the hourly lifecycle sweep and the nightly
 * reconciliation against the providers.
 */
export type BillingJob = { kind: 'webhook'; eventId: string } | { kind: 'lifecycle' } | { kind: 'reconcile' };

/** Phase 5 / Module 4: data exports and the daily retention / deletion sweep. */
export type ComplianceJob =
  | { kind: 'workspace-export'; exportId: string; tenantId: string }
  | { kind: 'sweep' };

/** `platform` queue: the nightly SaaS metrics rollup. */
export type PlatformJob = { kind: 'metrics-rollup' };

/** Phase 6 / Module 1: the two-minute embedding sweep and per-workspace backfills. */
export type MatchingJob = { kind: 'sweep' } | { kind: 'backfill'; tenantId: string };

/** Phase 6 / Module 3: push or remove an API job-board posting; retire postings of jobs no longer public. */
export type JobBoardsJob = { kind: 'sync'; tenantId: string; postingId: string } | { kind: 'sweep' };

/** Phase 6 / Module 4: one webhook delivery, or the nightly delivery-log cleanup. */
export type WebhooksJob = { kind: 'deliver'; tenantId: string; deliveryId: string } | { kind: 'cleanup' };

/** Phase 6 / Module 5: mailbox sync sweep, one mailbox's sync, or one interview's calendar push. */
export type MailboxSyncJob =
  | { kind: 'sweep' }
  | { kind: 'sync'; tenantId: string; connectionId: string }
  | { kind: 'calendar'; tenantId: string; interviewId: string };
