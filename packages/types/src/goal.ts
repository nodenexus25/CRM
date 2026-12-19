import { z } from 'zod';

import { idSchema } from './common';
import { getMetric, type MetricDefinition, type MetricUnit } from './metrics';
import { elapsedFraction, resolvePeriod, type CalendarOptions, type DateRange } from './time';

/**
 * Goals & targets (Phase 4, Module 4).
 *
 * A goal is a target for one user or one team, on one goalable metric, over
 * one calendar period evaluated on the **workspace clock** (so a team and its
 * members share the same week). Progress is never stored — it is the metrics
 * layer's number for that metric, assignee and period.
 */

export const GOAL_PERIODS = ['week', 'month', 'quarter', 'year'] as const;
export const goalPeriodSchema = z.enum(GOAL_PERIODS);
export type GoalPeriod = z.infer<typeof goalPeriodSchema>;

export const GOAL_PERIOD_LABELS: Record<GoalPeriod, string> = {
  week: 'Weekly',
  month: 'Monthly',
  quarter: 'Quarterly',
  year: 'Yearly',
};

const PERIOD_KEY: Record<GoalPeriod, 'this_week' | 'this_month' | 'this_quarter' | 'this_year'> = {
  week: 'this_week',
  month: 'this_month',
  quarter: 'this_quarter',
  year: 'this_year',
};

/** The period of type `period` that contains `instant`. */
export function goalPeriodRange(period: GoalPeriod, instant: Date, calendar: CalendarOptions): DateRange {
  return resolvePeriod(PERIOD_KEY[period], { ...calendar, now: instant });
}

/** The period immediately after `range` (used by copy-forward). */
export function nextGoalPeriod(period: GoalPeriod, range: DateRange, calendar: CalendarOptions): DateRange {
  return goalPeriodRange(period, range.end, calendar);
}

/** The period immediately before `range`. */
export function previousGoalPeriod(period: GoalPeriod, range: DateRange, calendar: CalendarOptions): DateRange {
  return goalPeriodRange(period, new Date(range.start.getTime() - 1), calendar);
}

/** Metrics a goal may target: additive, and where more is better. */
export function isGoalMetric(metric: MetricDefinition | undefined): metric is MetricDefinition {
  return Boolean(metric && metric.goalable && metric.higherIsBetter && metric.dimensions.includes('user'));
}

// -----------------------------------------------------------------------------
// Pace
// -----------------------------------------------------------------------------

export const GOAL_STATUSES = ['not_started', 'on_track', 'at_risk', 'behind', 'achieved', 'missed'] as const;
export type GoalStatus = (typeof GOAL_STATUSES)[number];

export const GOAL_STATUS_LABELS: Record<GoalStatus, string> = {
  not_started: 'Not started',
  on_track: 'On track',
  at_risk: 'At risk',
  behind: 'Behind',
  achieved: 'Achieved',
  missed: 'Missed',
};

/** At or above this share of expected-to-date is on track. */
export const GOAL_ON_TRACK_RATIO = 1;
/** At or above this share (and below on track) is at risk; below it, behind. */
export const GOAL_AT_RISK_RATIO = 0.75;
/** At-risk warnings go out once this share of the period has elapsed. */
export const GOAL_AT_RISK_NOTIFY_AFTER = 0.5;

export interface GoalPace {
  /** Target × elapsed share of the period. */
  expected: number;
  /** Actual ÷ target (0–∞). */
  attainment: number;
  /** Actual ÷ expected; `null` before the period starts. */
  paceRatio: number | null;
  /** Elapsed share of the period, 0–1. */
  elapsed: number;
  status: GoalStatus;
}

/**
 * Pace against a linear expectation: by the halfway point a goal of 10 is
 * expected to be at 5. `on_track` ≥ 100 % of expected-to-date, `at_risk`
 * ≥ 75 %, otherwise `behind`. Hitting the target is `achieved` at any time;
 * a finished period below target is `missed`.
 */
export function goalPace(input: { target: number; actual: number; range: DateRange; now?: Date }): GoalPace {
  const now = input.now ?? new Date();
  const target = input.target;
  const actual = input.actual;
  const elapsed = elapsedFraction(input.range, now);
  const expected = target * elapsed;
  const attainment = target > 0 ? actual / target : 0;

  if (now.getTime() < input.range.start.getTime()) {
    return { expected: 0, attainment, paceRatio: null, elapsed: 0, status: actual >= target ? 'achieved' : 'not_started' };
  }
  if (actual >= target) return { expected, attainment, paceRatio: expected > 0 ? actual / expected : null, elapsed, status: 'achieved' };
  if (now.getTime() >= input.range.end.getTime()) {
    return { expected: target, attainment, paceRatio: attainment, elapsed: 1, status: 'missed' };
  }
  const paceRatio = expected > 0 ? actual / expected : 1;
  const status: GoalStatus =
    paceRatio >= GOAL_ON_TRACK_RATIO ? 'on_track' : paceRatio >= GOAL_AT_RISK_RATIO ? 'at_risk' : 'behind';
  return { expected, attainment, paceRatio, elapsed, status };
}

// -----------------------------------------------------------------------------
// API contracts
// -----------------------------------------------------------------------------

/** `YYYY-MM-DD`, a calendar day on the workspace clock. */
export const goalDateSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, 'Use YYYY-MM-DD');

const goalMetricIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .refine((id) => isGoalMetric(getMetric(id)), { message: 'Goals can only target a countable or summable metric where more is better' });

/** In the metric's own unit: a count, or minor currency units (cents) for money. */
const targetSchema = z.coerce.number().positive().max(1e13);

export const createGoalSchema = z
  .object({
    metricId: goalMetricIdSchema,
    period: goalPeriodSchema,
    /** Any day inside the period; defaults to today. */
    date: goalDateSchema.optional(),
    target: targetSchema,
    userId: idSchema.optional(),
    teamId: idSchema.optional(),
  })
  .refine((value) => Boolean(value.userId) !== Boolean(value.teamId), {
    message: 'Assign the goal to exactly one user or one team',
    path: ['userId'],
  });
export type CreateGoalRequest = z.infer<typeof createGoalSchema>;

export const bulkGoalSchema = z
  .object({
    metricId: goalMetricIdSchema,
    period: goalPeriodSchema,
    date: goalDateSchema.optional(),
    target: targetSchema,
    /** Every active user holding this role. */
    roleId: idSchema.optional(),
    /** Every member of this team (one goal each, not a team goal). */
    teamId: idSchema.optional(),
    userIds: z.array(idSchema).max(500).optional(),
    /** Replace the target of goals that already exist; otherwise they are skipped. */
    overwrite: z.boolean().default(false),
  })
  .refine((value) => Boolean(value.roleId || value.teamId || value.userIds?.length), {
    message: 'Pick a role, a team or at least one user',
    path: ['roleId'],
  });
export type BulkGoalRequest = z.infer<typeof bulkGoalSchema>;
export type BulkGoalInput = z.input<typeof bulkGoalSchema>;

export const updateGoalSchema = z.object({ target: targetSchema });
export type UpdateGoalRequest = z.infer<typeof updateGoalSchema>;

export const copyGoalsForwardSchema = z.object({
  period: goalPeriodSchema,
  /** Any day inside the source period; its goals are copied into the next one. */
  date: goalDateSchema,
  overwrite: z.boolean().default(false),
});
export type CopyGoalsForwardRequest = z.infer<typeof copyGoalsForwardSchema>;
export type CopyGoalsForwardInput = z.input<typeof copyGoalsForwardSchema>;

const booleanParam = z
  .union([z.boolean(), z.enum(['true', 'false'])])
  .transform((value) => value === true || value === 'true');

export const goalListQuerySchema = z.object({
  /** Only goals of this period type. */
  period: goalPeriodSchema.optional(),
  /** Goals whose period contains this day (workspace clock); defaults to today. */
  date: goalDateSchema.optional(),
  userId: idSchema.optional(),
  teamId: idSchema.optional(),
  metricId: z.string().trim().max(60).optional(),
  /** Only the caller's own goals and those of teams they belong to. */
  mine: booleanParam.default(false),
});
export type GoalListQuery = z.infer<typeof goalListQuerySchema>;
export type GoalListInput = z.input<typeof goalListQuerySchema>;

export const goalIdSchema = z.object({ id: idSchema });

export interface GoalAssignee {
  type: 'user' | 'team';
  id: string;
  name: string;
}

export interface GoalItem {
  id: string;
  metricId: string;
  metricLabel: string;
  unit: MetricUnit;
  period: GoalPeriod;
  periodStart: string;
  periodEnd: string;
  periodLabel: string;
  assignee: GoalAssignee;
  target: number;
  actual: number;
  expected: number;
  attainment: number;
  paceRatio: number | null;
  elapsed: number;
  status: GoalStatus;
  createdAt: string;
  updatedAt: string;
}

export interface GoalListResponse {
  items: GoalItem[];
  timezone: string;
  currency: string;
  /** The day the list was evaluated for (`YYYY-MM-DD`). */
  date: string;
  /** Goals hidden because their metric needs revenue access. */
  hiddenCount: number;
}

export interface GoalBulkResult {
  created: number;
  updated: number;
  skipped: number;
}

export interface GoalMetricOption {
  id: string;
  label: string;
  unit: MetricUnit;
  group: string;
  sensitive: boolean;
  teamGoals: boolean;
}
