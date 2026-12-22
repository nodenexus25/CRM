import { z } from 'zod';

import {
  ACTIVITY_TYPE_LABELS,
  APPLICATION_STATUS_LABELS,
  CANDIDATE_SOURCE_LABELS,
  DEAL_STAGE_LABELS,
  INTERVIEW_STATUS_LABELS,
  INTERVIEW_TYPE_LABELS,
  JOB_STATUS_LABELS,
  JOB_TYPE_LABELS,
  PLACEMENT_STATUS_LABELS,
} from './enums';
import { granularitySchema, periodKeySchema, type Granularity } from './time';

/**
 * Custom report builder (Phase 4, Module 5).
 *
 * The builder never accepts SQL or identifiers from a client: a definition
 * names an **entity** and **field keys** from this whitelisted catalogue, and
 * the API maps each key to a fixed SQL expression. Values are always bound
 * parameters. This file is the shared, presentation-level half of the
 * registry (labels, types, sensitivity); the SQL half lives in the API and a
 * unit test asserts the two cover the same keys.
 */

export const BUILDER_ENTITIES = ['candidates', 'jobs', 'applications', 'interviews', 'placements', 'activities', 'deals'] as const;
export const builderEntitySchema = z.enum(BUILDER_ENTITIES);
export type BuilderEntity = z.infer<typeof builderEntitySchema>;

export const BUILDER_FIELD_TYPES = ['text', 'number', 'money', 'date', 'enum', 'boolean'] as const;
export type BuilderFieldType = (typeof BUILDER_FIELD_TYPES)[number];

export interface BuilderField {
  key: string;
  label: string;
  type: BuilderFieldType;
  options?: { value: string; label: string }[];
  /** `revenue` needs `report:revenue`; `pii` needs `candidate:view_pii`. */
  sensitive?: 'revenue' | 'pii';
  /** Can be a row dimension (dates bucket by day/week/month/quarter). */
  groupable: boolean;
}

export interface BuilderEntityDefinition {
  key: BuilderEntity;
  label: string;
  description: string;
  /** Date field used by default for a period filter. */
  dateField: string;
  fields: BuilderField[];
}

const options = (labels: Record<string, string>) => Object.entries(labels).map(([value, label]) => ({ value, label }));

const text = (key: string, label: string, groupable = true, sensitive?: BuilderField['sensitive']): BuilderField => ({
  key,
  label,
  type: 'text',
  groupable,
  ...(sensitive ? { sensitive } : {}),
});
const number = (key: string, label: string): BuilderField => ({ key, label, type: 'number', groupable: false });
const money = (key: string, label: string, sensitive: BuilderField['sensitive'] = 'revenue'): BuilderField => ({
  key,
  label,
  type: 'money',
  groupable: false,
  sensitive,
});
const date = (key: string, label: string): BuilderField => ({ key, label, type: 'date', groupable: true });
const choice = (key: string, label: string, labels: Record<string, string>): BuilderField => ({
  key,
  label,
  type: 'enum',
  options: options(labels),
  groupable: true,
});
const flag = (key: string, label: string): BuilderField => ({ key, label, type: 'boolean', groupable: true });

export const BUILDER_CATALOGUE: Record<BuilderEntity, BuilderEntityDefinition> = {
  candidates: {
    key: 'candidates',
    label: 'Candidates',
    description: 'Candidate records.',
    dateField: 'created_at',
    fields: [
      text('name', 'Name', false),
      text('email', 'Email', false, 'pii'),
      text('phone', 'Phone', false, 'pii'),
      text('current_title', 'Current title'),
      text('current_company', 'Current company'),
      text('city', 'City'),
      text('country', 'Country'),
      choice('source', 'Source', CANDIDATE_SOURCE_LABELS),
      text('status', 'Status'),
      number('experience_years', 'Experience (years)'),
      money('expected_salary', 'Expected salary', 'pii'),
      number('rating', 'Rating'),
      flag('is_hot', 'Hot'),
      text('owner', 'Owner'),
      date('created_at', 'Created'),
      date('last_contacted_at', 'Last contacted'),
    ],
  },
  jobs: {
    key: 'jobs',
    label: 'Jobs',
    description: 'Requisitions and their clients.',
    dateField: 'created_at',
    fields: [
      text('title', 'Title', false),
      text('reference_code', 'Reference', false),
      choice('status', 'Status', JOB_STATUS_LABELS),
      choice('job_type', 'Job type', JOB_TYPE_LABELS),
      text('client', 'Client'),
      text('city', 'City'),
      text('country', 'Country'),
      number('openings', 'Openings'),
      number('filled', 'Filled'),
      money('bill_rate', 'Bill rate'),
      text('owner', 'Owner'),
      date('opened_at', 'Opened'),
      date('closed_at', 'Closed'),
      date('created_at', 'Created'),
    ],
  },
  applications: {
    key: 'applications',
    label: 'Pipeline & submissions',
    description: 'Candidates in job pipelines, including submissions to clients.',
    dateField: 'created_at',
    fields: [
      text('candidate', 'Candidate', false),
      text('job', 'Job'),
      text('client', 'Client'),
      text('stage', 'Stage'),
      choice('status', 'Status', APPLICATION_STATUS_LABELS),
      choice('source', 'Source', CANDIDATE_SOURCE_LABELS),
      flag('submitted', 'Submitted'),
      date('submitted_at', 'Submitted on'),
      text('submitted_by', 'Submitted by'),
      flag('is_rejected', 'Rejected'),
      text('rejected_reason', 'Rejection reason'),
      number('rating', 'Rating'),
      text('owner', 'Owner'),
      date('created_at', 'Added'),
    ],
  },
  interviews: {
    key: 'interviews',
    label: 'Interviews',
    description: 'Scheduled and completed interviews.',
    dateField: 'scheduled_start',
    fields: [
      text('candidate', 'Candidate', false),
      text('job', 'Job'),
      text('client', 'Client'),
      choice('type', 'Type', INTERVIEW_TYPE_LABELS),
      choice('status', 'Status', INTERVIEW_STATUS_LABELS),
      number('round', 'Round'),
      date('scheduled_start', 'Scheduled for'),
      number('duration_minutes', 'Duration (minutes)'),
      number('rating', 'Rating'),
      text('created_by', 'Booked by'),
      date('created_at', 'Booked on'),
    ],
  },
  placements: {
    key: 'placements',
    label: 'Placements',
    description: 'Hires and contracts. Amounts are in the placement’s own currency.',
    dateField: 'start_date',
    fields: [
      text('candidate', 'Candidate', false),
      text('job', 'Job'),
      text('client', 'Client'),
      text('recruiter', 'Recruiter'),
      choice('status', 'Status', PLACEMENT_STATUS_LABELS),
      date('start_date', 'Start date'),
      date('end_date', 'End date'),
      text('currency', 'Currency'),
      money('fee', 'Fee'),
      money('bill_rate', 'Bill rate'),
      money('pay_rate', 'Pay rate'),
      money('margin', 'Margin'),
      date('created_at', 'Created'),
    ],
  },
  activities: {
    key: 'activities',
    label: 'Activities',
    description: 'Calls, emails, meetings and notes logged on records.',
    dateField: 'occurred_at',
    fields: [
      choice('type', 'Type', ACTIVITY_TYPE_LABELS),
      text('subject', 'Subject', false),
      text('direction', 'Direction'),
      text('outcome', 'Outcome'),
      date('occurred_at', 'Occurred'),
      number('duration_minutes', 'Duration (minutes)'),
      text('created_by', 'Logged by'),
      text('candidate', 'Candidate'),
      text('client', 'Client'),
      text('job', 'Job'),
    ],
  },
  deals: {
    key: 'deals',
    label: 'Deals',
    description: 'Business-development pipeline.',
    dateField: 'created_at',
    fields: [
      text('name', 'Name', false),
      choice('stage', 'Stage', DEAL_STAGE_LABELS),
      text('client', 'Client'),
      text('owner', 'Owner'),
      money('value', 'Value'),
      text('currency', 'Currency'),
      number('probability', 'Probability (%)'),
      text('source', 'Source'),
      date('expected_close', 'Expected close'),
      date('closed_at', 'Closed'),
      date('created_at', 'Created'),
    ],
  },
};

export function builderField(entity: BuilderEntity, key: string): BuilderField | undefined {
  return BUILDER_CATALOGUE[entity].fields.find((field) => field.key === key);
}

// -----------------------------------------------------------------------------
// Definition
// -----------------------------------------------------------------------------

export const BUILDER_OPERATORS = [
  'eq',
  'neq',
  'in',
  'not_in',
  'contains',
  'gt',
  'gte',
  'lt',
  'lte',
  'between',
  'in_period',
  'is_empty',
  'not_empty',
] as const;
export const builderOperatorSchema = z.enum(BUILDER_OPERATORS);
export type BuilderOperator = z.infer<typeof builderOperatorSchema>;

export const BUILDER_OPERATOR_LABELS: Record<BuilderOperator, string> = {
  eq: 'is',
  neq: 'is not',
  in: 'is any of',
  not_in: 'is none of',
  contains: 'contains',
  gt: 'greater than',
  gte: 'at least',
  lt: 'less than',
  lte: 'at most',
  between: 'between',
  in_period: 'in period',
  is_empty: 'is empty',
  not_empty: 'is not empty',
};

/** Which operators each field type accepts. */
export const BUILDER_TYPE_OPERATORS: Record<BuilderFieldType, readonly BuilderOperator[]> = {
  text: ['eq', 'neq', 'in', 'not_in', 'contains', 'is_empty', 'not_empty'],
  enum: ['eq', 'neq', 'in', 'not_in', 'is_empty', 'not_empty'],
  number: ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'between', 'is_empty', 'not_empty'],
  money: ['gt', 'gte', 'lt', 'lte', 'between', 'is_empty', 'not_empty'],
  date: ['in_period', 'between', 'gt', 'gte', 'lt', 'lte', 'is_empty', 'not_empty'],
  boolean: ['eq'],
};

export const BUILDER_AGGREGATES = ['count', 'count_distinct', 'sum', 'avg', 'min', 'max'] as const;
export const builderAggregateSchema = z.enum(BUILDER_AGGREGATES);
export type BuilderAggregate = z.infer<typeof builderAggregateSchema>;

export const BUILDER_AGGREGATE_LABELS: Record<BuilderAggregate, string> = {
  count: 'Count',
  count_distinct: 'Count distinct',
  sum: 'Sum',
  avg: 'Average',
  min: 'Minimum',
  max: 'Maximum',
};

/** Screen results are capped here; exports go up to `BUILDER_EXPORT_LIMIT`. */
export const BUILDER_SCREEN_LIMIT = 1000;
export const BUILDER_EXPORT_LIMIT = 50_000;

const fieldKeySchema = z.string().trim().regex(/^[a-z_]{1,40}$/);
const scalarSchema = z.union([z.string().max(200), z.number().finite(), z.boolean()]);

export const builderFilterSchema = z.object({
  field: fieldKeySchema,
  op: builderOperatorSchema,
  /**
   * `in`/`not_in`: a list; `between`: `[from, to]`; `in_period`: a period key;
   * `is_empty`/`not_empty`: omitted. Money is in minor units, dates ISO-8601.
   */
  value: z.union([scalarSchema, z.array(scalarSchema).max(100)]).optional(),
});
export type BuilderFilter = z.infer<typeof builderFilterSchema>;

export const builderMeasureSchema = z.object({
  fn: builderAggregateSchema,
  /** Omitted for `count`. */
  field: fieldKeySchema.optional(),
});
export type BuilderMeasure = z.infer<typeof builderMeasureSchema>;

const definitionShape = z.object({
  entity: builderEntitySchema,
  /** Row columns when not grouped. */
  columns: z.array(fieldKeySchema).max(20).default([]),
  filters: z.array(builderFilterSchema).max(20).default([]),
  /** One row per value of this field (dates bucketed by `granularity`). */
  groupBy: z.object({ field: fieldKeySchema, granularity: granularitySchema.optional() }).nullable().default(null),
  /** Values per group; defaults to a count. */
  measures: z.array(builderMeasureSchema).max(10).default([]),
  sort: z
    .object({
      /** A column key, `group`, or `measure:<index>`. */
      by: z.string().trim().max(60),
      direction: z.enum(['asc', 'desc']).default('desc'),
    })
    .nullable()
    .default(null),
  limit: z.coerce.number().int().min(1).max(BUILDER_SCREEN_LIMIT).default(200),
});

/** Checks a definition against the catalogue: every key, operator and aggregate. */
export function builderDefinitionProblems(definition: z.infer<typeof definitionShape>): { path: (string | number)[]; message: string }[] {
  const problems: { path: (string | number)[]; message: string }[] = [];
  const entity = definition.entity;
  const field = (key: string) => builderField(entity, key);

  if (!definition.groupBy && definition.columns.length === 0) {
    problems.push({ path: ['columns'], message: 'Pick at least one column, or group the rows' });
  }
  definition.columns.forEach((key, index) => {
    if (!field(key)) problems.push({ path: ['columns', index], message: `Unknown field ${key}` });
  });
  if (new Set(definition.columns).size !== definition.columns.length) {
    problems.push({ path: ['columns'], message: 'A column appears twice' });
  }
  definition.filters.forEach((filter, index) => {
    const target = field(filter.field);
    if (!target) return problems.push({ path: ['filters', index, 'field'], message: `Unknown field ${filter.field}` });
    if (!BUILDER_TYPE_OPERATORS[target.type].includes(filter.op)) {
      return problems.push({ path: ['filters', index, 'op'], message: `${target.label} cannot use “${BUILDER_OPERATOR_LABELS[filter.op]}”` });
    }
    const value = filter.value;
    const needsList = filter.op === 'in' || filter.op === 'not_in';
    const needsPair = filter.op === 'between';
    const needsNothing = filter.op === 'is_empty' || filter.op === 'not_empty';
    if (needsNothing) return;
    if (value === undefined) return problems.push({ path: ['filters', index, 'value'], message: 'Give a value' });
    if (needsList && (!Array.isArray(value) || value.length === 0)) {
      return problems.push({ path: ['filters', index, 'value'], message: 'Give at least one value' });
    }
    if (needsPair && (!Array.isArray(value) || value.length !== 2)) {
      return problems.push({ path: ['filters', index, 'value'], message: 'Give a from and a to' });
    }
    if (!needsList && !needsPair && Array.isArray(value)) {
      return problems.push({ path: ['filters', index, 'value'], message: 'Give a single value' });
    }
    if (filter.op === 'in_period') {
      const parsed = periodKeySchema.safeParse(value);
      if (!parsed.success || parsed.data === 'custom') {
        problems.push({ path: ['filters', index, 'value'], message: 'Pick a period (use “between” for custom dates)' });
      }
      return;
    }
    const values = Array.isArray(value) ? value : [value];
    for (const item of values) {
      if ((target.type === 'number' || target.type === 'money') && typeof item !== 'number') {
        problems.push({ path: ['filters', index, 'value'], message: `${target.label} needs a number` });
        break;
      }
      if (target.type === 'date' && (typeof item !== 'string' || Number.isNaN(Date.parse(item)))) {
        problems.push({ path: ['filters', index, 'value'], message: `${target.label} needs a date` });
        break;
      }
      if (target.type === 'boolean' && typeof item !== 'boolean') {
        problems.push({ path: ['filters', index, 'value'], message: `${target.label} needs yes or no` });
        break;
      }
      if (target.type === 'enum' && !target.options?.some((option) => option.value === item)) {
        problems.push({ path: ['filters', index, 'value'], message: `Unknown ${target.label.toLowerCase()} ${String(item)}` });
        break;
      }
    }
  });
  if (definition.groupBy) {
    const target = field(definition.groupBy.field);
    if (!target) problems.push({ path: ['groupBy', 'field'], message: `Unknown field ${definition.groupBy.field}` });
    else if (!target.groupable) problems.push({ path: ['groupBy', 'field'], message: `Rows cannot be grouped by ${target.label}` });
    else if (definition.groupBy.granularity && target.type !== 'date') {
      problems.push({ path: ['groupBy', 'granularity'], message: 'Only dates can be bucketed' });
    }
  } else if (definition.measures.length > 0) {
    problems.push({ path: ['measures'], message: 'Measures need a grouping' });
  }
  definition.measures.forEach((measure, index) => {
    if (measure.fn === 'count') return;
    const target = measure.field ? field(measure.field) : undefined;
    if (!target) return problems.push({ path: ['measures', index, 'field'], message: 'Pick a field to aggregate' });
    if ((measure.fn === 'sum' || measure.fn === 'avg') && target.type !== 'number' && target.type !== 'money') {
      problems.push({ path: ['measures', index, 'fn'], message: `${target.label} cannot be summed or averaged` });
    }
    if ((measure.fn === 'min' || measure.fn === 'max') && !['number', 'money', 'date'].includes(target.type)) {
      problems.push({ path: ['measures', index, 'fn'], message: `${target.label} has no minimum or maximum` });
    }
  });
  return problems;
}

export const builderDefinitionSchema = definitionShape.superRefine((definition, context) => {
  for (const problem of builderDefinitionProblems(definition)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: problem.path, message: problem.message });
  }
});
export type BuilderDefinition = z.infer<typeof builderDefinitionSchema>;
export type BuilderDefinitionInput = z.input<typeof builderDefinitionSchema>;

export const builderRunSchema = z.object({ definition: builderDefinitionSchema });
export type BuilderRunRequest = z.infer<typeof builderRunSchema>;

/**
 * Ad-hoc export is a GET (it is a download), so the definition travels as a
 * JSON string in the query.
 */
export const builderExportSchema = z.object({
  definition: z
    .string()
    .max(16_000)
    .transform((value, context) => {
      try {
        return JSON.parse(value) as unknown;
      } catch {
        context.addIssue({ code: z.ZodIssueCode.custom, message: 'definition must be JSON' });
        return z.NEVER;
      }
    })
    .pipe(builderDefinitionSchema),
  format: z.enum(['csv', 'xlsx', 'pdf']),
  name: z.string().trim().max(120).optional(),
});
export type BuilderExportRequest = z.infer<typeof builderExportSchema>;

export interface BuilderColumn {
  key: string;
  label: string;
  type: BuilderFieldType;
}

export interface BuilderResult {
  columns: BuilderColumn[];
  rows: (string | number | boolean | null)[][];
  /** More rows matched than the limit returned. */
  truncated: boolean;
  /** The caller's reporting scope, applied at query time. */
  scope: 'own' | 'team' | 'tenant';
  timezone: string;
  generatedAt: string;
}

/** Catalogue as served to a caller: sensitive fields they cannot see are dropped. */
export interface BuilderCatalogueEntity extends BuilderEntityDefinition {
  available: boolean;
}

// -----------------------------------------------------------------------------
// Saved reports
// -----------------------------------------------------------------------------

export const SAVED_REPORT_VISIBILITIES = ['private', 'workspace'] as const;
export const savedReportVisibilitySchema = z.enum(SAVED_REPORT_VISIBILITIES);
export type SavedReportVisibility = z.infer<typeof savedReportVisibilitySchema>;

export const createSavedReportSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).nullish(),
  definition: builderDefinitionSchema,
  visibility: savedReportVisibilitySchema.default('private'),
});
export type CreateSavedReportRequest = z.infer<typeof createSavedReportSchema>;
export type CreateSavedReportInput = z.input<typeof createSavedReportSchema>;

export const updateSavedReportSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().trim().max(500).nullish(),
  definition: builderDefinitionSchema.optional(),
  visibility: savedReportVisibilitySchema.optional(),
});
export type UpdateSavedReportRequest = z.infer<typeof updateSavedReportSchema>;

export const savedReportIdSchema = z.object({ id: z.string().trim().min(1).max(64) });

export const savedReportExportSchema = z.object({ format: z.enum(['csv', 'xlsx', 'pdf']) });

export interface SavedReportItem {
  id: string;
  name: string;
  description: string | null;
  entity: BuilderEntity;
  definition: BuilderDefinition;
  visibility: SavedReportVisibility;
  owner: { id: string; name: string } | null;
  isOwner: boolean;
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Bucket label for a grouped date. */
export function builderBucketLabel(value: string, granularity: Granularity | undefined): string {
  if (!granularity || granularity === 'day') return value.slice(0, 10);
  if (granularity === 'month') return value.slice(0, 7);
  if (granularity === 'quarter') {
    const month = Number(value.slice(5, 7));
    return `${value.slice(0, 4)}-Q${Math.floor((month - 1) / 3) + 1}`;
  }
  return `Week of ${value.slice(0, 10)}`;
}
