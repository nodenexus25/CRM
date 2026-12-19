import { Prisma } from '@prisma/client';
import { getMetric, METRICS } from '@talentflow/types';

/**
 * Fact sources — one parameterised SQL statement per metric.
 *
 * Every fact source yields one row per contributing record (or per active day,
 * for contract money) with exactly these columns:
 *
 *   entity_id      text       the record a drill-down row represents
 *   occurred_at    timestamp  naive UTC instant the fact is bucketed on
 *   user_id        text       the metric's single attribution user
 *   client_id      text
 *   job_id         text
 *   source         text       candidate source
 *   job_type       text
 *   value          numeric    1 for counts; days for averages; minor units of
 *                             the reporting currency for money
 *   cnt            integer    1 per contributing fact
 *   orig_value     numeric    money only: the amount before conversion
 *   orig_currency  text       money only
 *   missing_rate   boolean    money only: no exchange rate, 1.0 used
 *
 * The live engine, the rollup writer and the drill-down all wrap the *same*
 * statement, which is what makes live == rollup == drill-down by construction.
 * Every statement carries its own tenant predicate: raw SQL bypasses the
 * tenancy extension.
 */

export interface FactContext {
  tenantId: string;
  /** Range facts: `[start, end)`. */
  start: Date;
  end: Date;
  /** Snapshot facts: the instant the state is evaluated at. */
  asOf: Date;
  /** Clock that contract "active days" are counted on. */
  timezone: string;
  /** Reporting currency (ISO 4217). */
  currency: string;
  hoursPerWeek: number;
  defaultBurdenPercent: number;
  /** Contract days are never counted at or after this instant (start of tomorrow). */
  capEnd: Date;
}

export type FactBuilder = (ctx: FactContext) => Prisma.Sql;

/** A JS instant as a naive-UTC SQL timestamp, comparable with Prisma's columns. */
export function ts(instant: Date): Prisma.Sql {
  return Prisma.sql`(${instant.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
}

/** Local calendar date of an instant expression on `timezone`. */
function localDate(expr: Prisma.Sql, timezone: string): Prisma.Sql {
  return Prisma.sql`((${expr} AT TIME ZONE 'UTC') AT TIME ZONE ${timezone})::date`;
}

const NO_MONEY = Prisma.sql`NULL::numeric AS orig_value, NULL::text AS orig_currency, false AS missing_rate`;

/**
 * Rate converting `currencyCol` into the reporting currency for the month of
 * `dateExpr`: that month's rate, else the latest earlier month, else 1.0.
 */
function rate(ctx: FactContext, currencyCol: Prisma.Sql, dateExpr: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(CASE WHEN ${currencyCol} = ${ctx.currency} THEN 1::numeric ELSE COALESCE((
    SELECT er."rate" FROM "exchange_rates" er
    WHERE er."tenantId" = ${ctx.tenantId} AND er."fromCurrency" = ${currencyCol}
      AND er."toCurrency" = ${ctx.currency} AND er."month" <= date_trunc('month', ${dateExpr})::date
    ORDER BY er."month" DESC LIMIT 1), 1::numeric) END)`;
}

function missingRate(ctx: FactContext, currencyCol: Prisma.Sql, dateExpr: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(${currencyCol} <> ${ctx.currency} AND NOT EXISTS (
    SELECT 1 FROM "exchange_rates" er
    WHERE er."tenantId" = ${ctx.tenantId} AND er."fromCurrency" = ${currencyCol}
      AND er."toCurrency" = ${ctx.currency} AND er."month" <= date_trunc('month', ${dateExpr})::date))`;
}

/** Converts a rate expressed per `ratePeriod` into a weekly amount. */
function weekly(ctx: FactContext, amount: Prisma.Sql, periodCol: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(CASE ${periodCol}
    WHEN 'HOURLY' THEN ${amount} * ${ctx.hoursPerWeek}::numeric
    WHEN 'DAILY' THEN ${amount} * 5
    WHEN 'MONTHLY' THEN ${amount} * 12 / 52.0
    ELSE ${amount} / 52.0 END)`;
}

const days = (later: Prisma.Sql, earlier: Prisma.Sql) =>
  Prisma.sql`GREATEST(0, EXTRACT(EPOCH FROM (${later} - ${earlier})) / 86400.0)`;

// -----------------------------------------------------------------------------
// Shared FROM clauses
// -----------------------------------------------------------------------------

/** Application + job + candidate, non-deleted applications of the tenant. */
function applicationBase(ctx: FactContext): Prisma.Sql {
  return Prisma.sql`FROM "applications" a
    JOIN "jobs" j ON j."id" = a."jobId"
    JOIN "candidates" c ON c."id" = a."candidateId"
    WHERE a."tenantId" = ${ctx.tenantId} AND a."deletedAt" IS NULL`;
}

const APP_DIMS = Prisma.sql`j."clientId" AS client_id, a."jobId" AS job_id,
  COALESCE(a."source"::text, c."source"::text) AS source, j."jobType"::text AS job_type`;

function applicationFact(ctx: FactContext, at: Prisma.Sql, user: Prisma.Sql, extra: Prisma.Sql, value = Prisma.sql`1::numeric`): Prisma.Sql {
  return Prisma.sql`SELECT a."id" AS entity_id, ${at} AS occurred_at, ${user} AS user_id, ${APP_DIMS},
    ${value} AS value, 1 AS cnt, ${NO_MONEY}
    ${applicationBase(ctx)} AND ${at} IS NOT NULL ${extra}`;
}

function interviewFact(ctx: FactContext, at: Prisma.Sql, extra: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`SELECT i."id" AS entity_id, ${at} AS occurred_at, i."createdById" AS user_id, ${APP_DIMS},
    1::numeric AS value, 1 AS cnt, ${NO_MONEY}
    FROM "interviews" i
    JOIN "applications" a ON a."id" = i."applicationId"
    JOIN "jobs" j ON j."id" = a."jobId"
    JOIN "candidates" c ON c."id" = a."candidateId"
    WHERE i."tenantId" = ${ctx.tenantId} AND i."deletedAt" IS NULL AND a."deletedAt" IS NULL ${extra}`;
}

function offerFact(ctx: FactContext, at: Prisma.Sql, extra: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`SELECT o."id" AS entity_id, ${at} AS occurred_at, o."createdById" AS user_id, ${APP_DIMS},
    1::numeric AS value, 1 AS cnt, ${NO_MONEY}
    FROM "offers" o
    JOIN "applications" a ON a."id" = o."applicationId"
    JOIN "jobs" j ON j."id" = a."jobId"
    JOIN "candidates" c ON c."id" = a."candidateId"
    WHERE o."tenantId" = ${ctx.tenantId} AND o."deletedAt" IS NULL AND a."deletedAt" IS NULL
      AND ${at} IS NOT NULL ${extra}`;
}

/** Placement + application + (placement job ?? application job) + candidate. */
function placementBase(ctx: FactContext): Prisma.Sql {
  return Prisma.sql`FROM "placements" p
    JOIN "applications" a ON a."id" = p."applicationId"
    JOIN "candidates" c ON c."id" = a."candidateId"
    LEFT JOIN "jobs" j ON j."id" = COALESCE(p."jobId", a."jobId")
    WHERE p."tenantId" = ${ctx.tenantId} AND p."deletedAt" IS NULL`;
}

const PLACEMENT_DIMS = Prisma.sql`COALESCE(p."clientId", j."clientId") AS client_id,
  COALESCE(p."jobId", a."jobId") AS job_id,
  COALESCE(a."source"::text, c."source"::text) AS source, j."jobType"::text AS job_type`;

function placementFact(ctx: FactContext, at: Prisma.Sql, extra: Prisma.Sql, value = Prisma.sql`1::numeric`): Prisma.Sql {
  return Prisma.sql`SELECT p."id" AS entity_id, ${at} AS occurred_at, p."recruiterId" AS user_id, ${PLACEMENT_DIMS},
    ${value} AS value, 1 AS cnt, ${NO_MONEY}
    ${placementBase(ctx)} AND ${at} IS NOT NULL ${extra}`;
}

const CONTRACT = Prisma.sql`(p."billRateCents" IS NOT NULL AND (
  j."jobType" IN ('CONTRACT', 'CONTRACT_TO_HIRE', 'C2C', 'W2') OR p."ratePeriod" IN ('HOURLY', 'DAILY')))`;

const BOOKED_AT = Prisma.sql`COALESCE(p."startDate", p."createdAt")`;

function feeFact(ctx: FactContext): Prisma.Sql {
  const fx = rate(ctx, Prisma.sql`p."currency"`, BOOKED_AT);
  return Prisma.sql`SELECT p."id" AS entity_id, ${BOOKED_AT} AS occurred_at, p."recruiterId" AS user_id, ${PLACEMENT_DIMS},
    p."feeCents"::numeric * ${fx} AS value, 1 AS cnt,
    p."feeCents"::numeric AS orig_value, p."currency" AS orig_currency,
    ${missingRate(ctx, Prisma.sql`p."currency"`, BOOKED_AT)} AS missing_rate
    ${placementBase(ctx)} AND p."feeCents" IS NOT NULL AND p."feeCents" > 0`;
}

/**
 * One row per contract placement per active local day inside the range, never
 * at or after `capEnd` (contract money is earned, not forecast). `perWeek` is a
 * weekly-normalised amount in the placement currency; the lateral series sits
 * in the FROM list, so this one does not reuse `placementBase`.
 */
function contractDaily(ctx: FactContext, perWeek: Prisma.Sql): Prisma.Sql {
  const tz = ctx.timezone;
  const fx = rate(ctx, Prisma.sql`p."currency"`, BOOKED_AT);
  const perDay = Prisma.sql`(${weekly(ctx, perWeek, Prisma.sql`p."ratePeriod"`)} / 7.0)`;
  const firstDay = Prisma.sql`GREATEST(${localDate(Prisma.sql`p."startDate"`, tz)}, ${localDate(ts(ctx.start), tz)})`;
  const lastDay = Prisma.sql`(LEAST(
      COALESCE(${localDate(Prisma.sql`p."endDate"`, tz)}, 'infinity'::date),
      ${localDate(ts(ctx.end), tz)},
      ${localDate(ts(ctx.capEnd), tz)}) - 1)`;
  return Prisma.sql`SELECT p."id" AS entity_id,
      ((d.day AT TIME ZONE ${tz}) AT TIME ZONE 'UTC') AS occurred_at,
      p."recruiterId" AS user_id, ${PLACEMENT_DIMS},
      ${perDay} * ${fx} AS value, 1 AS cnt,
      ${perDay} AS orig_value, p."currency" AS orig_currency,
      ${missingRate(ctx, Prisma.sql`p."currency"`, BOOKED_AT)} AS missing_rate
    FROM "placements" p
    JOIN "applications" a ON a."id" = p."applicationId"
    JOIN "candidates" c ON c."id" = a."candidateId"
    LEFT JOIN "jobs" j ON j."id" = COALESCE(p."jobId", a."jobId")
    CROSS JOIN LATERAL generate_series(${firstDay}::timestamp, ${lastDay}::timestamp, interval '1 day') AS d(day)
    WHERE p."tenantId" = ${ctx.tenantId} AND p."deletedAt" IS NULL
      AND ${CONTRACT} AND p."startDate" IS NOT NULL`;
}

const BILL = Prisma.sql`p."billRateCents"::numeric`;
function burdenedMargin(ctx: FactContext): Prisma.Sql {
  return Prisma.sql`(p."billRateCents"::numeric - COALESCE(p."payRateCents", 0)::numeric
    - COALESCE(p."payRateCents", 0)::numeric * COALESCE(p."burdenPercent", ${ctx.defaultBurdenPercent}::numeric) / 100.0)`;
}

function emailFact(ctx: FactContext, extra: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`SELECT e."id" AS entity_id, e."sentAt" AS occurred_at, e."createdById" AS user_id,
    j."clientId" AS client_id, e."jobId" AS job_id, NULL::text AS source, j."jobType"::text AS job_type,
    1::numeric AS value, 1 AS cnt, ${NO_MONEY}
    FROM "email_messages" e
    LEFT JOIN "jobs" j ON j."id" = e."jobId"
    WHERE e."tenantId" = ${ctx.tenantId} AND e."deletedAt" IS NULL AND e."direction" = 'OUTBOUND'
      AND e."sentAt" IS NOT NULL ${extra}`;
}

function activityFact(ctx: FactContext, types: string[], entity: 'activity' | 'candidate'): Prisma.Sql {
  const entityId = entity === 'candidate' ? Prisma.sql`act."candidateId"` : Prisma.sql`act."id"`;
  return Prisma.sql`SELECT ${entityId} AS entity_id, act."occurredAt" AS occurred_at, act."createdById" AS user_id,
    COALESCE(act."clientId", j."clientId") AS client_id, act."jobId" AS job_id, NULL::text AS source,
    j."jobType"::text AS job_type, 1::numeric AS value, 1 AS cnt, ${NO_MONEY}
    FROM "activities" act
    LEFT JOIN "jobs" j ON j."id" = act."jobId"
    WHERE act."tenantId" = ${ctx.tenantId} AND act."deletedAt" IS NULL
      AND act."type"::text IN (${Prisma.join(types)})
      ${entity === 'candidate' ? Prisma.sql`AND act."candidateId" IS NOT NULL` : Prisma.empty}`;
}

function dealFact(ctx: FactContext, at: Prisma.Sql, extra: Prisma.Sql, money = false): Prisma.Sql {
  const value = money
    ? Prisma.sql`d."valueCents"::numeric * ${rate(ctx, Prisma.sql`d."currency"`, at)}`
    : Prisma.sql`1::numeric`;
  const moneyCols = money
    ? Prisma.sql`d."valueCents"::numeric AS orig_value, d."currency" AS orig_currency,
        ${missingRate(ctx, Prisma.sql`d."currency"`, at)} AS missing_rate`
    : NO_MONEY;
  return Prisma.sql`SELECT d."id" AS entity_id, ${at} AS occurred_at, d."ownerId" AS user_id,
    d."clientId" AS client_id, NULL::text AS job_id, NULL::text AS source, NULL::text AS job_type,
    ${value} AS value, 1 AS cnt, ${moneyCols}
    FROM "deals" d
    WHERE d."tenantId" = ${ctx.tenantId} AND d."deletedAt" IS NULL AND ${at} IS NOT NULL ${extra}`;
}

function openDealsAt(ctx: FactContext, weighted: boolean): Prisma.Sql {
  const asOf = ts(ctx.asOf);
  const probability = Prisma.sql`COALESCE(d."probability", CASE d."stage"
    WHEN 'LEAD' THEN 10 WHEN 'QUALIFIED' THEN 25 WHEN 'PROPOSAL' THEN 50
    WHEN 'NEGOTIATION' THEN 75 WHEN 'WON' THEN 100 ELSE 0 END)`;
  const fx = rate(ctx, Prisma.sql`d."currency"`, asOf);
  const amount = weighted
    ? Prisma.sql`d."valueCents"::numeric * ${probability} / 100.0`
    : Prisma.sql`d."valueCents"::numeric`;
  return Prisma.sql`SELECT d."id" AS entity_id, ${asOf} AS occurred_at, d."ownerId" AS user_id,
    d."clientId" AS client_id, NULL::text AS job_id, NULL::text AS source, NULL::text AS job_type,
    ${amount} * ${fx} AS value, 1 AS cnt,
    ${amount} AS orig_value, d."currency" AS orig_currency,
    ${missingRate(ctx, Prisma.sql`d."currency"`, asOf)} AS missing_rate
    FROM "deals" d
    WHERE d."tenantId" = ${ctx.tenantId} AND d."deletedAt" IS NULL AND d."createdAt" <= ${asOf}
      AND ((d."closedAt" IS NULL AND d."stage" IN ('LEAD', 'QUALIFIED', 'PROPOSAL', 'NEGOTIATION'))
        OR d."closedAt" > ${asOf})`;
}

function jobFact(ctx: FactContext, at: Prisma.Sql, extra: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`SELECT j."id" AS entity_id, ${at} AS occurred_at, j."ownerId" AS user_id,
    j."clientId" AS client_id, j."id" AS job_id, NULL::text AS source, j."jobType"::text AS job_type,
    1::numeric AS value, 1 AS cnt, ${NO_MONEY}
    FROM "jobs" j
    WHERE j."tenantId" = ${ctx.tenantId} AND j."deletedAt" IS NULL ${extra}`;
}

// -----------------------------------------------------------------------------
// Registry
// -----------------------------------------------------------------------------

const union = (...parts: Prisma.Sql[]) => Prisma.join(parts, ' UNION ALL ');

const grossMargin = (ctx: FactContext) =>
  union(feeFact(ctx), contractDaily(ctx, burdenedMargin(ctx)));

export const FACTS: Record<string, FactBuilder> = {
  // Activity
  calls_logged: (ctx) => activityFact(ctx, ['CALL'], 'activity'),
  meetings_logged: (ctx) => activityFact(ctx, ['MEETING'], 'activity'),
  notes_logged: (ctx) => activityFact(ctx, ['NOTE'], 'activity'),
  candidates_contacted: (ctx) => activityFact(ctx, ['CALL', 'EMAIL', 'MEETING', 'SMS', 'LINKEDIN'], 'candidate'),
  tasks_completed: (ctx) => Prisma.sql`SELECT t."id" AS entity_id, t."completedAt" AS occurred_at,
      t."assigneeId" AS user_id, j."clientId" AS client_id, t."jobId" AS job_id, NULL::text AS source,
      j."jobType"::text AS job_type, 1::numeric AS value, 1 AS cnt, ${NO_MONEY}
    FROM "tasks" t LEFT JOIN "jobs" j ON j."id" = t."jobId"
    WHERE t."tenantId" = ${ctx.tenantId} AND t."deletedAt" IS NULL AND t."status" = 'COMPLETED'
      AND t."completedAt" IS NOT NULL`,
  tasks_overdue: (ctx) => {
    const asOf = ts(ctx.asOf);
    return Prisma.sql`SELECT t."id" AS entity_id, ${asOf} AS occurred_at, t."assigneeId" AS user_id,
        j."clientId" AS client_id, t."jobId" AS job_id, NULL::text AS source, j."jobType"::text AS job_type,
        1::numeric AS value, 1 AS cnt, ${NO_MONEY}
      FROM "tasks" t LEFT JOIN "jobs" j ON j."id" = t."jobId"
      WHERE t."tenantId" = ${ctx.tenantId} AND t."deletedAt" IS NULL AND t."status" <> 'CANCELLED'
        AND t."dueAt" IS NOT NULL AND t."dueAt" < ${asOf} AND t."createdAt" <= ${asOf}
        AND (t."completedAt" IS NULL OR t."completedAt" > ${asOf})`;
  },
  emails_sent: (ctx) => emailFact(ctx, Prisma.empty),
  tracked_emails_sent: (ctx) => emailFact(ctx, Prisma.sql`AND e."trackingToken" IS NOT NULL`),
  emails_opened: (ctx) =>
    emailFact(ctx, Prisma.sql`AND e."trackingToken" IS NOT NULL AND e."openedAt" IS NOT NULL`),
  emails_clicked: (ctx) =>
    emailFact(ctx, Prisma.sql`AND e."trackingToken" IS NOT NULL AND e."clickedAt" IS NOT NULL`),
  emails_bounced: (ctx) => emailFact(ctx, Prisma.sql`AND e."bouncedAt" IS NOT NULL`),
  email_opt_outs: (ctx) => Prisma.sql`SELECT o."id" AS entity_id, o."createdAt" AS occurred_at,
      o."createdById" AS user_id, NULL::text AS client_id, NULL::text AS job_id, NULL::text AS source,
      NULL::text AS job_type, 1::numeric AS value, 1 AS cnt, ${NO_MONEY}
    FROM "email_opt_outs" o WHERE o."tenantId" = ${ctx.tenantId}`,

  // Pipeline
  candidates_added: (ctx) => Prisma.sql`SELECT c."id" AS entity_id, c."createdAt" AS occurred_at,
      COALESCE(c."ownerId", c."createdById") AS user_id, NULL::text AS client_id, NULL::text AS job_id,
      c."source"::text AS source, NULL::text AS job_type, 1::numeric AS value, 1 AS cnt, ${NO_MONEY}
    FROM "candidates" c WHERE c."tenantId" = ${ctx.tenantId} AND c."deletedAt" IS NULL`,
  applications_created: (ctx) =>
    applicationFact(ctx, Prisma.sql`a."createdAt"`, Prisma.sql`COALESCE(a."ownerId", a."createdById")`, Prisma.empty),
  submissions: (ctx) => applicationFact(ctx, Prisma.sql`a."submittedAt"`, Prisma.sql`a."submittedById"`, Prisma.empty),
  submissions_interviewed: (ctx) =>
    applicationFact(
      ctx,
      Prisma.sql`a."submittedAt"`,
      Prisma.sql`a."submittedById"`,
      Prisma.sql`AND EXISTS (SELECT 1 FROM "interviews" i WHERE i."applicationId" = a."id"
        AND i."tenantId" = a."tenantId" AND i."deletedAt" IS NULL AND i."status" <> 'CANCELLED')`,
    ),
  submissions_offered: (ctx) =>
    applicationFact(
      ctx,
      Prisma.sql`a."submittedAt"`,
      Prisma.sql`a."submittedById"`,
      Prisma.sql`AND EXISTS (SELECT 1 FROM "offers" o WHERE o."applicationId" = a."id"
        AND o."tenantId" = a."tenantId" AND o."deletedAt" IS NULL AND o."sentAt" IS NOT NULL)`,
    ),
  submissions_placed: (ctx) =>
    applicationFact(
      ctx,
      Prisma.sql`a."submittedAt"`,
      Prisma.sql`a."submittedById"`,
      Prisma.sql`AND EXISTS (SELECT 1 FROM "placements" p WHERE p."applicationId" = a."id"
        AND p."tenantId" = a."tenantId" AND p."deletedAt" IS NULL)`,
    ),
  interviews_scheduled: (ctx) => interviewFact(ctx, Prisma.sql`i."createdAt"`, Prisma.empty),
  first_interviews: (ctx) => interviewFact(ctx, Prisma.sql`i."createdAt"`, Prisma.sql`AND i."round" = 1`),
  interviews_completed: (ctx) =>
    interviewFact(ctx, Prisma.sql`i."scheduledStart"`, Prisma.sql`AND i."status" = 'COMPLETED'`),
  offers_extended: (ctx) => offerFact(ctx, Prisma.sql`o."sentAt"`, Prisma.empty),
  offers_accepted: (ctx) => offerFact(ctx, Prisma.sql`o."respondedAt"`, Prisma.sql`AND o."status" = 'ACCEPTED'`),
  offers_responded: (ctx) =>
    offerFact(ctx, Prisma.sql`o."respondedAt"`, Prisma.sql`AND o."status" IN ('ACCEPTED', 'DECLINED')`),
  rejections: (ctx) =>
    applicationFact(ctx, Prisma.sql`a."rejectedAt"`, Prisma.sql`COALESCE(a."ownerId", a."createdById")`, Prisma.empty),
  stage_moves: (ctx) => Prisma.sql`SELECT sh."id" AS entity_id, sh."createdAt" AS occurred_at,
      sh."changedById" AS user_id, ${APP_DIMS}, 1::numeric AS value, 1 AS cnt, ${NO_MONEY}
    FROM "stage_history" sh
    JOIN "applications" a ON a."id" = sh."applicationId"
    JOIN "jobs" j ON j."id" = a."jobId"
    JOIN "candidates" c ON c."id" = a."candidateId"
    WHERE sh."tenantId" = ${ctx.tenantId} AND a."deletedAt" IS NULL`,
  placements: (ctx) => placementFact(ctx, Prisma.sql`p."createdAt"`, Prisma.empty),
  starts: (ctx) => placementFact(ctx, Prisma.sql`p."startDate"`, Prisma.empty),
  fall_offs: (ctx) =>
    placementFact(
      ctx,
      Prisma.sql`p."endDate"`,
      Prisma.sql`AND p."status" = 'TERMINATED' AND p."startDate" IS NOT NULL
        AND p."endDate" - p."startDate" <= COALESCE(p."guaranteeDays", 90) * interval '1 day'`,
    ),
  active_contractors: (ctx) => {
    const asOf = ts(ctx.asOf);
    return Prisma.sql`SELECT p."id" AS entity_id, ${asOf} AS occurred_at, p."recruiterId" AS user_id,
        ${PLACEMENT_DIMS}, 1::numeric AS value, 1 AS cnt, ${NO_MONEY}
      ${placementBase(ctx)} AND ${CONTRACT} AND p."startDate" IS NOT NULL AND p."startDate" <= ${asOf}
        AND (p."endDate" IS NULL OR p."endDate" > ${asOf})
        AND NOT (p."status" = 'TERMINATED' AND p."endDate" IS NULL)`;
  },
  time_to_submit: (ctx) =>
    applicationFact(
      ctx,
      Prisma.sql`a."submittedAt"`,
      Prisma.sql`a."submittedById"`,
      Prisma.empty,
      days(Prisma.sql`a."submittedAt"`, Prisma.sql`a."createdAt"`),
    ),
  time_to_hire: (ctx) =>
    placementFact(ctx, Prisma.sql`p."createdAt"`, Prisma.empty, days(Prisma.sql`p."createdAt"`, Prisma.sql`a."appliedAt"`)),

  // Jobs
  jobs_opened: (ctx) =>
    jobFact(ctx, Prisma.sql`COALESCE(j."openedAt", j."createdAt")`, Prisma.sql`AND j."status" <> 'DRAFT'`),
  jobs_filled: (ctx) =>
    jobFact(ctx, Prisma.sql`COALESCE(j."closedAt", j."updatedAt")`, Prisma.sql`AND j."status" = 'FILLED'`),
  open_jobs: (ctx) => {
    const asOf = ts(ctx.asOf);
    return jobFact(
      ctx,
      asOf,
      Prisma.sql`AND j."status" <> 'DRAFT' AND COALESCE(j."openedAt", j."createdAt") <= ${asOf}
        AND (j."closedAt" IS NULL OR j."closedAt" > ${asOf})
        AND (j."status" IN ('OPEN', 'ON_HOLD') OR j."closedAt" IS NOT NULL)`,
    );
  },
  time_to_fill: (ctx) =>
    placementFact(
      ctx,
      Prisma.sql`p."createdAt"`,
      Prisma.sql`AND j."id" IS NOT NULL`,
      days(Prisma.sql`p."createdAt"`, Prisma.sql`COALESCE(j."openedAt", j."createdAt")`),
    ),

  // Revenue
  placement_fees: (ctx) => feeFact(ctx),
  avg_placement_fee: (ctx) => feeFact(ctx),
  contract_revenue: (ctx) => contractDaily(ctx, BILL),
  contract_gross_margin: (ctx) => contractDaily(ctx, burdenedMargin(ctx)),
  total_revenue: (ctx) => union(feeFact(ctx), contractDaily(ctx, BILL)),
  gross_margin: grossMargin,
  // Split placements credit each split holder their share; a placement with no
  // splits credits its recruiter in full.
  commission_credit: (ctx) => Prisma.sql`SELECT gm.entity_id, gm.occurred_at, cs."userId" AS user_id,
      gm.client_id, gm.job_id, gm.source, gm.job_type,
      gm.value * cs."percentage" / 100.0 AS value, 1 AS cnt,
      gm.orig_value * cs."percentage" / 100.0 AS orig_value, gm.orig_currency, gm.missing_rate
    FROM (${grossMargin(ctx)}) gm
    JOIN "commission_splits" cs ON cs."placementId" = gm.entity_id AND cs."tenantId" = ${ctx.tenantId}
    UNION ALL
    SELECT gm.entity_id, gm.occurred_at, gm.user_id, gm.client_id, gm.job_id, gm.source, gm.job_type,
      gm.value, 1 AS cnt, gm.orig_value, gm.orig_currency, gm.missing_rate
    FROM (${grossMargin(ctx)}) gm
    WHERE NOT EXISTS (SELECT 1 FROM "commission_splits" cs
      WHERE cs."placementId" = gm.entity_id AND cs."tenantId" = ${ctx.tenantId})`,

  // Business development
  deals_created: (ctx) => dealFact(ctx, Prisma.sql`d."createdAt"`, Prisma.empty),
  deals_won: (ctx) => dealFact(ctx, Prisma.sql`d."closedAt"`, Prisma.sql`AND d."stage" = 'WON'`),
  deals_lost: (ctx) => dealFact(ctx, Prisma.sql`d."closedAt"`, Prisma.sql`AND d."stage" = 'LOST'`),
  deals_closed: (ctx) => dealFact(ctx, Prisma.sql`d."closedAt"`, Prisma.sql`AND d."stage" IN ('WON', 'LOST')`),
  deal_value_won: (ctx) => dealFact(ctx, Prisma.sql`d."closedAt"`, Prisma.sql`AND d."stage" = 'WON'`, true),
  pipeline_value: (ctx) => openDealsAt(ctx, false),
  weighted_pipeline_value: (ctx) => openDealsAt(ctx, true),
};

/** Every non-ratio metric must have a fact source; every fact must be catalogued. */
export function assertFactCoverage(): string[] {
  const problems: string[] = [];
  for (const metric of METRICS) {
    if (metric.kind === 'ratio') {
      if (!metric.numerator || !metric.denominator || !getMetric(metric.numerator) || !getMetric(metric.denominator)) {
        problems.push(`${metric.id}: ratio parts missing`);
      }
      continue;
    }
    if (!FACTS[metric.id]) problems.push(`${metric.id}: no fact source`);
  }
  for (const id of Object.keys(FACTS)) {
    if (!getMetric(id)) problems.push(`${id}: fact without catalogue entry`);
  }
  return problems;
}
