import { z } from 'zod';

import {
  getMetric,
  metricDimensionSchema,
  metricFiltersSchema,
  metricPeriodSchema,
  type MetricCatalogueItem,
  type MetricDimension,
  type MetricRange,
  type MetricScope,
} from './metrics';
import { granularitySchema, type Granularity, type PeriodKey } from './time';

/**
 * Standard reports: fifteen fixed, declarative definitions over the metrics
 * layer. A report is a set of metric columns broken down by one dimension,
 * with a chart and totals; nothing here runs its own SQL, so every figure
 * agrees with dashboards and goals.
 */

export const REPORT_CATEGORIES = ['Recruiter performance', 'Pipeline', 'Clients & jobs', 'Revenue', 'Business development'] as const;
export type ReportCategory = (typeof REPORT_CATEGORIES)[number];

export interface ReportChart {
  type: 'bar' | 'trend' | 'funnel';
  /** Metrics plotted (same unit). */
  metrics: string[];
  granularity?: Granularity;
}

export interface StandardReportDefinition {
  key: string;
  name: string;
  description: string;
  category: ReportCategory;
  /** Table columns, in order. */
  columns: string[];
  /** Default row dimension; `allowedGroupBy` lists the alternatives. */
  groupBy: MetricDimension;
  allowedGroupBy: MetricDimension[];
  chart: ReportChart;
  defaultPeriod: PeriodKey;
  /**
   * Columns hidden from client-facing exports unless the caller opts in
   * (the client scorecard never shows rates or margin by default).
   */
  clientSafeExcludes?: string[];
}

function r(def: StandardReportDefinition): StandardReportDefinition {
  return def;
}

const PEOPLE: MetricDimension[] = ['user', 'team'];

export const STANDARD_REPORTS: readonly StandardReportDefinition[] = [
  // --- Recruiter performance ------------------------------------------------
  r({
    key: 'recruiter_activity',
    name: 'Recruiter activity',
    description: 'Calls, meetings, emails and outreach per recruiter.',
    category: 'Recruiter performance',
    columns: ['calls_logged', 'meetings_logged', 'emails_sent', 'candidates_contacted', 'tasks_completed'],
    groupBy: 'user',
    allowedGroupBy: PEOPLE,
    chart: { type: 'trend', metrics: ['calls_logged', 'meetings_logged', 'emails_sent'] },
    defaultPeriod: 'this_month',
  }),
  r({
    key: 'recruiter_scorecard',
    name: 'Recruiter scorecard',
    description: 'Submissions through to placements, with conversion, per recruiter.',
    category: 'Recruiter performance',
    columns: ['submissions', 'first_interviews', 'offers_extended', 'placements', 'submission_to_interview_rate', 'submission_to_placement_rate'],
    groupBy: 'user',
    allowedGroupBy: PEOPLE,
    chart: { type: 'bar', metrics: ['submissions', 'first_interviews', 'placements'] },
    defaultPeriod: 'this_quarter',
  }),
  r({
    key: 'placements_by_recruiter',
    name: 'Placements & fall-offs',
    description: 'Placements, starts and fall-offs per recruiter.',
    category: 'Recruiter performance',
    columns: ['placements', 'starts', 'fall_offs', 'time_to_hire'],
    groupBy: 'user',
    allowedGroupBy: [...PEOPLE, 'client', 'job_type'],
    chart: { type: 'trend', metrics: ['placements', 'starts', 'fall_offs'], granularity: 'month' },
    defaultPeriod: 'last_12_months',
  }),
  r({
    key: 'email_engagement',
    name: 'Email engagement',
    description: 'Emails sent and how recipients responded (tracked email only).',
    category: 'Recruiter performance',
    columns: ['emails_sent', 'tracked_emails_sent', 'email_open_rate', 'email_click_rate', 'email_bounce_rate', 'email_opt_outs'],
    groupBy: 'user',
    allowedGroupBy: PEOPLE,
    chart: { type: 'trend', metrics: ['emails_sent', 'emails_opened', 'emails_clicked'] },
    defaultPeriod: 'last_30_days',
  }),

  // --- Pipeline -------------------------------------------------------------
  r({
    key: 'submission_funnel',
    name: 'Submission funnel',
    description: 'How many submissions reach interview, offer and placement.',
    category: 'Pipeline',
    columns: ['submissions', 'submissions_interviewed', 'submissions_offered', 'submissions_placed', 'submission_to_placement_rate'],
    groupBy: 'client',
    allowedGroupBy: ['client', 'job', 'user', 'team', 'source', 'job_type'],
    chart: { type: 'funnel', metrics: ['submissions', 'submissions_interviewed', 'submissions_offered', 'submissions_placed'] },
    defaultPeriod: 'this_quarter',
  }),
  r({
    key: 'stage_conversion',
    name: 'Stage conversion',
    description: 'Conversion between each pipeline step, by job.',
    category: 'Pipeline',
    columns: ['submission_to_interview_rate', 'interview_to_offer_rate', 'offer_to_placement_rate', 'offer_acceptance_rate'],
    groupBy: 'job',
    allowedGroupBy: ['job', 'client', 'user', 'team', 'source', 'job_type'],
    chart: { type: 'bar', metrics: ['submission_to_interview_rate', 'interview_to_offer_rate', 'offer_to_placement_rate'] },
    defaultPeriod: 'this_quarter',
  }),
  r({
    key: 'source_effectiveness',
    name: 'Source effectiveness',
    description: 'Which candidate sources produce submissions and placements.',
    category: 'Pipeline',
    columns: ['applications_created', 'submissions', 'placements', 'submission_to_placement_rate'],
    groupBy: 'source',
    allowedGroupBy: ['source', 'job_type', 'client'],
    chart: { type: 'bar', metrics: ['applications_created', 'submissions', 'placements'] },
    defaultPeriod: 'last_12_months',
  }),
  r({
    key: 'time_to_metrics',
    name: 'Speed: time to submit, hire and fill',
    description: 'Average days from application to submission, to hire, and from job open to fill.',
    category: 'Pipeline',
    columns: ['time_to_submit', 'time_to_hire', 'time_to_fill'],
    groupBy: 'client',
    allowedGroupBy: ['client', 'job_type', 'user', 'team'],
    chart: { type: 'trend', metrics: ['time_to_submit', 'time_to_hire', 'time_to_fill'], granularity: 'month' },
    defaultPeriod: 'last_12_months',
  }),

  // --- Clients & jobs -------------------------------------------------------
  r({
    key: 'client_activity',
    name: 'Client activity',
    description: 'Jobs, submissions, interviews and placements per client.',
    category: 'Clients & jobs',
    columns: ['jobs_opened', 'submissions', 'interviews_scheduled', 'placements'],
    groupBy: 'client',
    allowedGroupBy: ['client', 'user', 'team'],
    chart: { type: 'bar', metrics: ['submissions', 'interviews_scheduled', 'placements'] },
    defaultPeriod: 'this_quarter',
  }),
  r({
    key: 'client_scorecard',
    name: 'Client scorecard',
    description: 'Service delivered to each client: speed, volume and outcomes. Shareable with the client.',
    category: 'Clients & jobs',
    columns: ['jobs_opened', 'jobs_filled', 'submissions', 'first_interviews', 'placements', 'time_to_fill', 'submission_to_interview_rate', 'placement_fees'],
    groupBy: 'client',
    allowedGroupBy: ['client'],
    chart: { type: 'bar', metrics: ['submissions', 'first_interviews', 'placements'] },
    defaultPeriod: 'this_quarter',
    clientSafeExcludes: ['placement_fees'],
  }),
  r({
    key: 'job_activity',
    name: 'Jobs opened & filled',
    description: 'Requisition throughput and how long jobs take to fill.',
    category: 'Clients & jobs',
    columns: ['jobs_opened', 'jobs_filled', 'time_to_fill', 'submissions'],
    groupBy: 'client',
    allowedGroupBy: ['client', 'user', 'team', 'job_type'],
    chart: { type: 'trend', metrics: ['jobs_opened', 'jobs_filled'], granularity: 'month' },
    defaultPeriod: 'last_12_months',
  }),

  // --- Revenue --------------------------------------------------------------
  r({
    key: 'revenue_by_client',
    name: 'Revenue by client',
    description: 'Placement fees, contract revenue and gross margin per client.',
    category: 'Revenue',
    columns: ['placement_fees', 'contract_revenue', 'total_revenue', 'gross_margin', 'gross_margin_percent'],
    groupBy: 'client',
    allowedGroupBy: ['client', 'job_type', 'user', 'team'],
    chart: { type: 'trend', metrics: ['placement_fees', 'contract_revenue'], granularity: 'month' },
    defaultPeriod: 'this_year',
  }),
  r({
    key: 'revenue_by_recruiter',
    name: 'Revenue & commission by recruiter',
    description: 'Revenue, margin and commission credit per recruiter.',
    category: 'Revenue',
    columns: ['total_revenue', 'gross_margin', 'commission_credit', 'avg_placement_fee'],
    groupBy: 'user',
    allowedGroupBy: PEOPLE,
    chart: { type: 'bar', metrics: ['total_revenue', 'gross_margin', 'commission_credit'] },
    defaultPeriod: 'this_year',
  }),
  r({
    key: 'contract_margin',
    name: 'Contractor margin',
    description: 'Active contractors, contract revenue and margin.',
    category: 'Revenue',
    columns: ['active_contractors', 'contract_revenue', 'contract_gross_margin'],
    groupBy: 'client',
    allowedGroupBy: ['client', 'user', 'team', 'job_type'],
    chart: { type: 'trend', metrics: ['contract_revenue', 'contract_gross_margin'], granularity: 'month' },
    defaultPeriod: 'this_year',
  }),

  // --- Business development -------------------------------------------------
  r({
    key: 'bd_pipeline',
    name: 'Business development',
    description: 'Deals created, won and lost, win rate and open pipeline per owner.',
    category: 'Business development',
    columns: ['deals_created', 'deals_won', 'deals_lost', 'deal_win_rate', 'deal_value_won', 'weighted_pipeline_value'],
    groupBy: 'user',
    allowedGroupBy: ['user', 'team', 'client'],
    chart: { type: 'trend', metrics: ['deals_created', 'deals_won', 'deals_lost'], granularity: 'month' },
    defaultPeriod: 'this_quarter',
  }),
];

export function getStandardReport(key: string): StandardReportDefinition | undefined {
  return STANDARD_REPORTS.find((report) => report.key === key);
}

/** Every metric a report reads (columns and chart). */
export function reportMetricIds(report: StandardReportDefinition): string[] {
  return [...new Set([...report.columns, ...report.chart.metrics])];
}

export const reportKeySchema = z.object({ key: z.string().trim().regex(/^[a-z_]{1,60}$/) });

export const reportRunSchema = metricPeriodSchema.merge(metricFiltersSchema).extend({
  groupBy: metricDimensionSchema.optional(),
  granularity: granularitySchema.optional(),
  /** Rows returned (largest first by the first column). */
  limit: z.coerce.number().int().min(1).max(500).default(100),
  /** Client-facing export: drop `clientSafeExcludes` columns. */
  clientSafe: z
    .union([z.boolean(), z.enum(['true', 'false'])])
    .transform((value) => value === true || value === 'true')
    .default(false),
});
export type ReportRunQuery = z.infer<typeof reportRunSchema>;
export type ReportRunInput = z.input<typeof reportRunSchema>;

export const REPORT_EXPORT_FORMATS = ['csv', 'xlsx', 'pdf'] as const;
export const reportExportFormatSchema = z.enum(REPORT_EXPORT_FORMATS);
export type ReportExportFormat = z.infer<typeof reportExportFormatSchema>;

export const reportExportSchema = reportRunSchema.extend({ format: reportExportFormatSchema });
export type ReportExportQuery = z.infer<typeof reportExportSchema>;

export interface ReportColumn {
  metricId: string;
  label: string;
  unit: MetricCatalogueItem['unit'];
  higherIsBetter: boolean;
  formula: string;
}

export interface ReportRow {
  key: string;
  label: string;
  values: (number | null)[];
}

export interface ReportResult {
  key: string;
  name: string;
  description: string;
  range: MetricRange;
  comparisonRange: MetricRange | null;
  timezone: string;
  currency: string;
  scope: MetricScope;
  groupBy: MetricDimension;
  columns: ReportColumn[];
  rows: ReportRow[];
  /** Report totals (not the sum of rows: ratios and distinct counts are recomputed). */
  totals: (number | null)[];
  comparisonTotals: (number | null)[] | null;
  chart: {
    type: ReportChart['type'];
    granularity: Granularity | null;
    metrics: string[];
    /** Trend: one point per bucket; bar: one per row; funnel: one per step. */
    points: { key: string; label: string; values: (number | null)[] }[];
  };
  /** Columns the caller could not see (missing `report:revenue`). */
  hiddenColumns: string[];
  generatedAt: string;
}

export interface StandardReportSummary {
  key: string;
  name: string;
  description: string;
  category: ReportCategory;
  /** False when every column needs revenue access the caller lacks. */
  available: boolean;
  /** Some columns will be hidden for this caller. */
  partial: boolean;
}

/** True when every metric referenced by the report is in the catalogue. */
export function assertReportCatalogue(): string[] {
  const problems: string[] = [];
  for (const report of STANDARD_REPORTS) {
    for (const id of reportMetricIds(report)) {
      const metric = getMetric(id);
      if (!metric) {
        problems.push(`${report.key}: unknown metric ${id}`);
        continue;
      }
    }
    for (const id of report.columns) {
      const metric = getMetric(id);
      if (metric && !metric.dimensions.includes(report.groupBy)) {
        problems.push(`${report.key}: ${id} cannot be grouped by ${report.groupBy}`);
      }
    }
    const units = new Set(report.chart.metrics.map((id) => getMetric(id)?.unit));
    if (units.size > 1) problems.push(`${report.key}: chart mixes units`);
    if (!report.allowedGroupBy.includes(report.groupBy)) problems.push(`${report.key}: default groupBy not allowed`);
  }
  return problems;
}
