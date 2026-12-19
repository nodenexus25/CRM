import { z } from 'zod';

import { idSchema } from './common';
import { comparisonKeySchema, granularitySchema, periodKeySchema, type Granularity } from './time';

/**
 * The metrics catalogue — every KPI shown anywhere (dashboard widget, standard
 * report, goal, custom report, export, scheduled email) is defined exactly once
 * here. The API's fact registry implements one SQL fact source per id; the web
 * app renders labels, units and descriptions from the same objects.
 *
 * Kinds:
 *  - `count`    additive: Σ count
 *  - `sum`      additive: Σ value (money in the reporting currency's minor unit)
 *  - `average`  additive pair: Σ value ÷ Σ count
 *  - `ratio`    numerator metric ÷ denominator metric (both additive)
 *  - `distinct` distinct records — live only, not additive across days
 *  - `snapshot` state at the end of the period — live only
 */

export const METRIC_KINDS = ['count', 'sum', 'average', 'ratio', 'distinct', 'snapshot'] as const;
export type MetricKind = (typeof METRIC_KINDS)[number];

export const METRIC_UNITS = ['count', 'money', 'days', 'percent'] as const;
export type MetricUnit = (typeof METRIC_UNITS)[number];

export const METRIC_DIMENSIONS = ['user', 'team', 'client', 'job', 'source', 'job_type'] as const;
export const metricDimensionSchema = z.enum(METRIC_DIMENSIONS);
export type MetricDimension = z.infer<typeof metricDimensionSchema>;

export const METRIC_DIMENSION_LABELS: Record<MetricDimension, string> = {
  user: 'User',
  team: 'Team',
  client: 'Client',
  job: 'Job',
  source: 'Source',
  job_type: 'Job type',
};

export const METRIC_ENTITIES = [
  'activity',
  'application',
  'candidate',
  'deal',
  'email',
  'interview',
  'job',
  'offer',
  'opt_out',
  'placement',
  'stage_change',
  'task',
] as const;
export type MetricEntity = (typeof METRIC_ENTITIES)[number];

export const METRIC_GROUPS = ['Activity', 'Pipeline', 'Jobs', 'Revenue', 'Business development'] as const;
export type MetricGroup = (typeof METRIC_GROUPS)[number];

export interface MetricDefinition {
  id: string;
  label: string;
  description: string;
  /** Human-readable formula, shown in tooltips and `METRICS.md`. */
  formula: string;
  group: MetricGroup;
  kind: MetricKind;
  unit: MetricUnit;
  /** The record a drill-down row represents. */
  entity: MetricEntity;
  /** The date the fact is bucketed on. */
  dateField: string;
  /** The one user field scope and "by user" breakdowns apply to. */
  attribution: string;
  dimensions: readonly MetricDimension[];
  /** Money, margin and commission metrics also need `report:revenue`. */
  sensitive: boolean;
  /** Ratios only. */
  numerator?: string;
  denominator?: string;
  /** Whether a higher value is good (drives the colour of a change badge). */
  higherIsBetter: boolean;
  /** Goals can only target countable/summable metrics. */
  goalable: boolean;
}

const APP_DIMS = ['user', 'team', 'client', 'job', 'source', 'job_type'] as const;
const JOB_DIMS = ['user', 'team', 'client', 'job', 'job_type'] as const;
const USER_DIMS = ['user', 'team'] as const;
const ACTIVITY_DIMS = ['user', 'team', 'client', 'job'] as const;
const DEAL_DIMS = ['user', 'team', 'client'] as const;

type Def = Omit<MetricDefinition, 'goalable' | 'higherIsBetter' | 'sensitive'> &
  Partial<Pick<MetricDefinition, 'goalable' | 'higherIsBetter' | 'sensitive'>>;

function define(def: Def): MetricDefinition {
  const additive = def.kind === 'count' || def.kind === 'sum';
  return {
    ...def,
    sensitive: def.sensitive ?? def.unit === 'money',
    higherIsBetter: def.higherIsBetter ?? true,
    goalable: def.goalable ?? additive,
  };
}

export const METRICS: readonly MetricDefinition[] = [
  // --- Activity ------------------------------------------------------------
  define({ id: 'calls_logged', label: 'Calls logged', description: 'Calls logged on any record.', formula: 'count(activities where type = CALL)', group: 'Activity', kind: 'count', unit: 'count', entity: 'activity', dateField: 'occurredAt', attribution: 'createdById', dimensions: ACTIVITY_DIMS }),
  define({ id: 'meetings_logged', label: 'Meetings logged', description: 'Meetings logged on any record.', formula: 'count(activities where type = MEETING)', group: 'Activity', kind: 'count', unit: 'count', entity: 'activity', dateField: 'occurredAt', attribution: 'createdById', dimensions: ACTIVITY_DIMS }),
  define({ id: 'notes_logged', label: 'Notes logged', description: 'Note activities logged.', formula: 'count(activities where type = NOTE)', group: 'Activity', kind: 'count', unit: 'count', entity: 'activity', dateField: 'occurredAt', attribution: 'createdById', dimensions: ACTIVITY_DIMS }),
  define({ id: 'candidates_contacted', label: 'Candidates contacted', description: 'Distinct candidates with a call, email, meeting, SMS or LinkedIn touch.', formula: 'count(distinct candidateId of outreach activities)', group: 'Activity', kind: 'distinct', unit: 'count', entity: 'candidate', dateField: 'occurredAt', attribution: 'createdById', dimensions: ACTIVITY_DIMS }),
  define({ id: 'tasks_completed', label: 'Tasks completed', description: 'Tasks marked complete.', formula: 'count(tasks where completedAt in period)', group: 'Activity', kind: 'count', unit: 'count', entity: 'task', dateField: 'completedAt', attribution: 'assigneeId', dimensions: USER_DIMS }),
  define({ id: 'tasks_overdue', label: 'Overdue tasks', description: 'Open tasks past their due date at the end of the period.', formula: 'count(open tasks where dueAt < period end)', group: 'Activity', kind: 'snapshot', unit: 'count', entity: 'task', dateField: 'dueAt', attribution: 'assigneeId', dimensions: USER_DIMS, higherIsBetter: false }),
  define({ id: 'emails_sent', label: 'Emails sent', description: 'Outbound emails handed to the mail server.', formula: 'count(email messages where sentAt in period)', group: 'Activity', kind: 'count', unit: 'count', entity: 'email', dateField: 'sentAt', attribution: 'createdById', dimensions: ACTIVITY_DIMS }),
  define({ id: 'tracked_emails_sent', label: 'Tracked emails sent', description: 'Emails sent with open and click tracking on.', formula: 'count(sent email messages with a tracking token)', group: 'Activity', kind: 'count', unit: 'count', entity: 'email', dateField: 'sentAt', attribution: 'createdById', dimensions: ACTIVITY_DIMS, goalable: false }),
  define({ id: 'emails_opened', label: 'Emails opened', description: 'Tracked emails sent in the period that were opened (at any time).', formula: 'count(tracked emails sent in period with openedAt)', group: 'Activity', kind: 'count', unit: 'count', entity: 'email', dateField: 'sentAt', attribution: 'createdById', dimensions: ACTIVITY_DIMS }),
  define({ id: 'emails_clicked', label: 'Emails clicked', description: 'Tracked emails sent in the period with at least one link click.', formula: 'count(tracked emails sent in period with clickedAt)', group: 'Activity', kind: 'count', unit: 'count', entity: 'email', dateField: 'sentAt', attribution: 'createdById', dimensions: ACTIVITY_DIMS }),
  define({ id: 'emails_bounced', label: 'Emails bounced', description: 'Emails sent in the period that bounced.', formula: 'count(emails sent in period with bouncedAt)', group: 'Activity', kind: 'count', unit: 'count', entity: 'email', dateField: 'sentAt', attribution: 'createdById', dimensions: ACTIVITY_DIMS, higherIsBetter: false, goalable: false }),
  define({ id: 'email_open_rate', label: 'Email open rate', description: 'Share of tracked emails that were opened.', formula: 'emails_opened ÷ tracked_emails_sent', group: 'Activity', kind: 'ratio', unit: 'percent', entity: 'email', dateField: 'sentAt', attribution: 'createdById', dimensions: ACTIVITY_DIMS, numerator: 'emails_opened', denominator: 'tracked_emails_sent' }),
  define({ id: 'email_click_rate', label: 'Email click rate', description: 'Share of tracked emails with a link click.', formula: 'emails_clicked ÷ tracked_emails_sent', group: 'Activity', kind: 'ratio', unit: 'percent', entity: 'email', dateField: 'sentAt', attribution: 'createdById', dimensions: ACTIVITY_DIMS, numerator: 'emails_clicked', denominator: 'tracked_emails_sent' }),
  define({ id: 'email_bounce_rate', label: 'Email bounce rate', description: 'Share of sent emails that bounced.', formula: 'emails_bounced ÷ emails_sent', group: 'Activity', kind: 'ratio', unit: 'percent', entity: 'email', dateField: 'sentAt', attribution: 'createdById', dimensions: ACTIVITY_DIMS, numerator: 'emails_bounced', denominator: 'emails_sent', higherIsBetter: false }),
  define({ id: 'email_opt_outs', label: 'Email opt-outs', description: 'Addresses that unsubscribed, hard-bounced or were suppressed.', formula: 'count(email opt-outs where createdAt in period)', group: 'Activity', kind: 'count', unit: 'count', entity: 'opt_out', dateField: 'createdAt', attribution: 'createdById', dimensions: USER_DIMS, higherIsBetter: false, goalable: false }),

  // --- Pipeline ------------------------------------------------------------
  define({ id: 'candidates_added', label: 'Candidates added', description: 'New candidate records.', formula: 'count(candidates where createdAt in period)', group: 'Pipeline', kind: 'count', unit: 'count', entity: 'candidate', dateField: 'createdAt', attribution: 'ownerId ?? createdById', dimensions: ['user', 'team', 'source'] }),
  define({ id: 'applications_created', label: 'Added to pipeline', description: 'Candidates added to a job pipeline.', formula: 'count(applications where createdAt in period)', group: 'Pipeline', kind: 'count', unit: 'count', entity: 'application', dateField: 'createdAt', attribution: 'ownerId ?? createdById', dimensions: APP_DIMS }),
  define({ id: 'submissions', label: 'Submissions', description: 'Candidates submitted to a client.', formula: 'count(applications where submittedAt in period)', group: 'Pipeline', kind: 'count', unit: 'count', entity: 'application', dateField: 'submittedAt', attribution: 'submittedById', dimensions: APP_DIMS }),
  define({ id: 'submissions_interviewed', label: 'Submissions interviewed', description: 'Submissions (by submission date) that reached at least one interview.', formula: 'count(submitted applications with ≥ 1 interview)', group: 'Pipeline', kind: 'count', unit: 'count', entity: 'application', dateField: 'submittedAt', attribution: 'submittedById', dimensions: APP_DIMS }),
  define({ id: 'submissions_offered', label: 'Submissions offered', description: 'Submissions (by submission date) that received an offer.', formula: 'count(submitted applications with a sent offer)', group: 'Pipeline', kind: 'count', unit: 'count', entity: 'application', dateField: 'submittedAt', attribution: 'submittedById', dimensions: APP_DIMS }),
  define({ id: 'submissions_placed', label: 'Submissions placed', description: 'Submissions (by submission date) that became placements.', formula: 'count(submitted applications with a placement)', group: 'Pipeline', kind: 'count', unit: 'count', entity: 'application', dateField: 'submittedAt', attribution: 'submittedById', dimensions: APP_DIMS }),
  define({ id: 'submission_to_interview_rate', label: 'Submission → interview', description: 'Share of submissions that reached an interview.', formula: 'submissions_interviewed ÷ submissions', group: 'Pipeline', kind: 'ratio', unit: 'percent', entity: 'application', dateField: 'submittedAt', attribution: 'submittedById', dimensions: APP_DIMS, numerator: 'submissions_interviewed', denominator: 'submissions' }),
  define({ id: 'interview_to_offer_rate', label: 'Interview → offer', description: 'Share of interviewed submissions that received an offer.', formula: 'submissions_offered ÷ submissions_interviewed', group: 'Pipeline', kind: 'ratio', unit: 'percent', entity: 'application', dateField: 'submittedAt', attribution: 'submittedById', dimensions: APP_DIMS, numerator: 'submissions_offered', denominator: 'submissions_interviewed' }),
  define({ id: 'offer_to_placement_rate', label: 'Offer → placement', description: 'Share of offered submissions that became placements.', formula: 'submissions_placed ÷ submissions_offered', group: 'Pipeline', kind: 'ratio', unit: 'percent', entity: 'application', dateField: 'submittedAt', attribution: 'submittedById', dimensions: APP_DIMS, numerator: 'submissions_placed', denominator: 'submissions_offered' }),
  define({ id: 'submission_to_placement_rate', label: 'Submission → placement', description: 'Share of submissions that became placements.', formula: 'submissions_placed ÷ submissions', group: 'Pipeline', kind: 'ratio', unit: 'percent', entity: 'application', dateField: 'submittedAt', attribution: 'submittedById', dimensions: APP_DIMS, numerator: 'submissions_placed', denominator: 'submissions' }),
  define({ id: 'interviews_scheduled', label: 'Interviews scheduled', description: 'Interviews booked (by booking date).', formula: 'count(interviews where createdAt in period)', group: 'Pipeline', kind: 'count', unit: 'count', entity: 'interview', dateField: 'createdAt', attribution: 'createdById', dimensions: APP_DIMS }),
  define({ id: 'first_interviews', label: 'First interviews', description: 'Round-one interviews booked.', formula: 'count(interviews where round = 1 and createdAt in period)', group: 'Pipeline', kind: 'count', unit: 'count', entity: 'interview', dateField: 'createdAt', attribution: 'createdById', dimensions: APP_DIMS }),
  define({ id: 'interviews_completed', label: 'Interviews completed', description: 'Interviews that took place (by interview date).', formula: 'count(interviews where status = COMPLETED and scheduledStart in period)', group: 'Pipeline', kind: 'count', unit: 'count', entity: 'interview', dateField: 'scheduledStart', attribution: 'createdById', dimensions: APP_DIMS }),
  define({ id: 'offers_extended', label: 'Offers extended', description: 'Offers sent to candidates.', formula: 'count(offers where sentAt in period)', group: 'Pipeline', kind: 'count', unit: 'count', entity: 'offer', dateField: 'sentAt', attribution: 'createdById', dimensions: APP_DIMS }),
  define({ id: 'offers_accepted', label: 'Offers accepted', description: 'Offers the candidate accepted.', formula: 'count(offers where status = ACCEPTED and respondedAt in period)', group: 'Pipeline', kind: 'count', unit: 'count', entity: 'offer', dateField: 'respondedAt', attribution: 'createdById', dimensions: APP_DIMS }),
  define({ id: 'offers_responded', label: 'Offers answered', description: 'Offers accepted or declined.', formula: 'count(offers where status in (ACCEPTED, DECLINED) and respondedAt in period)', group: 'Pipeline', kind: 'count', unit: 'count', entity: 'offer', dateField: 'respondedAt', attribution: 'createdById', dimensions: APP_DIMS, goalable: false }),
  define({ id: 'offer_acceptance_rate', label: 'Offer acceptance rate', description: 'Share of answered offers that were accepted.', formula: 'offers_accepted ÷ offers_responded', group: 'Pipeline', kind: 'ratio', unit: 'percent', entity: 'offer', dateField: 'respondedAt', attribution: 'createdById', dimensions: APP_DIMS, numerator: 'offers_accepted', denominator: 'offers_responded' }),
  define({ id: 'rejections', label: 'Rejections', description: 'Applications rejected.', formula: 'count(applications where rejectedAt in period)', group: 'Pipeline', kind: 'count', unit: 'count', entity: 'application', dateField: 'rejectedAt', attribution: 'ownerId ?? createdById', dimensions: APP_DIMS, higherIsBetter: false, goalable: false }),
  define({ id: 'stage_moves', label: 'Stage moves', description: 'Pipeline stage changes.', formula: 'count(stage history rows where createdAt in period)', group: 'Pipeline', kind: 'count', unit: 'count', entity: 'stage_change', dateField: 'createdAt', attribution: 'changedById', dimensions: APP_DIMS }),
  define({ id: 'placements', label: 'Placements', description: 'Placements made (by the date the placement was recorded).', formula: 'count(placements where createdAt in period)', group: 'Pipeline', kind: 'count', unit: 'count', entity: 'placement', dateField: 'createdAt', attribution: 'recruiterId', dimensions: APP_DIMS }),
  define({ id: 'starts', label: 'Starts', description: 'Placements starting work.', formula: 'count(placements where startDate in period)', group: 'Pipeline', kind: 'count', unit: 'count', entity: 'placement', dateField: 'startDate', attribution: 'recruiterId', dimensions: APP_DIMS }),
  define({ id: 'fall_offs', label: 'Fall-offs', description: 'Placements terminated inside their guarantee period (90 days when none is set).', formula: 'count(terminated placements where endDate − startDate ≤ guaranteeDays)', group: 'Pipeline', kind: 'count', unit: 'count', entity: 'placement', dateField: 'endDate', attribution: 'recruiterId', dimensions: APP_DIMS, higherIsBetter: false, goalable: false }),
  define({ id: 'active_contractors', label: 'Active contractors', description: 'Contract placements on assignment at the end of the period.', formula: 'count(contract placements where startDate ≤ t < endDate)', group: 'Pipeline', kind: 'snapshot', unit: 'count', entity: 'placement', dateField: 'startDate', attribution: 'recruiterId', dimensions: APP_DIMS }),
  define({ id: 'time_to_submit', label: 'Time to submit', description: 'Average days from adding a candidate to the pipeline to submitting them.', formula: 'avg(submittedAt − createdAt) in days', group: 'Pipeline', kind: 'average', unit: 'days', entity: 'application', dateField: 'submittedAt', attribution: 'submittedById', dimensions: APP_DIMS, higherIsBetter: false }),
  define({ id: 'time_to_hire', label: 'Time to hire', description: 'Average days from a candidate entering the pipeline to their placement.', formula: 'avg(placement.createdAt − application.appliedAt) in days', group: 'Pipeline', kind: 'average', unit: 'days', entity: 'placement', dateField: 'createdAt', attribution: 'recruiterId', dimensions: APP_DIMS, higherIsBetter: false }),

  // --- Jobs ----------------------------------------------------------------
  define({ id: 'jobs_opened', label: 'Jobs opened', description: 'Requisitions opened.', formula: 'count(jobs where openedAt ?? createdAt in period and status ≠ DRAFT)', group: 'Jobs', kind: 'count', unit: 'count', entity: 'job', dateField: 'openedAt', attribution: 'ownerId', dimensions: JOB_DIMS }),
  define({ id: 'jobs_filled', label: 'Jobs filled', description: 'Requisitions closed as filled.', formula: 'count(jobs where status = FILLED and closedAt in period)', group: 'Jobs', kind: 'count', unit: 'count', entity: 'job', dateField: 'closedAt', attribution: 'ownerId', dimensions: JOB_DIMS }),
  define({ id: 'open_jobs', label: 'Open jobs', description: 'Requisitions open at the end of the period.', formula: 'count(jobs opened ≤ t and not closed by t)', group: 'Jobs', kind: 'snapshot', unit: 'count', entity: 'job', dateField: 'openedAt', attribution: 'ownerId', dimensions: JOB_DIMS }),
  define({ id: 'time_to_fill', label: 'Time to fill', description: 'Average days from a job opening to a placement on it.', formula: 'avg(placement.createdAt − (job.openedAt ?? job.createdAt)) in days', group: 'Jobs', kind: 'average', unit: 'days', entity: 'placement', dateField: 'createdAt', attribution: 'recruiterId', dimensions: APP_DIMS, higherIsBetter: false }),

  // --- Revenue (sensitive) -------------------------------------------------
  define({ id: 'placement_fees', label: 'Placement fees', description: 'Direct-hire fees, booked on the start date, in the reporting currency.', formula: 'Σ feeCents × rate(start month)', group: 'Revenue', kind: 'sum', unit: 'money', entity: 'placement', dateField: 'startDate', attribution: 'recruiterId', dimensions: APP_DIMS }),
  define({ id: 'avg_placement_fee', label: 'Average placement fee', description: 'Mean direct-hire fee.', formula: 'Σ fees ÷ count(fee-bearing placements)', group: 'Revenue', kind: 'average', unit: 'money', entity: 'placement', dateField: 'startDate', attribution: 'recruiterId', dimensions: APP_DIMS }),
  define({ id: 'contract_revenue', label: 'Contract billings', description: 'Bill rate earned for each day a contractor is on assignment.', formula: 'Σ over active days of billRate × weekly factor ÷ 7', group: 'Revenue', kind: 'sum', unit: 'money', entity: 'placement', dateField: 'active day', attribution: 'recruiterId', dimensions: APP_DIMS }),
  define({ id: 'contract_gross_margin', label: 'Contract gross margin', description: 'Bill minus burdened pay for each day on assignment.', formula: 'Σ over active days of (bill − pay − pay × burden%) × weekly factor ÷ 7', group: 'Revenue', kind: 'sum', unit: 'money', entity: 'placement', dateField: 'active day', attribution: 'recruiterId', dimensions: APP_DIMS }),
  define({ id: 'total_revenue', label: 'Revenue', description: 'Placement fees plus contract billings.', formula: 'placement_fees + contract_revenue', group: 'Revenue', kind: 'sum', unit: 'money', entity: 'placement', dateField: 'startDate / active day', attribution: 'recruiterId', dimensions: APP_DIMS }),
  define({ id: 'gross_margin', label: 'Gross margin', description: 'Placement fees plus contract gross margin.', formula: 'placement_fees + contract_gross_margin', group: 'Revenue', kind: 'sum', unit: 'money', entity: 'placement', dateField: 'startDate / active day', attribution: 'recruiterId', dimensions: APP_DIMS }),
  define({ id: 'gross_margin_percent', label: 'Gross margin %', description: 'Gross margin as a share of revenue.', formula: 'gross_margin ÷ total_revenue', group: 'Revenue', kind: 'ratio', unit: 'percent', entity: 'placement', dateField: 'startDate / active day', attribution: 'recruiterId', dimensions: APP_DIMS, numerator: 'gross_margin', denominator: 'total_revenue', sensitive: true }),
  define({ id: 'commission_credit', label: 'Commission credit', description: 'Gross margin credited to each user by their commission split (the recruiter in full when a placement has no splits).', formula: 'Σ gross margin × split% (100% to the recruiter if unsplit)', group: 'Revenue', kind: 'sum', unit: 'money', entity: 'placement', dateField: 'startDate / active day', attribution: 'commissionSplit.userId', dimensions: APP_DIMS }),

  // --- Business development ------------------------------------------------
  define({ id: 'deals_created', label: 'Deals created', description: 'New business-development deals.', formula: 'count(deals where createdAt in period)', group: 'Business development', kind: 'count', unit: 'count', entity: 'deal', dateField: 'createdAt', attribution: 'ownerId', dimensions: DEAL_DIMS }),
  define({ id: 'deals_won', label: 'Deals won', description: 'Deals closed as won.', formula: 'count(deals where stage = WON and closedAt in period)', group: 'Business development', kind: 'count', unit: 'count', entity: 'deal', dateField: 'closedAt', attribution: 'ownerId', dimensions: DEAL_DIMS }),
  define({ id: 'deals_lost', label: 'Deals lost', description: 'Deals closed as lost.', formula: 'count(deals where stage = LOST and closedAt in period)', group: 'Business development', kind: 'count', unit: 'count', entity: 'deal', dateField: 'closedAt', attribution: 'ownerId', dimensions: DEAL_DIMS, higherIsBetter: false, goalable: false }),
  define({ id: 'deals_closed', label: 'Deals closed', description: 'Deals closed as won or lost.', formula: 'count(deals where stage in (WON, LOST) and closedAt in period)', group: 'Business development', kind: 'count', unit: 'count', entity: 'deal', dateField: 'closedAt', attribution: 'ownerId', dimensions: DEAL_DIMS, goalable: false }),
  define({ id: 'deal_win_rate', label: 'Win rate', description: 'Share of closed deals that were won.', formula: 'deals_won ÷ deals_closed', group: 'Business development', kind: 'ratio', unit: 'percent', entity: 'deal', dateField: 'closedAt', attribution: 'ownerId', dimensions: DEAL_DIMS, numerator: 'deals_won', denominator: 'deals_closed' }),
  define({ id: 'deal_value_won', label: 'Won deal value', description: 'Value of deals won, in the reporting currency.', formula: 'Σ valueCents × rate(close month) of won deals', group: 'Business development', kind: 'sum', unit: 'money', entity: 'deal', dateField: 'closedAt', attribution: 'ownerId', dimensions: DEAL_DIMS }),
  define({ id: 'pipeline_value', label: 'Pipeline value', description: 'Value of open deals at the end of the period.', formula: 'Σ valueCents of deals open at t', group: 'Business development', kind: 'snapshot', unit: 'money', entity: 'deal', dateField: 'createdAt', attribution: 'ownerId', dimensions: DEAL_DIMS }),
  define({ id: 'weighted_pipeline_value', label: 'Weighted pipeline', description: 'Open deal value × win probability at the end of the period.', formula: 'Σ valueCents × probability of deals open at t', group: 'Business development', kind: 'snapshot', unit: 'money', entity: 'deal', dateField: 'createdAt', attribution: 'ownerId', dimensions: DEAL_DIMS }),
];

export const METRIC_IDS: readonly string[] = METRICS.map((metric) => metric.id);
const METRIC_INDEX = new Map(METRICS.map((metric) => [metric.id, metric]));

export function getMetric(id: string): MetricDefinition | undefined {
  return METRIC_INDEX.get(id);
}

/** Additive metrics are the ones stored in `metric_daily`. */
export function isAdditive(metric: MetricDefinition): boolean {
  return metric.kind === 'count' || metric.kind === 'sum' || metric.kind === 'average';
}

export const metricIdSchema = z
  .string()
  .trim()
  .refine((value) => METRIC_INDEX.has(value), { message: 'Unknown metric' });

// ---------------------------------------------------------------------------
// Query contract
// ---------------------------------------------------------------------------

/** Comma-separated or repeated query values. */
export const listParam = <T extends z.ZodTypeAny>(item: T) =>
  z.preprocess((value) => {
    if (value === undefined || value === null || value === '') return undefined;
    const list = Array.isArray(value) ? value : String(value).split(',');
    return list.map((entry) => String(entry).trim()).filter(Boolean);
  }, z.array(item).max(200).optional());

export const METRIC_SCOPES = ['own', 'team', 'tenant'] as const;
export const metricScopeSchema = z.enum(METRIC_SCOPES);
export type MetricScope = z.infer<typeof metricScopeSchema>;

export const metricFiltersSchema = z.object({
  userIds: listParam(idSchema),
  teamIds: listParam(idSchema),
  clientIds: listParam(idSchema),
  jobIds: listParam(idSchema),
  sources: listParam(z.string().trim().max(40)),
  jobTypes: listParam(z.string().trim().max(40)),
});
export type MetricFilters = z.infer<typeof metricFiltersSchema>;

export const metricPeriodSchema = z.object({
  period: periodKeySchema.default('this_month'),
  start: z.coerce.date().optional(),
  end: z.coerce.date().optional(),
  compare: comparisonKeySchema.default('none'),
  /** Requested scope; capped by the caller's report permissions. Default: widest allowed. */
  scope: metricScopeSchema.optional(),
  /** Clock the period is evaluated on. Default: the user's for `own`, the workspace's otherwise. */
  clock: z.enum(['user', 'tenant']).optional(),
});
export type MetricPeriodInput = z.infer<typeof metricPeriodSchema>;

export const metricQuerySchema = metricPeriodSchema.merge(metricFiltersSchema).extend({
  metrics: listParam(metricIdSchema).refine((value) => (value?.length ?? 0) > 0, {
    message: 'Ask for at least one metric',
  }),
  granularity: granularitySchema.optional(),
  groupBy: metricDimensionSchema.optional(),
  /** Breakdown rows returned per metric (largest first). */
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
export type MetricQuery = z.infer<typeof metricQuerySchema>;
export type MetricQueryInput = z.input<typeof metricQuerySchema>;

export const metricRecordsQuerySchema = metricPeriodSchema.merge(metricFiltersSchema).extend({
  /** Ratios drill into their numerator unless asked otherwise. */
  part: z.enum(['numerator', 'denominator']).default('numerator'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(25),
});
export type MetricRecordsQuery = z.infer<typeof metricRecordsQuerySchema>;

export const metricBackfillSchema = z.object({
  /** Inclusive first day (YYYY-MM-DD, workspace clock). Default: 400 days ago. */
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  /** Exclusive last day. Default: today. */
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});
export type MetricBackfillRequest = z.infer<typeof metricBackfillSchema>;

export interface MetricRange {
  start: string;
  end: string;
  label: string;
}

export interface MetricSeriesPoint {
  /** `YYYY-MM-DD` of the bucket start, on the query clock. */
  bucket: string;
  value: number | null;
}

export interface MetricBreakdownRow {
  key: string;
  label: string;
  value: number | null;
}

export interface MetricResult {
  metricId: string;
  value: number | null;
  /** Ratios expose their parts; averages their sum and count. */
  numerator?: number | null;
  denominator?: number | null;
  comparison: number | null;
  /** Relative change vs the comparison (0.1 = +10 %), or null. */
  change: number | null;
  series?: MetricSeriesPoint[];
  breakdown?: MetricBreakdownRow[];
}

export interface MetricQueryResponse {
  range: MetricRange;
  comparisonRange: MetricRange | null;
  timezone: string;
  currency: string;
  scope: MetricScope;
  granularity: Granularity | null;
  groupBy: MetricDimension | null;
  results: MetricResult[];
  /** `live`, `rollup` or `mixed` — which read path produced the numbers. */
  source: 'live' | 'rollup' | 'mixed';
  cached: boolean;
  generatedAt: string;
}

export interface MetricRecordRow {
  entity: MetricEntity;
  entityId: string;
  label: string;
  sublabel: string | null;
  /** Web route for the record, when it has one. */
  href: string | null;
  occurredAt: string;
  user: { id: string; fullName: string } | null;
  client: { id: string; name: string } | null;
  job: { id: string; title: string } | null;
  /** The fact's contribution: count, money (reporting currency) or days. */
  value: number;
  /** Money facts: the amount before conversion. */
  originalAmount: number | null;
  originalCurrency: string | null;
  /** True when no exchange rate existed and 1.0 was used. */
  missingRate: boolean;
}

export interface MetricRecordsResponse {
  metricId: string;
  range: MetricRange;
  currency: string;
  items: MetricRecordRow[];
  meta: { total: number; page: number; pageSize: number; totalPages: number };
  /** Σ value over every matching record (not just the page). */
  totalValue: number;
}

export interface MetricCatalogueItem extends MetricDefinition {
  /** False when the caller lacks `report:revenue` for a sensitive metric. */
  available: boolean;
}

// ---------------------------------------------------------------------------
// Formatting (shared by web widgets, exports and scheduled emails)
// ---------------------------------------------------------------------------

export function formatMetricValue(
  value: number | null | undefined,
  unit: MetricUnit,
  currency = 'USD',
  locale = 'en-US',
): string {
  if (value === null || value === undefined || Number.isNaN(value)) return '—';
  switch (unit) {
    case 'money':
      return new Intl.NumberFormat(locale, {
        style: 'currency',
        currency,
        maximumFractionDigits: 0,
      }).format(value / 100);
    case 'percent':
      return new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 }).format(value);
    case 'days':
      return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value)} d`;
    default:
      return new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(value);
  }
}
