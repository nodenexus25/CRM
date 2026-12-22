import { z } from 'zod';

import { idSchema } from './common';
import { metricDimensionSchema, metricIdSchema, metricScopeSchema, type MetricScope } from './metrics';
import { comparisonKeySchema, granularitySchema, periodKeySchema } from './time';

/**
 * Dashboards are grids of widgets, and each widget is one metrics query. Four
 * **system** dashboards ship in code (below) and cannot be edited, only
 * duplicated. **Custom** dashboards are stored per workspace and laid out with
 * a 12-column grid.
 */

export const WIDGET_TYPES = ['kpi', 'trend', 'bar', 'funnel', 'leaderboard', 'donut', 'table', 'list'] as const;
export const widgetTypeSchema = z.enum(WIDGET_TYPES);
export type WidgetType = z.infer<typeof widgetTypeSchema>;

export const WIDGET_TYPE_LABELS: Record<WidgetType, string> = {
  kpi: 'KPI tile',
  trend: 'Trend line',
  bar: 'Bar chart',
  funnel: 'Funnel',
  leaderboard: 'Leaderboard',
  donut: 'Donut',
  table: 'Table',
  list: 'Record list',
};

/** How many metrics each widget type takes. */
export const WIDGET_METRIC_LIMITS: Record<WidgetType, { min: number; max: number }> = {
  kpi: { min: 1, max: 1 },
  trend: { min: 1, max: 4 },
  bar: { min: 1, max: 4 },
  funnel: { min: 2, max: 6 },
  leaderboard: { min: 1, max: 1 },
  donut: { min: 1, max: 1 },
  table: { min: 1, max: 6 },
  list: { min: 0, max: 1 },
};

/** `records` lists a metric's drill-down rows; `my_day` is the caller's task panel. */
export const LIST_SOURCES = ['records', 'my_day'] as const;
export const listSourceSchema = z.enum(LIST_SOURCES);
export type ListSource = z.infer<typeof listSourceSchema>;

export const GRID_COLUMNS = 12;

export const widgetLayoutSchema = z.object({
  x: z.number().int().min(0).max(GRID_COLUMNS - 1),
  y: z.number().int().min(0).max(500),
  w: z.number().int().min(1).max(GRID_COLUMNS),
  h: z.number().int().min(1).max(12),
});
export type WidgetLayout = z.infer<typeof widgetLayoutSchema>;

export const widgetSchema = z
  .object({
    id: z.string().trim().regex(/^[A-Za-z0-9_-]{1,40}$/, 'Use letters, digits, - and _'),
    type: widgetTypeSchema,
    title: z.string().trim().min(1).max(80),
    metrics: z.array(metricIdSchema).max(6).default([]),
    groupBy: metricDimensionSchema.optional(),
    granularity: granularitySchema.optional(),
    /** Overrides the dashboard period for this widget only. */
    period: periodKeySchema.exclude(['custom']).optional(),
    compare: comparisonKeySchema.optional(),
    limit: z.number().int().min(1).max(50).optional(),
    listSource: listSourceSchema.optional(),
    layout: widgetLayoutSchema,
  })
  .superRefine((widget, ctx) => {
    const limits = WIDGET_METRIC_LIMITS[widget.type];
    const needsMetric = widget.type !== 'list' || (widget.listSource ?? 'records') === 'records';
    const min = needsMetric ? Math.max(1, limits.min) : 0;
    if (widget.metrics.length < min || widget.metrics.length > limits.max) {
      ctx.addIssue({
        code: 'custom',
        path: ['metrics'],
        message:
          min === limits.max
            ? `A ${WIDGET_TYPE_LABELS[widget.type].toLowerCase()} shows exactly ${min} metric${min === 1 ? '' : 's'}`
            : `A ${WIDGET_TYPE_LABELS[widget.type].toLowerCase()} shows ${min}–${limits.max} metrics`,
      });
    }
    if ((widget.type === 'leaderboard' || widget.type === 'donut' || widget.type === 'table') && !widget.groupBy) {
      ctx.addIssue({ code: 'custom', path: ['groupBy'], message: 'Pick what to break this down by' });
    }
    if (widget.layout.x + widget.layout.w > GRID_COLUMNS) {
      ctx.addIssue({ code: 'custom', path: ['layout'], message: 'The widget runs off the right edge of the grid' });
    }
  });
export type Widget = z.infer<typeof widgetSchema>;
export type WidgetInput = z.input<typeof widgetSchema>;

/** Filters the whole dashboard shares; viewers can change them without saving. */
export const dashboardFiltersSchema = z.object({
  period: periodKeySchema.exclude(['custom']).default('this_month'),
  compare: comparisonKeySchema.default('previous_period'),
  scope: metricScopeSchema.optional(),
});
export type DashboardFilters = z.infer<typeof dashboardFiltersSchema>;

const widgetsSchema = z
  .array(widgetSchema)
  .max(30, 'A dashboard holds at most 30 widgets')
  .superRefine((widgets, ctx) => {
    const seen = new Set<string>();
    widgets.forEach((widget, index) => {
      if (seen.has(widget.id)) ctx.addIssue({ code: 'custom', path: [index, 'id'], message: 'Widget ids must be unique' });
      seen.add(widget.id);
    });
  });

export const createDashboardSchema = z.object({
  name: z.string().trim().min(1, 'Give the dashboard a name').max(80),
  description: z.string().trim().max(400).nullable().optional(),
  widgets: widgetsSchema.default([]),
  filters: dashboardFiltersSchema.default({ period: 'this_month', compare: 'previous_period' }),
});
export type CreateDashboardRequest = z.input<typeof createDashboardSchema>;
export type CreateDashboardInput = z.infer<typeof createDashboardSchema>;

export const updateDashboardSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  description: z.string().trim().max(400).nullable().optional(),
  widgets: widgetsSchema.optional(),
  filters: dashboardFiltersSchema.optional(),
});
export type UpdateDashboardRequest = z.input<typeof updateDashboardSchema>;

export const DASHBOARD_VISIBILITIES = ['private', 'shared'] as const;
export const dashboardVisibilitySchema = z.enum(DASHBOARD_VISIBILITIES);
export type DashboardVisibility = z.infer<typeof dashboardVisibilitySchema>;

export const publishDashboardSchema = z.object({
  visibility: dashboardVisibilitySchema,
  roleIds: z.array(idSchema).max(50).default([]),
  teamIds: z.array(idSchema).max(100).default([]),
});
export type PublishDashboardRequest = z.input<typeof publishDashboardSchema>;

/** Makes a dashboard (custom or system) the home dashboard for a set of roles. */
export const setRoleDefaultsSchema = z.object({
  roleIds: z.array(idSchema).max(50),
});
export type SetRoleDefaultsRequest = z.infer<typeof setRoleDefaultsSchema>;

export const dashboardIdSchema = z.object({ id: z.string().trim().min(1).max(64) });

export interface DashboardSummary {
  id: string;
  name: string;
  description: string | null;
  /** System dashboards are defined in code; their id is `system:<key>`. */
  system: boolean;
  owner: { id: string; fullName: string } | null;
  visibility: DashboardVisibility;
  publishedToRoles: string[];
  publishedToTeams: string[];
  /** Role ids this dashboard is the home dashboard for. */
  defaultForRoles: string[];
  canEdit: boolean;
  updatedAt: string | null;
}

export interface DashboardDetail extends DashboardSummary {
  widgets: Widget[];
  filters: DashboardFilters;
}

// ---------------------------------------------------------------------------
// System dashboards
// ---------------------------------------------------------------------------

export const SYSTEM_DASHBOARD_KEYS = ['recruiter', 'recruiter_manager', 'account_manager', 'executive'] as const;
export type SystemDashboardKey = (typeof SYSTEM_DASHBOARD_KEYS)[number];

export interface SystemDashboardDefinition {
  key: SystemDashboardKey;
  name: string;
  description: string;
  filters: DashboardFilters;
  widgets: Widget[];
}

function w(
  id: string,
  type: WidgetType,
  title: string,
  metrics: string[],
  layout: [number, number, number, number],
  extra: Partial<Pick<Widget, 'groupBy' | 'granularity' | 'period' | 'compare' | 'limit' | 'listSource'>> = {},
): Widget {
  const [x, y, width, h] = layout;
  return { id, type, title, metrics, layout: { x, y, w: width, h }, ...extra };
}

const FUNNEL = ['submissions', 'submissions_interviewed', 'submissions_offered', 'submissions_placed'];

export const SYSTEM_DASHBOARDS: readonly SystemDashboardDefinition[] = [
  {
    key: 'recruiter',
    name: 'Recruiter',
    description: 'Your day, your activity and your pipeline.',
    filters: { period: 'this_week', compare: 'previous_period', scope: 'own' },
    widgets: [
      w('my-day', 'list', 'My day', [], [0, 0, 12, 4], { listSource: 'my_day' }),
      w('calls', 'kpi', 'Calls', ['calls_logged'], [0, 4, 3, 2]),
      w('submissions', 'kpi', 'Submissions', ['submissions'], [3, 4, 3, 2]),
      w('interviews', 'kpi', 'Interviews scheduled', ['interviews_scheduled'], [6, 4, 3, 2]),
      w('placements', 'kpi', 'Placements', ['placements'], [9, 4, 3, 2]),
      w('activity-trend', 'trend', 'Activity', ['calls_logged', 'emails_sent', 'submissions'], [0, 6, 8, 4], { granularity: 'day' }),
      w('funnel', 'funnel', 'My submission funnel', FUNNEL, [8, 6, 4, 4], { period: 'this_quarter' }),
      w('recent-submissions', 'list', 'Latest submissions', ['submissions'], [0, 10, 12, 4], { limit: 8 }),
    ],
  },
  {
    key: 'recruiter_manager',
    name: 'Recruiter manager',
    description: 'Team output, conversion and who is ahead.',
    filters: { period: 'this_month', compare: 'previous_period', scope: 'team' },
    widgets: [
      w('submissions', 'kpi', 'Submissions', ['submissions'], [0, 0, 3, 2]),
      w('interviews', 'kpi', 'First interviews', ['first_interviews'], [3, 0, 3, 2]),
      w('offers', 'kpi', 'Offers accepted', ['offers_accepted'], [6, 0, 3, 2]),
      w('placements', 'kpi', 'Placements', ['placements'], [9, 0, 3, 2]),
      w('leaderboard', 'leaderboard', 'Submissions by recruiter', ['submissions'], [0, 2, 4, 5], { groupBy: 'user', limit: 10 }),
      w('funnel', 'funnel', 'Team funnel', FUNNEL, [4, 2, 4, 5]),
      w('time-to-submit', 'kpi', 'Avg days to submit', ['time_to_submit'], [8, 2, 4, 2]),
      w('sub-interview', 'kpi', 'Submission → interview', ['submission_to_interview_rate'], [8, 4, 4, 3]),
      w('trend', 'trend', 'Weekly output', ['submissions', 'interviews_scheduled', 'placements'], [0, 7, 8, 4], { granularity: 'week', period: 'last_90_days' }),
      w('table', 'table', 'Recruiter scorecard', ['calls_logged', 'submissions', 'first_interviews', 'placements'], [8, 7, 4, 4], { groupBy: 'user', limit: 10 }),
    ],
  },
  {
    key: 'account_manager',
    name: 'Account manager',
    description: 'Clients, jobs and new business.',
    filters: { period: 'this_quarter', compare: 'previous_period', scope: 'team' },
    widgets: [
      w('open-jobs', 'kpi', 'Open jobs', ['open_jobs'], [0, 0, 3, 2]),
      w('jobs-opened', 'kpi', 'Jobs opened', ['jobs_opened'], [3, 0, 3, 2]),
      w('deals-won', 'kpi', 'Deals won', ['deals_won'], [6, 0, 3, 2]),
      w('win-rate', 'kpi', 'Win rate', ['deal_win_rate'], [9, 0, 3, 2]),
      w('client-submissions', 'bar', 'Submissions by client', ['submissions'], [0, 2, 6, 5], { groupBy: 'client', limit: 10 }),
      w('client-placements', 'donut', 'Placements by client', ['placements'], [6, 2, 6, 5], { groupBy: 'client', limit: 8 }),
      w('deals-trend', 'trend', 'New business', ['deals_created', 'deals_won'], [0, 7, 8, 4], { granularity: 'month', period: 'last_12_months' }),
      w('time-to-fill', 'kpi', 'Avg days to fill', ['time_to_fill'], [8, 7, 4, 2]),
      w('weighted', 'kpi', 'Weighted pipeline', ['weighted_pipeline_value'], [8, 9, 4, 2]),
    ],
  },
  {
    key: 'executive',
    name: 'Executive',
    description: 'Company revenue, margin and throughput.',
    filters: { period: 'this_quarter', compare: 'same_period_last_year', scope: 'tenant' },
    widgets: [
      w('revenue', 'kpi', 'Revenue', ['total_revenue'], [0, 0, 3, 2]),
      w('margin', 'kpi', 'Gross margin', ['gross_margin'], [3, 0, 3, 2]),
      w('margin-pct', 'kpi', 'Gross margin %', ['gross_margin_percent'], [6, 0, 3, 2]),
      w('placements', 'kpi', 'Placements', ['placements'], [9, 0, 3, 2]),
      w('revenue-trend', 'trend', 'Revenue by month', ['placement_fees', 'contract_revenue'], [0, 2, 8, 5], { granularity: 'month', period: 'last_12_months' }),
      w('contractors', 'kpi', 'Active contractors', ['active_contractors'], [8, 2, 4, 2]),
      w('open-jobs', 'kpi', 'Open jobs', ['open_jobs'], [8, 4, 4, 3]),
      w('by-client', 'bar', 'Revenue by client', ['total_revenue'], [0, 7, 6, 5], { groupBy: 'client', limit: 10 }),
      w('by-source', 'donut', 'Placements by source', ['placements'], [6, 7, 6, 5], { groupBy: 'source', limit: 8 }),
      w('funnel', 'funnel', 'Company funnel', FUNNEL, [0, 12, 6, 4]),
      w('fall-offs', 'kpi', 'Fall-offs', ['fall_offs'], [6, 12, 3, 2]),
      w('time-to-hire', 'kpi', 'Avg days to hire', ['time_to_hire'], [9, 12, 3, 2]),
    ],
  },
];

export function systemDashboardId(key: SystemDashboardKey): string {
  return `system:${key}`;
}

export function getSystemDashboard(id: string): SystemDashboardDefinition | undefined {
  return SYSTEM_DASHBOARDS.find((dashboard) => systemDashboardId(dashboard.key) === id);
}

/**
 * The system dashboard a role lands on when no custom default is set. Custom
 * roles fall back on the widest report scope they hold.
 */
export function defaultSystemDashboard(roleKeys: readonly string[], widestScope: MetricScope | null): SystemDashboardKey {
  if (roleKeys.includes('TENANT_ADMIN')) return 'executive';
  if (roleKeys.includes('RECRUITER_MANAGER')) return 'recruiter_manager';
  if (roleKeys.includes('ACCOUNT_MANAGER')) return 'account_manager';
  if (roleKeys.includes('RECRUITER')) return 'recruiter';
  if (widestScope === 'tenant') return 'executive';
  if (widestScope === 'team') return 'recruiter_manager';
  return 'recruiter';
}
