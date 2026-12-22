import { Prisma } from '@prisma/client';
import { BUILDER_CATALOGUE, BUILDER_ENTITIES, type BuilderEntity, type PermissionKey } from '@talentflow/types';

/**
 * The SQL half of the report-builder registry. Every identifier that can reach
 * a query lives in this file as a constant; client input only ever selects a
 * key. Every joined table carries its own `tenantId` predicate, so a join can
 * never pull a row from another workspace even if an id collided.
 */

export interface JoinDefinition {
  /** Joins this one depends on (emitted first). */
  requires?: string[];
  sql: (tenantId: string) => Prisma.Sql;
}

export interface FieldSql {
  sql: Prisma.Sql;
  joins?: string[];
}

export interface EntitySql {
  table: Prisma.Sql;
  /** The user a row is attributed to, for reporting scope. */
  attribution: Prisma.Sql;
  /** Owner column for `_own` record permissions (null when the entity has none). */
  owner: Prisma.Sql | null;
  /** Any of these grants every row; `_own` variants restrict to `owner`. */
  readAll: PermissionKey[];
  readOwn: PermissionKey[];
  joins: Record<string, JoinDefinition>;
  fields: Record<string, FieldSql>;
}

const name = (alias: string) => Prisma.raw(`concat_ws(' ', ${alias}."firstName", ${alias}."lastName")`);
const col = (column: string, alias = 't') => Prisma.raw(`${alias}."${column}"`);

const userJoin = (alias: string, column: string, from = 't'): JoinDefinition => ({
  sql: (tenantId) =>
    Prisma.sql`LEFT JOIN "users" ${Prisma.raw(alias)} ON ${Prisma.raw(`${alias}."id" = ${from}."${column}"`)} AND ${Prisma.raw(alias)}."tenantId" = ${tenantId}`,
});
const tableJoin = (table: string, alias: string, on: string, requires?: string[]): JoinDefinition => ({
  ...(requires ? { requires } : {}),
  sql: (tenantId) =>
    Prisma.sql`LEFT JOIN ${Prisma.raw(`"${table}" ${alias}`)} ON ${Prisma.raw(on)} AND ${Prisma.raw(alias)}."tenantId" = ${tenantId}`,
});

export const ENTITY_SQL: Record<BuilderEntity, EntitySql> = {
  candidates: {
    table: Prisma.raw('"candidates" t'),
    attribution: Prisma.raw('COALESCE(t."ownerId", t."createdById")'),
    owner: Prisma.raw('t."ownerId"'),
    readAll: ['candidate:read_all'],
    readOwn: ['candidate:read_own'],
    joins: { owner: userJoin('owner_u', 'ownerId') },
    fields: {
      name: { sql: name('t') },
      email: { sql: col('email') },
      phone: { sql: col('phone') },
      current_title: { sql: col('currentTitle') },
      current_company: { sql: col('currentCompany') },
      city: { sql: col('locationCity') },
      country: { sql: col('locationCountry') },
      source: { sql: Prisma.raw('t."source"::text') },
      status: { sql: col('status') },
      experience_years: { sql: Prisma.raw('round(t."totalExperienceMonths" / 12.0, 1)') },
      expected_salary: { sql: col('expectedSalaryCents') },
      rating: { sql: col('rating') },
      is_hot: { sql: col('isHot') },
      owner: { sql: name('owner_u'), joins: ['owner'] },
      created_at: { sql: col('createdAt') },
      last_contacted_at: { sql: col('lastContactedAt') },
    },
  },
  jobs: {
    table: Prisma.raw('"jobs" t'),
    attribution: Prisma.raw('COALESCE(t."ownerId", t."createdById")'),
    owner: Prisma.raw('t."ownerId"'),
    readAll: ['job:read_all'],
    readOwn: ['job:read_own'],
    joins: {
      owner: userJoin('owner_u', 'ownerId'),
      client: tableJoin('clients', 'c', 'c."id" = t."clientId"'),
    },
    fields: {
      title: { sql: col('title') },
      reference_code: { sql: col('referenceCode') },
      status: { sql: Prisma.raw('t."status"::text') },
      job_type: { sql: Prisma.raw('t."jobType"::text') },
      client: { sql: Prisma.raw('c."name"'), joins: ['client'] },
      city: { sql: col('locationCity') },
      country: { sql: col('locationCountry') },
      openings: { sql: col('openings') },
      filled: { sql: col('filledCount') },
      bill_rate: { sql: col('billRateCents') },
      owner: { sql: name('owner_u'), joins: ['owner'] },
      opened_at: { sql: col('openedAt') },
      closed_at: { sql: col('closedAt') },
      created_at: { sql: col('createdAt') },
    },
  },
  applications: {
    table: Prisma.raw('"applications" t'),
    attribution: Prisma.raw('COALESCE(t."ownerId", t."createdById")'),
    owner: Prisma.raw('t."ownerId"'),
    readAll: ['application:read_all'],
    readOwn: ['application:read_own'],
    joins: {
      candidate: tableJoin('candidates', 'cand', 'cand."id" = t."candidateId"'),
      job: tableJoin('jobs', 'j', 'j."id" = t."jobId"'),
      client: tableJoin('clients', 'c', 'c."id" = j."clientId"', ['job']),
      stage: tableJoin('job_pipeline_stages', 'st', 'st."id" = t."stageId"'),
      owner: userJoin('owner_u', 'ownerId'),
      submitter: userJoin('sub_u', 'submittedById'),
    },
    fields: {
      candidate: { sql: name('cand'), joins: ['candidate'] },
      job: { sql: Prisma.raw('j."title"'), joins: ['job'] },
      client: { sql: Prisma.raw('c."name"'), joins: ['client'] },
      stage: { sql: Prisma.raw('st."name"'), joins: ['stage'] },
      status: { sql: Prisma.raw('t."status"::text') },
      source: { sql: Prisma.raw('t."source"::text') },
      submitted: { sql: Prisma.raw('(t."submittedAt" IS NOT NULL)') },
      submitted_at: { sql: col('submittedAt') },
      submitted_by: { sql: name('sub_u'), joins: ['submitter'] },
      is_rejected: { sql: col('isRejected') },
      rejected_reason: { sql: col('rejectedReason') },
      rating: { sql: col('rating') },
      owner: { sql: name('owner_u'), joins: ['owner'] },
      created_at: { sql: col('createdAt') },
    },
  },
  interviews: {
    table: Prisma.raw('"interviews" t'),
    attribution: Prisma.raw('t."createdById"'),
    owner: null,
    readAll: ['interview:read'],
    readOwn: [],
    joins: {
      application: tableJoin('applications', 'a', 'a."id" = t."applicationId"'),
      candidate: tableJoin('candidates', 'cand', 'cand."id" = a."candidateId"', ['application']),
      job: tableJoin('jobs', 'j', 'j."id" = a."jobId"', ['application']),
      client: tableJoin('clients', 'c', 'c."id" = j."clientId"', ['job']),
      creator: userJoin('cr_u', 'createdById'),
    },
    fields: {
      candidate: { sql: name('cand'), joins: ['candidate'] },
      job: { sql: Prisma.raw('j."title"'), joins: ['job'] },
      client: { sql: Prisma.raw('c."name"'), joins: ['client'] },
      type: { sql: Prisma.raw('t."type"::text') },
      status: { sql: Prisma.raw('t."status"::text') },
      round: { sql: col('round') },
      scheduled_start: { sql: col('scheduledStart') },
      duration_minutes: { sql: col('durationMinutes') },
      rating: { sql: col('rating') },
      created_by: { sql: name('cr_u'), joins: ['creator'] },
      created_at: { sql: col('createdAt') },
    },
  },
  placements: {
    table: Prisma.raw('"placements" t'),
    attribution: Prisma.raw('t."recruiterId"'),
    owner: Prisma.raw('t."recruiterId"'),
    readAll: ['placement:read_all'],
    readOwn: ['placement:read_own'],
    joins: {
      application: tableJoin('applications', 'a', 'a."id" = t."applicationId"'),
      candidate: tableJoin('candidates', 'cand', 'cand."id" = a."candidateId"', ['application']),
      job: tableJoin('jobs', 'j', 'j."id" = t."jobId"'),
      client: tableJoin('clients', 'c', 'c."id" = t."clientId"'),
      recruiter: userJoin('rec_u', 'recruiterId'),
    },
    fields: {
      candidate: { sql: name('cand'), joins: ['candidate'] },
      job: { sql: Prisma.raw('j."title"'), joins: ['job'] },
      client: { sql: Prisma.raw('c."name"'), joins: ['client'] },
      recruiter: { sql: name('rec_u'), joins: ['recruiter'] },
      status: { sql: Prisma.raw('t."status"::text') },
      start_date: { sql: col('startDate') },
      end_date: { sql: col('endDate') },
      currency: { sql: col('currency') },
      fee: { sql: col('feeCents') },
      bill_rate: { sql: col('billRateCents') },
      pay_rate: { sql: col('payRateCents') },
      margin: { sql: col('marginCents') },
      created_at: { sql: col('createdAt') },
    },
  },
  activities: {
    table: Prisma.raw('"activities" t'),
    attribution: Prisma.raw('t."createdById"'),
    owner: null,
    readAll: ['activity:read'],
    readOwn: [],
    joins: {
      creator: userJoin('cr_u', 'createdById'),
      candidate: tableJoin('candidates', 'cand', 'cand."id" = t."candidateId"'),
      client: tableJoin('clients', 'c', 'c."id" = t."clientId"'),
      job: tableJoin('jobs', 'j', 'j."id" = t."jobId"'),
    },
    fields: {
      type: { sql: Prisma.raw('t."type"::text') },
      subject: { sql: col('subject') },
      direction: { sql: Prisma.raw('t."direction"::text') },
      outcome: { sql: col('outcome') },
      occurred_at: { sql: col('occurredAt') },
      duration_minutes: { sql: col('durationMinutes') },
      created_by: { sql: name('cr_u'), joins: ['creator'] },
      candidate: { sql: name('cand'), joins: ['candidate'] },
      client: { sql: Prisma.raw('c."name"'), joins: ['client'] },
      job: { sql: Prisma.raw('j."title"'), joins: ['job'] },
    },
  },
  deals: {
    table: Prisma.raw('"deals" t'),
    attribution: Prisma.raw('t."ownerId"'),
    owner: null,
    readAll: ['deal:read'],
    readOwn: [],
    joins: {
      owner: userJoin('owner_u', 'ownerId'),
      client: tableJoin('clients', 'c', 'c."id" = t."clientId"'),
    },
    fields: {
      name: { sql: col('name') },
      stage: { sql: Prisma.raw('t."stage"::text') },
      client: { sql: Prisma.raw('c."name"'), joins: ['client'] },
      owner: { sql: name('owner_u'), joins: ['owner'] },
      value: { sql: col('valueCents') },
      currency: { sql: col('currency') },
      probability: { sql: col('probability') },
      source: { sql: col('source') },
      expected_close: { sql: col('expectedCloseDate') },
      closed_at: { sql: col('closedAt') },
      created_at: { sql: col('createdAt') },
    },
  },
};

/** Catalogue keys without SQL, or SQL without a catalogue key. Empty when in sync. */
export function registryProblems(): string[] {
  const problems: string[] = [];
  for (const entity of BUILDER_ENTITIES) {
    const catalogue = new Set(BUILDER_CATALOGUE[entity].fields.map((field) => field.key));
    const sql = new Set(Object.keys(ENTITY_SQL[entity].fields));
    for (const key of catalogue) if (!sql.has(key)) problems.push(`${entity}.${key}: no SQL`);
    for (const key of sql) if (!catalogue.has(key)) problems.push(`${entity}.${key}: not in the catalogue`);
    for (const [key, field] of Object.entries(ENTITY_SQL[entity].fields)) {
      for (const join of field.joins ?? []) {
        if (!ENTITY_SQL[entity].joins[join]) problems.push(`${entity}.${key}: unknown join ${join}`);
      }
    }
  }
  return problems;
}
