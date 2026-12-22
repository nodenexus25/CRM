import type { ReportSchedule } from '@prisma/client';
import {
  storedReportParamsSchema,
  type ScheduleFrequency,
  type ScheduleTiming,
  type StoredReportParams,
} from '@talentflow/types';

export function timingOf(row: Pick<ReportSchedule, 'frequency' | 'hour' | 'minute' | 'dayOfWeek' | 'dayOfMonth' | 'timezone'>): ScheduleTiming {
  return {
    frequency: row.frequency as ScheduleFrequency,
    hour: row.hour,
    minute: row.minute,
    dayOfWeek: row.dayOfWeek,
    dayOfMonth: row.dayOfMonth,
    timezone: row.timezone,
  };
}

export function storedParams(value: unknown): StoredReportParams {
  const parsed = storedReportParamsSchema.safeParse(value ?? {});
  return parsed.success ? parsed.data : storedReportParamsSchema.parse({});
}
