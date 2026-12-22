# TalentFlow — Phase 4 Plan (Dashboards, Reports & Goals)

Status: **complete** (2026-12-19, verified — see [`PHASE-4-VERIFICATION.md`](./PHASE-4-VERIFICATION.md)) · owner: full-stack · depends on: Phase 3 (verified — see
[`PHASE-3-VERIFICATION.md`](./PHASE-3-VERIFICATION.md))

The analytics agency owners and managers buy the product for. Every number on every surface —
dashboard widget, standard report, goal, custom report, export, scheduled email — comes from **one
metrics layer** where each KPI is defined exactly once.

Legend: `[x]` done · `[~]` in progress · `[ ]` pending

---

## 0. Gate check (2026-11-24)

| Gate | Result |
|---|---|
| Working tree | clean, `main` == `origin/main` (`c74a96b`) |
| `pnpm typecheck` / `lint` / `test` | green (lint 0 errors) |
| `pnpm build` | green |
| `pnpm test:e2e` | **API green; Playwright flaked once** — `toHaveURL(/\/dashboard/)` exceeded the 5 s default while `next dev` cold-compiled `/dashboard`; passes 2/2 on rerun. Fixed in Module 0 (#7). |

### 0.1 Assumptions in the Phase 4 brief that do not hold

The brief refers to several things as existing. They do not, so Phase 4 builds them (minimal,
documented) instead of reusing them:

| Brief assumes | Reality | Phase 4 action |
|---|---|---|
| "the Chromium PDF renderer from Phase 3" | No PDF generation exists anywhere | New `PdfRendererService` on `playwright-core` (reuses the Chromium Playwright already installs; `CHROMIUM_EXECUTABLE_PATH` override). Module 0. |
| Phase 3 branded submission resume (hide-contact) | `POST /applications/:id/submit` never renders a resume; `hideContact` only changes the audit text. `PHASE-3-VERIFICATION.md` over-stated this. | Render a branded, optionally contact-free resume PDF on submit, store it, attach it to the submission. Module 0 (#6). Phase 3 doc corrected. |
| BD deals (pipeline, weighted value, win rate) | No `Deal` model | New `Deal` model + CRUD API + `/deals` list (Module 1a) |
| Commission splits | No model | New `CommissionSplit` (placement × user × role × %) + placement panel editor (Module 1a) |
| Email opens / clicks / bounces / opt-outs, "tracking toggle" | Only `EmailMessage.openedAt` (never written) | Open pixel + click redirect + unsubscribe link (signed tokens, public routes), tenant `emailTracking` toggle, `EmailOptOut`, bounce webhook stub (Module 1a) |
| Notification preferences | None | `User.notificationPreferences` (Json, Zod-validated) + My profile UI (Module 0) |
| User timezone | `User.timezone` exists but defaults to `"UTC"` and is not tenant-aware | Default to tenant timezone, backfill, profile editor (Module 0) |

---

## 1. Data architecture

### 1.1 One fact source per metric

Every countable/summable KPI is a **fact source**: a parameterised SQL statement that yields one
row per contributing record —

```
(recordId, occurredAt, userId, clientId, jobId, source, jobType, teamId, value, count)
```

- **Live query** = aggregate the fact source over `[start, end)` with scope + filters.
- **Rollup** = the *same* fact source aggregated per tenant-local day and dimension set into
  `metric_daily`.
- **Drill-down** = the same fact source returning `recordId`s.

Because the three read paths share one SQL definition, live == rollup == drill-down count *by
construction*; a consistency test asserts it for every additive metric.

Metric kinds:

| Kind | Example | Rollup |
|---|---|---|
| `count` | submissions, calls logged | additive — `sum(count)` |
| `sum` | placement fees, gross margin | additive — `sum(value)` |
| `average` | time to fill (days) | additive pair — `sum(value) / sum(count)` |
| `ratio` | submission → interview % | derived from two additive metrics |
| `distinct` | candidates contacted | **live only** (not additive across days) |
| `snapshot` | open jobs, active contractors | **live only**, evaluated at period end (trends via `generate_series`) |

### 1.2 Time

- All bucketing happens in Postgres: `(col AT TIME ZONE 'UTC') AT TIME ZONE $tz` → DST-safe.
- Personal views use the user's timezone; tenant/team views use the tenant's.
- Periods: `today`, `yesterday`, `this_week`, `last_week`, `this_month`, `last_month`,
  `this_quarter`, `last_quarter`, `this_year`, `last_year`, `custom`. Week start from
  `settings.weekStartsOn` (Mon default); quarter/year honour `settings.fiscalYearStartMonth`.
- Comparison: `previous_period` (same length, immediately before) or `same_period_last_year`.
- One shared utility, `packages/types/src/time.ts`, built on `date-fns` + `@date-fns/tz` —
  used by API, web and tests.

### 1.3 Rollups, freshness, cache

- `metric_daily (tenantId, metricId, day, userId, clientId, jobId, source, jobType, valueSum, countSum)`
  — dimensions use `''` sentinels so the unique key is total. Team is derived from `userId` at
  read time (team membership changes must not require a recompute).
- `metric_rollup_state (tenantId, coveredFrom, coveredTo, lastFullRefreshAt)`.
- BullMQ `metrics` queue:
  - **incremental** — relevant writes enqueue `refresh:{tenant}:{day}` (deduplicated jobId, 30 s
    delay ≈ debounce); placement/rate/exchange-rate edits enqueue the affected range;
  - **nightly** — full recompute of the last 90 days for every tenant (02:30 tenant-agnostic UTC);
  - **backfill** — on demand (admin endpoint + seed).
- Read path: days fully before *today* that lie inside `[coveredFrom, coveredTo]` read
  `metric_daily`; everything else (today, uncovered history) reads live. Tenants below
  `METRICS_LIVE_ROW_THRESHOLD` applications read live entirely.
- Redis response cache: key `metrics:{tenant}:{version}:{hash(query+scope)}`, 5 min TTL; the
  tenant `version` counter is bumped on every rollup refresh, so invalidation is O(1).

### 1.4 Scope (never leak through aggregates)

Each metric names exactly **one attribution user field** (e.g. submissions → `submittedById`,
placements → `recruiterId`, calls → `createdById`, commissions → `CommissionSplit.userId`).

| Permission | Scope | Rows included |
|---|---|---|
| `report:view_own` | own | attribution user = caller |
| `report:view_team` | team | attribution user ∈ members of teams the caller leads (incl. descendant teams) ∪ caller |
| `report:view_all` | tenant | all |
| `report:revenue` | — | additionally required for every `sensitive` metric (fees, revenue, margin, commissions, deal value) |

Scope is applied **inside** the fact query (never post-filtered), and breakdowns by user are
restricted to users within scope. Snapshot metrics apply the same attribution field.

### 1.5 Currency

`settings.currency` is the reporting currency. `ExchangeRate (tenantId, month, fromCurrency,
toCurrency, rate)` holds tenant-managed monthly rates (provider stub interface
`ExchangeRateProvider` for later). Money facts convert at the **placement start-month** rate
(fallback: latest earlier month, then 1.0 with a `missingRate` flag surfaced in drill-down).
Drill-down shows original amount + currency.

### 1.6 Staffing revenue model

- Rates are normalised to **weekly** amounts via `ratePeriod` (`HOURLY × hoursPerWeek`,
  `DAILY × 5`, `MONTHLY × 12/52`, `ANNUAL / 52`); `settings.hoursPerWeek` default 40.
- Daily gross margin of an active contract = `(bill − pay − pay × burden%) × weekly / 7` for each
  calendar day the placement is active (`startDate ≤ day < endDate`, status not `CANCELLED`/
  fall-off). Proration across month boundaries falls out of the per-day facts.
- `Placement.burdenPercent` (nullable) falls back to `settings.defaultBurdenPercent` (default 0).
- Direct-hire revenue = `feeCents` booked on `startDate` (fallback `createdAt`).

---

## 2. Schema changes (one migration per module)

| Module | Change |
|---|---|
| 0 | `User.notificationPreferences Json`, `Task.reminderSentAt`, `Candidate.timezone`, `ClientContact.timezone`, `Application.submissionDocumentKey`, `Application.submissionHideContact` (+ backfill `User.timezone` ← tenant timezone; past reminders marked sent) — two migrations |
| 1a | `Deal`, `CommissionSplit`, `ExchangeRate`, `EmailOptOut`, `EmailMessage.clickedAt/bouncedAt/trackingToken`, `Placement.burdenPercent`, enums `DealStage`, `CommissionRole` |
| 1 | `MetricDaily`, `MetricRollupState` |
| 2 | `Dashboard` (owner, visibility, publishedToRoles[], publishedToTeams[], isDefaultForRoles[], layout, widgets) |
| 4 | `Goal` (metric, user/team, period, target, at-risk / summary notified markers) |
| 5 | `SavedReport` (definition Json, visibility, owner) |
| 6 | `ExportJob`, `ReportSchedule`, `ReportDelivery` |

Every new tenant-owned table goes into `TENANT_MODELS` **and** `rls.sql`; every new enum gets an
enum-parity entry. Tenant settings gain `fiscalYearStartMonth` (1), `hoursPerWeek` (40),
`defaultBurdenPercent` (0), `emailTracking` (false).

## 3. Permissions (101 → 115)

`report:revenue`, `report:build`, `report:schedule`, `report:schedule_external`,
`dashboard:manage`, `goal:read`, `goal:manage`, `deal:read`, `deal:create`, `deal:update`,
`deal:delete`, `exchange_rate:manage`, `commission:read`, `commission:manage`. Wired into the six
role templates (revenue/commission/external-schedule ⇒ Tenant Admin + Recruiter Manager only) and
granted to existing tenants' **system** roles by a data migration (custom roles are left alone).

---

## 4. Modules & order of work

Each module ends with: API e2e (cross-tenant 404 + `_own` scope), a Playwright happy path,
verification probes, ROADMAP ticked, a section appended to `PHASE-4-VERIFICATION.md`, and a
commit `Phase 4 / Module N: …`. `pnpm build` and `pnpm test:e2e` are never run concurrently.

### Module 0 — Phase 3 gap fixes `[x]`
1. `[x]` User timezone (tenant default on invite, backfill migration, searchable IANA picker with
   browser suggestion on My profile; invalid zones → 422). Notification preferences card on My
   profile (per event × in-app / email, merged per event server-side).
2. `[x]` Shared DST-safe time utility (`packages/types/src/time.ts`) + `ianaTimezoneSchema`;
   `common/utils/user-calendar.ts` resolves a user's zone / week start / fiscal month.
3. `[x]` My Day in the user's timezone (user zone wins; tenant only as fallback); adds
   `dueLaterThisWeek` and a "Later this week" column; header shows the date + zone.
4. `[x]` Task reminders — queue `task-reminder`, one delayed job per reminder. *Deviation:* job id
   is `reminder-{taskId}-{epoch}` (BullMQ rejects `:` in custom ids outside a legacy 3-part
   form). Claim-once `updateMany … WHERE reminderSentAt IS NULL AND reminderAt = <epoch>`;
   moving a reminder re-arms `reminderSentAt`; complete/delete cancel; 5-min sweep (job
   scheduler, not registered under `NODE_ENV=test`) delivers anything unclaimed from the last
   24 h; honours `task_reminder` preferences; `task-reminder` email template.
5. `[x]` Email dates on the addressee's clock (`email-timezones.ts`: stored zone → country →
   tenant; `to` picks candidate vs contact, preview accepts `to` too) as
   `Thu, 3 Dec 2026, 10:00 AM IST`; new `{{interview.times}}` shows both sides only when they
   differ. `timezone` editable on candidates and contacts (API + forms).
6. `[x]` `PdfRendererService` (`infra/pdf`, `playwright-core` pinned to the web app's Playwright
   so they share one Chromium; JS off, network blocked) + branded submission PDF built from the
   structured candidate record. Hide-contact now defaults to the tenant policy
   (`hideCandidateContactOnSubmission`), is stored (`Application.submissionHideContact`), omits
   contact fields and scrubs free text. Rendered after commit (failure never undoes a submit);
   `GET /applications/:id/submission/document` returns a signed link, re-rendering if missing.
   *Deviation:* no tenant logo in the PDF — fetching a tenant-supplied URL server-side is an
   SSRF vector; the header uses the workspace name in the brand colour.
7. `[x]` Playwright cold-compile flake: `e2e/global-setup.ts` warms `/login`, `/signup` and
   `/dashboard` (cold `/dashboard` compile measured at ~7 s) + 45 s post-auth URL waits.

### Module 1a — revenue & BD primitives `[x]`
Deals (CRUD + `/deals`), commission splits (placement panel), exchange rates (Settings →
Currency), email tracking (pixel, click, unsubscribe, bounce stub, tenant toggle).

### Module 1 — Metrics layer `[x]`
`packages/types/src/metrics.ts` catalogue (id, label, description, formula, kind, unit, entity,
date field, attribution, dimensions, filters, permission, sensitive) + API `metrics` module
(fact registry, live engine, rollup engine, scope resolver, currency converter, cache) +
`GET /metrics/query`, `GET /metrics/:id/records` (drill-down), `POST /metrics/backfill`.
Catalogue (≈55 metrics) — see `docs/METRICS.md` for formulas.

### Module 2 — Role dashboards `[x]`
Widget renderer (KPI, trend, bar, funnel, leaderboard, donut, table, list), four system
dashboards (Recruiter, Recruiter Manager, Account Manager, Executive), global filters, drill-down
drawer + list-page deep links, custom dashboards on `react-grid-layout`, publish to roles/teams,
role defaults, TV mode.

### Module 3 — Standard reports `[x]`
`/reports` library of the 15 reports, each a declarative definition over the metrics layer (+
record tables where needed): filters, chart + table, totals, comparison, drill-down, saved
filters, CSV/XLSX/PDF export. Client scorecard PDF excludes rates/margin by default.

### Module 4 — Goals & targets `[x]`
Goals per user/team per period on countable metrics; bulk assign to role/team; copy forward;
pace (`on_track` ≥ 100 % of expected-to-date, `at_risk` ≥ 75 %, else `behind`); mid-period
at-risk + period-end notifications; Settings → Goals.

### Module 5 — Custom report builder `[x]`
Whitelisted field registry → parameterised SQL (identifiers only from the registry, values bound),
tenant predicate on every joined table, scope at query time, sensitive fields behind permissions,
`statement_timeout`, 1k-row screen / 50k-row export limits; save/duplicate/share/pin.

### Module 6 — Exports & scheduled reports `[x]`
CSV/XLSX (exceljs)/PDF (renderer) for every report and builder result; large exports via BullMQ
with progress + notification + 7-day expiring MinIO links; schedules (daily/weekly/monthly in the
scheduler's timezone), internal recipients by default, audited external recipients, skip-if-empty,
pause/resume, run now, delivery history.
*Deviations:* direct (synchronous) downloads of custom reports stop at 5 000 rows so a request
never holds a connection for minutes; the background export goes to 50 000. Schedules cover
standard and saved reports (an unsaved builder draft has nothing stable to schedule). Files
over 8 MB are linked (7-day signed URL) rather than attached.

### Module 7 — Seed, performance, docs `[x]`
12 months of history, goals, dashboards, saved reports, a schedule, rollup backfill; load tenant
(100k candidates / 300k applications / 50k submissions / 20k interviews / 5k placements over 3
years); targets — dashboard < 1.5 s cold / 300 ms cached, reports < 2 s for 12 months, 50k-row XLSX
< 60 s; `METRICS.md`, `ARCHITECTURE.md`, `PHASE-4-VERIFICATION.md`, tag `v0.4.0`.
*Status:* all targets met (`METRICS.md` §8). The `v0.4.0` tag is left for the release owner.

---

## 5. New dependencies

| Package | Where | Why |
|---|---|---|
| `date-fns`, `@date-fns/tz` | `packages/types` | DST-safe zoned periods |
| `playwright-core` | `apps/api` | Chromium PDF rendering |
| `react-grid-layout` | `apps/web` | custom dashboard layout |
| `exceljs` | `apps/api` | already present |
| `recharts` | `apps/web` | already present |
