import { TZDate } from '@date-fns/tz';
import { z } from 'zod';

import { metricDimensionSchema, metricScopeSchema } from './metrics';
import { builderDefinitionSchema, type BuilderEntity } from './report-builder';
import { comparisonKeySchema, ianaTimezoneSchema, periodKeySchema } from './time';

/**
 * Exports & scheduled reports (Phase 4, Module 6).
 *
 * - **Background exports** run a standard report, a saved custom report or an
 *   unsaved builder definition in a worker, as the requester, and keep the
 *   file in object storage for seven days.
 * - **Schedules** email a standard or saved report daily, weekly or monthly on
 *   the owner's clock. They always run as the owner, in the owner's current
 *   scope; recipients outside the workspace need `report:schedule_external`.
 */

export const EXPORT_FORMATS = ['csv', 'xlsx', 'pdf'] as const;
export const exportFormatSchema = z.enum(EXPORT_FORMATS);
export type ExportFormat = z.infer<typeof exportFormatSchema>;

export const EXPORT_FORMAT_LABELS: Record<ExportFormat, string> = { csv: 'CSV', xlsx: 'Excel (.xlsx)', pdf: 'PDF' };

/** Days a finished export can be downloaded. */
export const EXPORT_RETENTION_DAYS = 7;

/**
 * The standard-report filters a background export or a schedule stores. Only
 * rolling periods make sense for a schedule (a fixed custom range would send
 * the same numbers forever), so `custom` is excluded here.
 */
export const storedReportParamsSchema = z.object({
  period: periodKeySchema.exclude(['custom']).default('last_week'),
  compare: comparisonKeySchema.default('previous_period'),
  scope: metricScopeSchema.optional(),
  groupBy: metricDimensionSchema.optional(),
  clientSafe: z.boolean().default(false),
});
export type StoredReportParams = z.infer<typeof storedReportParamsSchema>;

export const createExportSchema = z.discriminatedUnion('source', [
  z.object({
    source: z.literal('standard'),
    reportKey: z.string().trim().regex(/^[a-z_]{1,60}$/),
    params: storedReportParamsSchema.default({}),
    format: exportFormatSchema,
  }),
  z.object({
    source: z.literal('saved'),
    savedReportId: z.string().trim().min(1).max(64),
    format: exportFormatSchema,
  }),
  z.object({
    source: z.literal('builder'),
    definition: builderDefinitionSchema,
    name: z.string().trim().min(1).max(120).default('Custom report'),
    format: exportFormatSchema,
  }),
]);
export type CreateExportRequest = z.infer<typeof createExportSchema>;
export type CreateExportInput = z.input<typeof createExportSchema>;

export const EXPORT_STATUSES = ['QUEUED', 'RUNNING', 'COMPLETED', 'FAILED', 'EXPIRED'] as const;
export type ExportStatus = (typeof EXPORT_STATUSES)[number];

export interface ExportJobItem {
  id: string;
  name: string;
  source: 'standard' | 'saved' | 'builder';
  format: ExportFormat;
  status: ExportStatus;
  /** 0–100. */
  progress: number;
  rowCount: number | null;
  fileName: string | null;
  fileSize: number | null;
  error: string | null;
  expiresAt: string | null;
  createdAt: string;
  completedAt: string | null;
}

export const exportIdSchema = z.object({ id: z.string().trim().min(1).max(64) });

// -----------------------------------------------------------------------------
// Schedules
// -----------------------------------------------------------------------------

export const SCHEDULE_FREQUENCIES = ['daily', 'weekly', 'monthly'] as const;
export const scheduleFrequencySchema = z.enum(SCHEDULE_FREQUENCIES);
export type ScheduleFrequency = z.infer<typeof scheduleFrequencySchema>;

export const SCHEDULE_FREQUENCY_LABELS: Record<ScheduleFrequency, string> = {
  daily: 'Every day',
  weekly: 'Every week',
  monthly: 'Every month',
};

export const WEEKDAY_LABELS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

const scheduleShape = {
  name: z.string().trim().min(1).max(120),
  format: exportFormatSchema.default('pdf'),
  frequency: scheduleFrequencySchema,
  hour: z.coerce.number().int().min(0).max(23).default(8),
  minute: z.coerce.number().int().min(0).max(59).default(0),
  /** 0 = Sunday … 6 = Saturday; required for weekly. */
  dayOfWeek: z.coerce.number().int().min(0).max(6).nullish(),
  /** 1–28 (so every month has the day); required for monthly. */
  dayOfMonth: z.coerce.number().int().min(1).max(28).nullish(),
  /** Defaults to the owner's timezone. */
  timezone: ianaTimezoneSchema.optional(),
  recipients: z
    .array(z.string().trim().toLowerCase().email().max(254))
    .min(1, 'Add at least one recipient')
    .max(50)
    .transform((list) => [...new Set(list)]),
  skipIfEmpty: z.boolean().default(true),
};

function timingProblems(value: { frequency?: ScheduleFrequency; dayOfWeek?: number | null; dayOfMonth?: number | null }, context: z.RefinementCtx) {
  if (value.frequency === 'weekly' && (value.dayOfWeek === null || value.dayOfWeek === undefined)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['dayOfWeek'], message: 'Pick a day of the week' });
  }
  if (value.frequency === 'monthly' && (value.dayOfMonth === null || value.dayOfMonth === undefined)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['dayOfMonth'], message: 'Pick a day of the month' });
  }
}

/**
 * Shown when someone tries to schedule an unsaved custom report. A schedule
 * re-runs a stored definition, and a builder draft has none until it is saved.
 */
export const UNSAVED_REPORT_SCHEDULE_MESSAGE =
  'Save the report first. Schedules run a saved report, so an unsaved draft cannot be scheduled.';

const reportScheduleSourceSchema = z
  .discriminatedUnion('source', [
    z.object({
      ...scheduleShape,
      source: z.literal('standard'),
      reportKey: z.string().trim().regex(/^[a-z_]{1,60}$/),
      params: storedReportParamsSchema.default({}),
    }),
    z.object({ ...scheduleShape, source: z.literal('saved'), savedReportId: z.string().trim().min(1).max(64) }),
  ])
  .superRefine(timingProblems);

/**
 * `source: 'builder'` is valid for exports but not for schedules. Without this
 * guard it fails the discriminated union with a generic "Invalid discriminator
 * value"; with it the caller gets {@link UNSAVED_REPORT_SCHEDULE_MESSAGE}.
 */
export const createReportScheduleSchema = z
  .unknown()
  .superRefine((value, context) => {
    if ((value as { source?: unknown } | null)?.source === 'builder') {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['source'],
        message: UNSAVED_REPORT_SCHEDULE_MESSAGE,
        fatal: true,
      });
    }
  })
  .pipe(reportScheduleSourceSchema);
export type CreateReportScheduleRequest = z.infer<typeof reportScheduleSourceSchema>;
export type CreateReportScheduleInput = z.input<typeof reportScheduleSourceSchema>;

export const updateReportScheduleSchema = z
  .object({
    name: scheduleShape.name.optional(),
    format: exportFormatSchema.optional(),
    frequency: scheduleFrequencySchema.optional(),
    hour: scheduleShape.hour.optional(),
    minute: scheduleShape.minute.optional(),
    dayOfWeek: scheduleShape.dayOfWeek,
    dayOfMonth: scheduleShape.dayOfMonth,
    timezone: ianaTimezoneSchema.optional(),
    recipients: scheduleShape.recipients.optional(),
    skipIfEmpty: z.boolean().optional(),
    params: storedReportParamsSchema.optional(),
  })
  .superRefine(timingProblems);
export type UpdateReportScheduleRequest = z.infer<typeof updateReportScheduleSchema>;

export const reportScheduleIdSchema = z.object({ id: z.string().trim().min(1).max(64) });

export interface ReportScheduleItem {
  id: string;
  name: string;
  source: 'standard' | 'saved';
  reportKey: string | null;
  savedReportId: string | null;
  /** The report's display name. */
  reportName: string;
  savedReportEntity: BuilderEntity | null;
  params: StoredReportParams | null;
  format: ExportFormat;
  frequency: ScheduleFrequency;
  hour: number;
  minute: number;
  dayOfWeek: number | null;
  dayOfMonth: number | null;
  timezone: string;
  recipients: string[];
  /** Recipients who are not users of this workspace. */
  externalRecipients: string[];
  skipIfEmpty: boolean;
  status: 'active' | 'paused';
  nextRunAt: string | null;
  lastRunAt: string | null;
  owner: { id: string; name: string };
  isOwner: boolean;
  description: string;
  createdAt: string;
}

export interface ReportDeliveryItem {
  id: string;
  status: 'SENT' | 'SKIPPED' | 'FAILED';
  trigger: 'schedule' | 'manual';
  dueAt: string;
  recipients: string[];
  rowCount: number | null;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface ScheduleTiming {
  frequency: ScheduleFrequency;
  hour: number;
  minute: number;
  dayOfWeek?: number | null;
  dayOfMonth?: number | null;
  timezone: string;
}

/**
 * The first slot strictly after `after`, on the schedule's own wall clock.
 * A slot that falls in a DST gap moves forward with the clock; a slot in an
 * overlap fires once (at the first occurrence).
 */
export function nextScheduleRun(timing: ScheduleTiming, after: Date = new Date()): Date {
  const local = new TZDate(after.getTime(), timing.timezone);
  for (let offset = 0; offset <= 62; offset += 1) {
    const day = new TZDate(local.getFullYear(), local.getMonth(), local.getDate() + offset, timing.hour, timing.minute, 0, 0, timing.timezone);
    if (day.getTime() <= after.getTime()) continue;
    if (timing.frequency === 'weekly' && day.getDay() !== (timing.dayOfWeek ?? 1)) continue;
    if (timing.frequency === 'monthly' && day.getDate() !== (timing.dayOfMonth ?? 1)) continue;
    return new Date(day.getTime());
  }
  // Unreachable for valid timings (every weekday and day 1–28 recur within 62 days).
  throw new Error('No schedule slot found in the next 62 days');
}

/** "Every Monday at 08:00 (Asia/Kolkata)" */
export function describeScheduleTiming(timing: ScheduleTiming): string {
  const time = `${String(timing.hour).padStart(2, '0')}:${String(timing.minute).padStart(2, '0')}`;
  const when =
    timing.frequency === 'daily'
      ? 'Every day'
      : timing.frequency === 'weekly'
        ? `Every ${WEEKDAY_LABELS[timing.dayOfWeek ?? 1]}`
        : `Monthly on day ${timing.dayOfMonth ?? 1}`;
  return `${when} at ${time} (${timing.timezone})`;
}

