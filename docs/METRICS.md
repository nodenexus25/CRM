# Metrics layer

Every number in TalentFlow's reporting comes from one place: `MetricsService.evaluate`
(`apps/api/src/modules/metrics`). Dashboards, standard reports, goals, exports and scheduled
emails all call it, so a figure means the same thing everywhere it appears. This document
explains how a metric is defined, how it is counted and who may see it, and lists the full
catalogue.

The catalogue lives in `packages/types/src/metrics.ts`, so the web app, the API and this file
share one list. The tables at the end are generated from it.

---

## 1. How a metric is computed

### Facts

Each metric has one **fact query** (`facts.ts`). The query returns one row per counted record
with a fixed set of columns:

| Column | Meaning |
|---|---|
| `entity_id` | The record the row stands for (activity, application, placement…) |
| `occurred_at` | The instant the fact is dated on (the metric's `dateField`), UTC |
| `user_id` | The user it is attributed to (the metric's `attribution`) |
| `client_id`, `job_id`, `source`, `job_type` | Breakdown and filter dimensions |
| `value` | The row's contribution: `1` for counts, money in the reporting currency, days for durations |
| `orig_value`, `orig_currency`, `missing_rate` | Money facts only: the amount before conversion |

Three read paths wrap the same fact SQL, so they cannot disagree:

1. **Live.** Aggregate the facts over the range.
2. **Rollup.** Sum the pre-aggregated daily rows in `metric_daily` (§3).
3. **Drill-down.** Page through the facts themselves (`GET /metrics/:id/records`).

The e2e suite (`apps/api/test/metrics.e2e-spec.ts`) asserts that live == rollup ==
drill-down total for several scopes, filters and breakdowns.

Every fact query carries an explicit `"tenantId" = $1` predicate, because raw SQL bypasses the
Prisma tenancy extension. Row-level security on every table read is the second line of defence.

### Kinds

| Kind | Aggregation | Rollup |
|---|---|---|
| `count` | Σ cnt | ✓ |
| `sum` | Σ value | ✓ |
| `average` | Σ value ÷ Σ cnt (e.g. mean days to hire, mean fee) | ✓ (sum and count are stored, then divided) |
| `ratio` | numerator metric ÷ denominator metric over the same range and scope | ✓ via its parts |
| `distinct` | count(distinct entity_id) | ✗ (always live: distinct counts do not add across days) |
| `snapshot` | state at the end of the range (open jobs, active contractors, pipeline value) | ✗ (always live) |

Ratios are `null` when the denominator is zero; they are never `0` or `∞`.

### Periods and clocks

A period (`this_month`, `last_quarter`, `last_30_days`, `custom`…) is resolved into a half-open
range `[start, end)` by the DST-safe helpers in `packages/types/src/time.ts`.

- **Tenant clock.** The workspace timezone, week start and fiscal-year start month. Used for
  `team` and `tenant` scope.
- **User clock.** The caller's own timezone. Used for `own` scope, so "today" on a recruiter's
  dashboard is their today. Pass `clock=tenant` to override.

Weeks start on the workspace `weekStartsOn`. Quarters and years in `this_quarter` and
`this_year` are **fiscal**, starting from `fiscalYearStartMonth`. Series buckets (day, week,
month, quarter) follow the same calendar.

Comparisons (`previous_period`, `same_period_last_year`) evaluate the same metric over a shifted range.
`change` is `(value − comparison) ÷ comparison`.

---

## 2. Who sees what

### Scope

| Permission | Widest scope | Contains |
|---|---|---|
| `report:view_all` | `tenant` | Every fact in the workspace |
| `report:view_team` | `team` | Facts attributed to the caller, plus every member of a team the caller leads (`Team.leaderId` or `TeamMember.isLead`), including all descendant teams |
| `report:view_own` | `own` | Facts attributed to the caller |

A query uses the caller's widest scope unless it asks for a narrower one. Asking for a wider
scope than the caller holds is a **403**, and so is a `userIds` filter naming someone outside
that scope. Scope is applied to the attribution column. A placement therefore counts towards
its recruiter, and a deal towards its owner.

### Revenue

Metrics with `sensitive: true` (every money metric, plus commission credit) also need
`report:revenue`, which only Tenant Admin and Recruiter Manager hold by default. Without it,
the query and drill-down endpoints return **403**, and the catalogue marks the metric
`available: false` so the UI can hide it.

### Isolation

Facts from another workspace never appear in a total, a breakdown or a drill-down, even when a
filter names that workspace's ids. An unknown metric id is a **404**.

---

## 3. Rollups and caching

### Daily rollups

`metric_daily` holds one row per tenant, metric, local day and dimension combination
(user, client, job, source, job type), using `''` for "none". Each row stores Σ value and
Σ cnt. Only additive kinds (count, sum, average, and ratio parts) are rolled up.

- **When it is used.** For a tenant with at least `METRICS_LIVE_ROW_THRESHOLD` applications
  (default 20 000). Smaller tenants always read live, which is already fast at that size.
- **What it covers.** Whole past days inside the tenant's covered range
  (`metric_rollup_state.coveredFrom … coveredTo`). Today is always read live, as is any part
  of the range outside coverage. A response therefore reports `source: live | rollup | mixed`.
- **Clock.** The rollup is bucketed on the tenant clock, so `own`-scope queries on a user clock
  that differs from it read live.
- **Fingerprint.** The rows are only valid for the workspace timezone, currency, hours per week
  and default burden they were built with. If any of these change, the fingerprint no longer
  matches. Queries then read live until the nightly job rebuilds the rows.
- **Refresh.**
  - Nightly at 02:30 UTC, the last 90 days for every active tenant are rebuilt.
  - A write that changes a past day queues a refresh of that day 30 s later, deduplicated per
    tenant and day range. These writes are edits to activities, interviews, offers, placements,
    commission splits, exchange rates and deals.
  - `POST /metrics/backfill` (admin) rebuilds an arbitrary range, 400 days by default.
  - Each refresh deletes and re-inserts in 31-day transactions, so a reader never sees a
    half-built day.

### Cache

Query responses are cached in Redis for `METRICS_CACHE_TTL` seconds (default 300). The key
embeds:

- a per-tenant version, bumped after **any** write to a model a fact reads (a tenancy
  extension write hook);
- the query minute, so today's live numbers are at most a minute old even without a write;
- the full evaluation (scope, filters, range, settings fingerprint).

A Redis failure degrades to a cache miss and never to an error.

---

## 4. Money

- **Reporting currency.** The workspace `currency` setting. Every money metric is reported in
  it.
- **Conversion.** Rates live in `exchange_rates` (Settings → Currency), one rate per currency
  per month.
  - Placement money (fees, contract revenue, margin, commission) converts at the rate for the
    placement's **start month**. Deal money converts at the close month for won value, or the
    evaluation date for open pipeline.
  - A month without a rate falls back to the latest earlier month. With no rate at all the
    amount counts 1:1, and the drill-down row carries `missingRate: true`.
  - Editing a rate recalculates that month and every later month that relied on it.
- **Placement fees.** Booked on the placement start date (or creation date if no start date
  is set). Counted once, in full.
- **Contract revenue.** Earned per local day while the placement is active. It runs from the
  start date to the end date, never beyond today, because revenue is not forecast. The daily
  rate is the bill rate normalised to a week ÷ 7. Hourly rates use the workspace
  `hoursPerWeek`.
- **Contract gross margin.** (bill − pay × (1 + burden)) per day. Burden is the placement's
  `burdenPercent` if set, else the workspace `defaultBurdenPercent`.
- **Total revenue** = fees + contract revenue. **Gross margin** = fees + contract gross margin.
- **Commission credit.** Gross margin × each user's split percentage
  (`commission_splits`), attributed to that user. A placement without splits credits its
  recruiter with 100 %. Splits may total less than 100 % (the rest is the house share) but never
  more.
- **Deals.**
  - A deal's value is converted at the rate of the month it is dated in. That is the close
    month for won value and today for open pipeline.
  - Weighted pipeline = value × probability. The probability is the deal's own, else its
    stage default (lead 10 %, qualified 25 %, proposal 50 %, negotiation 75 %).

---

## 5. API

| Endpoint | Permission | Notes |
|---|---|---|
| `GET /metrics/catalogue` | any `report:view_*` | Each entry carries `available` |
| `GET /metrics/query` | any `report:view_*` (+ `report:revenue` for sensitive metrics) | `metrics=a,b`, `period`, `start`/`end`, `compare`, `scope`, `clock`, `granularity`, `groupBy`, `limit`, filters `userIds`, `teamIds`, `clientIds`, `jobIds`, `sources`, `jobTypes` |
| `GET /metrics/:id/records` | as above | Drill-down; ratios take `part=numerator\|denominator`; `page`, `pageSize` ≤ 200; returns `totalValue` over every match |
| `GET /metrics/rollups` | `report:view_all` | Coverage and fingerprint state |
| `POST /metrics/backfill` | `report:view_all` + `tenant:manage_settings` | `{from?, to?}` day keys; 202, audited |

---

## 6. Catalogue

Generated from `METRICS` in `packages/types/src/metrics.ts`. **Goal** means the metric can be
the target of a goal (count and sum kinds). **Revenue** means it needs `report:revenue`.

### Activity

| Id | Metric | Kind · unit | Formula | Dated on | Attributed to | Goal | Revenue |
|---|---|---|---|---|---|---|---|
| `calls_logged` | Calls logged | count · count | count(activities where type = CALL) | occurredAt | createdById | ✓ |  |
| `meetings_logged` | Meetings logged | count · count | count(activities where type = MEETING) | occurredAt | createdById | ✓ |  |
| `notes_logged` | Notes logged | count · count | count(activities where type = NOTE) | occurredAt | createdById | ✓ |  |
| `candidates_contacted` | Candidates contacted | distinct · count | count(distinct candidateId of outreach activities) | occurredAt | createdById |  |  |
| `tasks_completed` | Tasks completed | count · count | count(tasks where completedAt in period) | completedAt | assigneeId | ✓ |  |
| `tasks_overdue` | Overdue tasks | snapshot · count | count(open tasks where dueAt < period end) | dueAt | assigneeId |  |  |
| `emails_sent` | Emails sent | count · count | count(email messages where sentAt in period) | sentAt | createdById | ✓ |  |
| `tracked_emails_sent` | Tracked emails sent | count · count | count(sent email messages with a tracking token) | sentAt | createdById |  |  |
| `emails_opened` | Emails opened | count · count | count(tracked emails sent in period with openedAt) | sentAt | createdById | ✓ |  |
| `emails_clicked` | Emails clicked | count · count | count(tracked emails sent in period with clickedAt) | sentAt | createdById | ✓ |  |
| `emails_bounced` | Emails bounced | count · count | count(emails sent in period with bouncedAt) | sentAt | createdById |  |  |
| `email_open_rate` | Email open rate | ratio · percent | emails_opened ÷ tracked_emails_sent | sentAt | createdById |  |  |
| `email_click_rate` | Email click rate | ratio · percent | emails_clicked ÷ tracked_emails_sent | sentAt | createdById |  |  |
| `email_bounce_rate` | Email bounce rate | ratio · percent | emails_bounced ÷ emails_sent | sentAt | createdById |  |  |
| `email_opt_outs` | Email opt-outs | count · count | count(email opt-outs where createdAt in period) | createdAt | createdById |  |  |

### Pipeline

| Id | Metric | Kind · unit | Formula | Dated on | Attributed to | Goal | Revenue |
|---|---|---|---|---|---|---|---|
| `candidates_added` | Candidates added | count · count | count(candidates where createdAt in period) | createdAt | ownerId ?? createdById | ✓ |  |
| `applications_created` | Added to pipeline | count · count | count(applications where createdAt in period) | createdAt | ownerId ?? createdById | ✓ |  |
| `submissions` | Submissions | count · count | count(applications where submittedAt in period) | submittedAt | submittedById | ✓ |  |
| `submissions_interviewed` | Submissions interviewed | count · count | count(submitted applications with ≥ 1 interview) | submittedAt | submittedById | ✓ |  |
| `submissions_offered` | Submissions offered | count · count | count(submitted applications with a sent offer) | submittedAt | submittedById | ✓ |  |
| `submissions_placed` | Submissions placed | count · count | count(submitted applications with a placement) | submittedAt | submittedById | ✓ |  |
| `submission_to_interview_rate` | Submission → interview | ratio · percent | submissions_interviewed ÷ submissions | submittedAt | submittedById |  |  |
| `interview_to_offer_rate` | Interview → offer | ratio · percent | submissions_offered ÷ submissions_interviewed | submittedAt | submittedById |  |  |
| `offer_to_placement_rate` | Offer → placement | ratio · percent | submissions_placed ÷ submissions_offered | submittedAt | submittedById |  |  |
| `submission_to_placement_rate` | Submission → placement | ratio · percent | submissions_placed ÷ submissions | submittedAt | submittedById |  |  |
| `interviews_scheduled` | Interviews scheduled | count · count | count(interviews where createdAt in period) | createdAt | createdById | ✓ |  |
| `first_interviews` | First interviews | count · count | count(interviews where round = 1 and createdAt in period) | createdAt | createdById | ✓ |  |
| `interviews_completed` | Interviews completed | count · count | count(interviews where status = COMPLETED and scheduledStart in period) | scheduledStart | createdById | ✓ |  |
| `offers_extended` | Offers extended | count · count | count(offers where sentAt in period) | sentAt | createdById | ✓ |  |
| `offers_accepted` | Offers accepted | count · count | count(offers where status = ACCEPTED and respondedAt in period) | respondedAt | createdById | ✓ |  |
| `offers_responded` | Offers answered | count · count | count(offers where status in (ACCEPTED, DECLINED) and respondedAt in period) | respondedAt | createdById |  |  |
| `offer_acceptance_rate` | Offer acceptance rate | ratio · percent | offers_accepted ÷ offers_responded | respondedAt | createdById |  |  |
| `rejections` | Rejections | count · count | count(applications where rejectedAt in period) | rejectedAt | ownerId ?? createdById |  |  |
| `stage_moves` | Stage moves | count · count | count(stage history rows where createdAt in period) | createdAt | changedById | ✓ |  |
| `placements` | Placements | count · count | count(placements where createdAt in period) | createdAt | recruiterId | ✓ |  |
| `starts` | Starts | count · count | count(placements where startDate in period) | startDate | recruiterId | ✓ |  |
| `fall_offs` | Fall-offs | count · count | count(terminated placements where endDate − startDate ≤ guaranteeDays) | endDate | recruiterId |  |  |
| `active_contractors` | Active contractors | snapshot · count | count(contract placements where startDate ≤ t < endDate) | startDate | recruiterId |  |  |
| `time_to_submit` | Time to submit | average · days | avg(submittedAt − createdAt) in days | submittedAt | submittedById |  |  |
| `time_to_hire` | Time to hire | average · days | avg(placement.createdAt − application.appliedAt) in days | createdAt | recruiterId |  |  |

### Jobs

| Id | Metric | Kind · unit | Formula | Dated on | Attributed to | Goal | Revenue |
|---|---|---|---|---|---|---|---|
| `jobs_opened` | Jobs opened | count · count | count(jobs where openedAt ?? createdAt in period and status ≠ DRAFT) | openedAt | ownerId | ✓ |  |
| `jobs_filled` | Jobs filled | count · count | count(jobs where status = FILLED and closedAt in period) | closedAt | ownerId | ✓ |  |
| `open_jobs` | Open jobs | snapshot · count | count(jobs opened ≤ t and not closed by t) | openedAt | ownerId |  |  |
| `time_to_fill` | Time to fill | average · days | avg(placement.createdAt − (job.openedAt ?? job.createdAt)) in days | createdAt | recruiterId |  |  |

### Revenue

| Id | Metric | Kind · unit | Formula | Dated on | Attributed to | Goal | Revenue |
|---|---|---|---|---|---|---|---|
| `placement_fees` | Placement fees | sum · money | Σ feeCents × rate(start month) | startDate | recruiterId | ✓ | ✓ |
| `avg_placement_fee` | Average placement fee | average · money | Σ fees ÷ count(fee-bearing placements) | startDate | recruiterId |  | ✓ |
| `contract_revenue` | Contract billings | sum · money | Σ over active days of billRate × weekly factor ÷ 7 | active day | recruiterId | ✓ | ✓ |
| `contract_gross_margin` | Contract gross margin | sum · money | Σ over active days of (bill − pay − pay × burden%) × weekly factor ÷ 7 | active day | recruiterId | ✓ | ✓ |
| `total_revenue` | Revenue | sum · money | placement_fees + contract_revenue | startDate / active day | recruiterId | ✓ | ✓ |
| `gross_margin` | Gross margin | sum · money | placement_fees + contract_gross_margin | startDate / active day | recruiterId | ✓ | ✓ |
| `gross_margin_percent` | Gross margin % | ratio · percent | gross_margin ÷ total_revenue | startDate / active day | recruiterId |  | ✓ |
| `commission_credit` | Commission credit | sum · money | Σ gross margin × split% (100% to the recruiter if unsplit) | startDate / active day | commissionSplit.userId | ✓ | ✓ |

### Business development

| Id | Metric | Kind · unit | Formula | Dated on | Attributed to | Goal | Revenue |
|---|---|---|---|---|---|---|---|
| `deals_created` | Deals created | count · count | count(deals where createdAt in period) | createdAt | ownerId | ✓ |  |
| `deals_won` | Deals won | count · count | count(deals where stage = WON and closedAt in period) | closedAt | ownerId | ✓ |  |
| `deals_lost` | Deals lost | count · count | count(deals where stage = LOST and closedAt in period) | closedAt | ownerId |  |  |
| `deals_closed` | Deals closed | count · count | count(deals where stage in (WON, LOST) and closedAt in period) | closedAt | ownerId |  |  |
| `deal_win_rate` | Win rate | ratio · percent | deals_won ÷ deals_closed | closedAt | ownerId |  |  |
| `deal_value_won` | Won deal value | sum · money | Σ valueCents × rate(close month) of won deals | closedAt | ownerId | ✓ | ✓ |
| `pipeline_value` | Pipeline value | snapshot · money | Σ valueCents of deals open at t | createdAt | ownerId |  | ✓ |
| `weighted_pipeline_value` | Weighted pipeline | snapshot · money | Σ valueCents × probability of deals open at t | createdAt | ownerId |  | ✓ |

---

## 7. Goals

A goal targets one metric for one user or one team over a calendar period (week, month,
quarter, year on the workspace clock). Only metrics that are goalable (count and sum kinds),
where higher is better, and that break down by user can be goals (`isGoalMetric`). Revenue
metrics also need `report:revenue` to set or see.

| Term | Definition |
|---|---|
| Actual | The metric evaluated for the period, for the user (or the team's direct members) |
| Elapsed | Share of the period gone, 0–1 |
| Expected | target × elapsed (linear pace) |
| Pace ratio | actual ÷ expected |
| Status | `not_started` before the period; `achieved` once actual ≥ target; at period end `missed` if short; otherwise `on_track` (pace ≥ 100 %), `at_risk` (≥ 75 %) or `behind` |

The hourly notifier sends one at-risk warning per goal once half the period has gone (re-armed
when the target changes) and one summary after the period ends (within a 7-day grace), to the
user or the team leader, per the `goal_at_risk` / `goal_summary` preferences.

## 8. Performance

Measured with `pnpm --filter @talentflow/api perf:check` on the load workspace
(`pnpm db:seed && pnpm db:seed:load`: 100 000 candidates, 300 000 applications, 50 000
submissions, 20 000 interviews, 5 000 placements over three years), rollups backfilled,
single developer machine (Windows, Docker Postgres 16), 2026-12-19. "Cold" bumps the tenant's
cache version first, as any data change does.

| Check | Target | Measured |
|---|---|---|
| Executive dashboard, 12 widgets, cold | < 1.5 s | 540 ms |
| Executive dashboard, cached | < 300 ms | 112 ms |
| Recruiter scorecard, 12 months, cold | < 2 s | 1 185 ms |
| Submission funnel, 12 months, cold | < 2 s | 984 ms |
| Placements & fall-offs, 12 months, cold | < 2 s | 264 ms |
| Client scorecard, 12 months, cold | < 2 s | 954 ms |
| Revenue by client, 12 months, cold | < 2 s | 408 ms |
| Background XLSX export, 50 000 rows | < 60 s | 5.7 s |
