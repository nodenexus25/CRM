# TalentFlow — Phase 4 Verification

One section per module, appended as each module lands. Plan: [`PHASE-4-PLAN.md`](./PHASE-4-PLAN.md).

---

## Module 0 — Phase 3 gap fixes (2026-12-18)

### What shipped

| # | Gap | Fix | Proof |
|---|---|---|---|
| 1 | User timezone defaulted to `UTC`, free-text, not tenant-aware | Invite defaults to the workspace zone; migration backfills `UTC` users from their tenant; IANA-validated (`ianaTimezoneSchema`, 422 otherwise); searchable picker with browser suggestion on My profile. Notification preferences (`User.notificationPreferences`, merged per event) + profile card | `task-reminders.e2e-spec.ts` (invite zone, invalid zone → 422, preference merge) |
| 2 | No shared period logic | `packages/types/src/time.ts` — DST-safe periods, fiscal quarters/years, week start, comparisons, pacing, zoned formatting | `time.spec.ts` (9) |
| 3 | My Day bucketed by the UTC day | User's zone (tenant fallback); `dueLaterThisWeek` + "Later this week" column; header shows date + zone | `task-reminders.e2e-spec.ts` (UTC+14 day), `tasks.e2e-spec.ts` (31, unchanged expectations) |
| 4 | Reminders stored but never sent | `task-reminder` queue: delayed job `reminder-{taskId}-{epoch}`, claim-once on `reminderSentAt` + epoch, re-armed on move, cancelled on complete/delete, 5-min / 24 h reconciliation sweep, preference-aware in-app + email | `task-reminders.e2e-spec.ts` (real worker end-to-end, duplicate/stale/cancel/sweep/cross-tenant) |
| 5 | Email dates in the API host's local time | Addressee's zone (stored → country → tenant), `to`-matched; `{{interview.times}}` for differing clocks; `timezone` on candidates and contacts | `email-timezones.spec.ts` (3), `email.e2e-spec.ts` (22, incl. IST/EST preview) |
| 6 | "Hide-contact résumé" claimed but never rendered | `PdfRendererService` (Chromium, JS off, network blocked) + branded PDF from the structured record; tenant-policy default, stored choice, scrubbed free text; signed download that re-renders when missing | `submission-document.spec.ts` (4), `submissions.e2e-spec.ts` (25, incl. PDF text extraction) |
| 7 | Playwright cold-compile flake | `e2e/global-setup.ts` warms `/login`, `/signup`, `/dashboard` (cold dashboard compile measured at 7.2 s) | `pnpm --filter @talentflow/web test:e2e` 2/2 |

Phase 3's verification doc was corrected for the hide-contact over-claim, and its limitations 3 and 4
are marked closed.

### Schema

Two migrations: `20261218102855_phase4_m0_gap_fixes` (columns, reminder index, timezone backfill,
past reminders marked sent so the new scheduler cannot replay them) and
`20261218155705_phase4_m0_submission_document` (`Application.submissionHideContact`).

### Checks

| Check | Result |
|---|---|
| `pnpm typecheck` | green (5/5) |
| `pnpm lint` | green — 0 errors (warnings pre-existing) |
| `pnpm test` (unit) | green |
| API `test:e2e` (full) | 21 suites / 366 tests — 365 passed in the full run; the one failure (`jobs`) was a harness deadlock (below), 24/24 after the fix |
| Web `test:e2e` (Playwright) | 2/2 |

**Harness fix.** `AuditInterceptor` writes its audit row fire-and-forget after the response, so
a test's audit insert (FK lock on `users`) could still be in flight when the next test's
`TRUNCATE … CASCADE` took its exclusive locks — Postgres deadlock `40P01` in `jobs.e2e-spec.ts`,
reproducible in isolation. Pre-existing race, not introduced by Module 0. `truncateAll()` now
retries on `40P01` (up to 5 attempts, linear back-off); production code is unchanged.

### Known limitations carried forward

- ~~The other five BullMQ workers (`email`, `email-outbound`, `resume-parse`, `import`, `bulk`)
  have no `error` listener; only `task-reminder` does.~~ **Resolved** in the close-out (b).
- ~~`GET /applications/:id/submission` (and the new `/submission/document`) accept
  `application:read_own` without restricting the row to the caller's applications — pre-existing.~~
  **Resolved** in the close-out (a).
- No tenant logo in the PDF by design (server-side fetch of a tenant URL is an SSRF vector).
- ~~`task_assigned`, `goal_*`, `report_delivery`, `export_ready` preferences are stored but have no
  producer yet (Modules 4 and 6).~~ **Resolved**: `goal_*`, `report_delivery` and `export_ready`
  in Modules 4 and 6, `task_assigned` in the close-out (c).

---

## Module 1a — Revenue & BD primitives (2026-12-19)

| Area | What shipped | Proof |
|---|---|---|
| Deals | `Deal` CRUD (`/deals`, 6 endpoints), stages LEAD → WON/LOST with `closedAt`, probability, `_own` scope | `revenue-bd.e2e-spec.ts` |
| Commission splits | Per-placement splits by role and percentage (placement panel) | `revenue-bd.e2e-spec.ts` |
| Exchange rates | Monthly rates per currency pair (Settings → Currency); reports convert with the month's rate, else the latest earlier month, else 1.0 | `revenue-bd.e2e-spec.ts` |
| Email tracking | Open pixel, click redirect, unsubscribe page (a GET never unsubscribes; the form POSTs), bounce stub, opt-out list, tenant toggle | `revenue-bd.e2e-spec.ts` |

Migration `20261219090000_phase4_m1a_revenue_bd`. API e2e 15/15, Playwright `revenue-bd.spec.ts` 2/2.

## Module 1 — Metrics layer (2026-12-19)

One catalogue (`packages/types/src/metrics.ts`, documented in [`METRICS.md`](./METRICS.md)), a
live engine over fact SQL, daily rollups for additive metrics (`metrics` queue: nightly
trailing-90-day refresh, on-demand backfill), a Redis cache keyed by a per-tenant version that
writes bump, scope resolved from `report:view_*` at query time, and drill-down to the records
behind any number (`GET /metrics/:id/records`).

Migration `20261219100000_phase4_m1_metrics_rollups`. API e2e `metrics.e2e-spec.ts` 9/9 (live
vs rollup parity, scope, revenue gating, cross-tenant).

**Harness fix.** The last metrics test started a backfill and ended; the backfill transaction
outlived the app and held locks the next suite's `TRUNCATE` waited on for about 5 minutes. The
test now waits for coverage, and `resetDatabase()` / `createTestApp()` flush the test Redis so
no stale job runs against truncated data.

## Module 2 — Role dashboards (2026-12-19)

Widget renderer (KPI, trend, bar, funnel, leaderboard, donut, table, list), four system
dashboards (Recruiter, Recruiter Manager, Account Manager, Executive) picked by role, global
period / comparison / scope filters, drill-down drawer, custom dashboards on a 12-column grid
published to roles and teams, role defaults, TV mode.

Migration `20261219120000_phase4_m2_dashboards`. Unit `system-dashboards.spec.ts` 5/5, API e2e
`dashboards.e2e-spec.ts` 8/8, Playwright `dashboards.spec.ts` 2/2.

## Module 3 — Standard reports (2026-12-19)

`/reports` library of 15 declarative reports over the metrics layer: period, comparison, scope
and grouping filters, chart and table with totals, drill-down, saved filters, CSV / Excel / PDF
export (formula-injection safe, PDF rendered with JavaScript and network off). Client-facing
exports drop rates and margin by default.

- Export needs `report:export` and is audited (`EXPORT` / `Report`). One permission decorator
  per route: `RequirePermissions` and `RequireAnyPermission` share a metadata key, so stacking
  them silently kept only one. The run itself still enforces the view scope.
- The Export menu is hidden without `report:export`.

Unit `reports.spec.ts` 5/5; API e2e `reports.e2e-spec.ts` 10/10 (library flags, 404/422,
breakdown and comparison, own scope and 403 on wider scope, revenue columns hidden and
revenue-only report 403, client-safe, all three formats, audit). Playwright: scorecard run and CSV
download.

## Module 4 — Goals & targets (2026-12-19)

Goals per user or team per week / month / quarter / year on goalable metrics; bulk assign by
role, team or people (skip or overwrite); copy forward; pace and status as in `METRICS.md` §7;
hourly notifier (at-risk once after half the period, summary after the end), claim-once on
`atRiskNotifiedAt` / `summaryNotifiedAt`, honouring `goal_at_risk` / `goal_summary`. Pages
`/goals` (everyone with `goal:read`) and Settings → Goals (`goal:manage`).

Migration `20261219150000_phase4_m4_goals` (CHECKs: exactly one assignee, known period,
`target > 0`; unique per metric / period / start / assignee). Unit `goal-pace.spec.ts` 7/7; API
e2e `goals.e2e-spec.ts` 11/11 (parity with `/metrics/query`, 409 duplicate, 422 non-goalable,
foreign user 404, team goals, recruiter visibility and 403 on writes, revenue goals hidden with
`hiddenCount`, cross-tenant 404, bulk skip/overwrite, copy forward, notifier claim-once,
preferences). Playwright: set, see and remove a goal.

## Module 5 — Custom report builder (2026-12-19)

Seven entities (candidates, jobs, applications, interviews, placements, activities, deals) with a
whitelisted field registry. Identifiers come only from the registry, values are always bound,
every table and join carries a tenant predicate, scope is applied at query time, sensitive fields
need `report:revenue` / `candidate:view_pii`, runs have a `statement_timeout` and `app.tenant_id`
set locally. Screen 1 000 rows, direct export 5 000, background export 50 000. Saved reports are
private until shared to the workspace; only the owner edits; anyone can duplicate (private copy)
and pin.

Migration `20261219160000_phase4_m5_saved_reports`. Unit `report-builder.spec.ts` 6/6 (compiled
SQL shape); API e2e `report-builder.e2e-spec.ts` 8/8 (grouping and aggregates, filters and
buckets, a hostile value treated as data, unknown field 422, recruiter own scope and revenue 403,
viewer 403 and PII hidden, private → shared, owner-only edits, pin / duplicate, cross-tenant 404,
CSV and XLSX export, recruiter export 403). Playwright: build, run, save and delete.

## Module 6 — Exports & scheduled reports (2026-12-19)

| Area | What shipped |
|---|---|
| Background exports | `POST /exports` for a standard report, a saved report or an unsaved builder definition. Checked up front (403 / 404 / 422 before anything is queued), run in the `exports` worker **as the requester** with permissions resolved at run time, rendered to CSV / XLSX / PDF, stored in MinIO for 7 days, in-app and email notice per `export_ready`. Five-minute signed download links, audited. Hourly sweep deletes expired files. Page `/reports/exports` with live progress. |
| Schedules | Daily / weekly / monthly at a local time in the schedule's timezone (owner's by default); standard (rolling period only) or saved reports; recipients deduplicated; external recipients need `report:schedule_external` and are audited; skip if empty; pause / resume / send now / delivery history. Page `/reports/schedules`; "Schedule" on every report and saved custom report. |
| Delivery | `reports` worker sweeps every 5 minutes, claims each due slot by moving `nextRunAt` with a conditional update before sending, runs **as the owner**, one email per recipient (attached, or linked above 8 MB), `report_delivery` preference honoured for workspace users, owner notified in-app on failure, schedule paused when the owner is no longer active. |

Migration `20261219170000_phase4_m6_exports_schedules` (CHECKs on status, source, format,
frequency, timing). Unit `schedule-timing.spec.ts` 9/9 (`nextScheduleRun` daily / weekly /
monthly, year rollover, DST shift and spring-forward gap; schema rules). API e2e
`report-delivery.e2e-spec.ts` 10/10:

- builder export end to end: file downloaded from the signed link, no foreign rows, `export.ready` notification, audit
- standard report as Excel
- refused up front: no `report:export` 403, unknown report 404, custom period 422; cross-tenant 404 on read, download and list
- retention sweep → `EXPIRED`, download 422
- schedule on the owner's clock (`Every Monday at 08:00 (Asia/Kolkata)`), send now: one email per recipient with the CSV attached, history, `nextRunAt` unchanged
- external recipient 403 without `report:schedule_external`; allowed and audited with it; external email carries no app link
- runs in the owner's scope (a recruiter's schedule shows only their placements)
- owner-only edits, company-wide reporters may pause but not resume or send, timing re-validated, cross-tenant 404, delete
- due slot claimed once, empty report skipped, opted-out recipients skipped
- deactivated owner → delivery failed, schedule paused, nothing sent

Playwright: background export from a report → Ready on `/reports/exports` → delete; schedule
from the report → send now → history → delete.

**Bug found and fixed.** `PrismaService.asSystem()` returned the callback's result without
awaiting it when there was no ambient context. A bare Prisma query is a lazy thenable, so it ran
after the system scope closed and the tenancy extension (rightly) blocked it. Every worker read of
a tenant model through `asSystem()` hit this; earlier workers happened to query only unscoped
models or pass `async` callbacks. It now awaits inside the scope, as `runInTenant()` already did.

## Module 7 — Seed, performance, docs (2026-12-19)

### Seed

`pnpm db:seed` now finishes with `prisma/seed-phase4.ts` (deterministic, own PRNG):

| Data | Volume |
|---|---|
| Closed pipeline history over the last 12 months (rejected, withdrawn, placed), with stage history, interviews, offers and placements (perm fees and contract margins, some EUR/GBP, ~8 % fall-offs) | 205 applications, 23 placements |
| Activities by every recruiter and the account manager, month by month | 1 330 |
| Deals across all stages, won/lost with close dates | 35 |
| Monthly EUR→USD and GBP→USD rates | 28 |
| Commission splits (70/30 recruiter / account manager on history, 100 % on current) | 25 |
| Goals this month and quarter (submissions, calls, placements per recruiter; deals won; a team goal) | 11 |
| Custom dashboard "Delivery weekly" published to recruiters and the delivery team | 1 |
| Saved reports (fees by client, shared and pinned; a private candidates-by-source) | 2 |
| Weekly schedule "Monday recruiter scorecard" (PDF, Monday 08:00) | 1 |
| Rollup backfill for the last 400 days, queued for the API's `metrics` worker (deduplicated) | 1 job |

Ran three times in a row with identical output.

### Load and performance

`pnpm db:seed:load` (`prisma/seed-load.ts`, `INSERT … SELECT generate_series`) now adds the
reporting volume: 100 000 candidates, 300 000 applications, 50 000 submissions, 20 000
interviews and 5 000 placements over three years (~5 minutes). `pnpm --filter
@talentflow/api perf:check` (`prisma/perf-check.ts`) times the plan's targets against a running
API. All targets were met: results in [`METRICS.md`](./METRICS.md) §8 (dashboard 540 ms cold /
112 ms cached; 12-month reports 264–1 185 ms; 50 000-row XLSX in 5.7 s). The demo seed was
restored afterwards.

### Docs

- `ARCHITECTURE.md`: §4.2 corrected. The API does **not** set `app.tenant_id` per transaction,
  and it connects as the table owner, so RLS backs up only sessions that connect as
  `RLS_APP_ROLE` (and the report builder, which sets it locally). New §6b covers the reporting
  layer: metrics, builder SQL safety, exports and schedules, and the `asSystem()` fix.
- `METRICS.md`: §7 goals and pace, §8 performance.
- `ROADMAP.md`: Phase 4 ticked. `PHASE-4-PLAN.md`: modules 1a–7 marked done, with deviations.

### Fixes found by the final runs

- Builder: grouping by a non-date field still sent `granularity: 'month'`, which the API rejects
  (422 "Only dates can be bucketed"). So the first grouped run on a new report always failed.
  It is now sent only for date fields.
- `ConfirmDialog` renders its trigger as given. The dashboard "Delete" menu item (and the new
  exports and schedules lists) did not wrap it in `DialogTrigger`, so the confirmation never
  opened. Wrapped.
- Playwright: the scorecard test's CSV menu item became ambiguous once background exports were
  added to the same menu (`.first()`).

### Checks

| Check | Result |
|---|---|
| `pnpm typecheck` | green (5/5) |
| `pnpm lint` | green: 0 errors (warnings are the existing `consistent-type-imports` hints on Nest DI imports) |
| `pnpm test` (unit) | green: API 10 suites / 64 tests |
| API `test:e2e` (full) | **28 suites / 439 tests, all passed** (1 067 s) |
| Web `test:e2e` (Playwright) | **10/10** (auth 2, dashboards 2, revenue-bd 2, reports-goals 4) after the fixes above; the first run had 4 failures, all fixed |
| `pnpm build` | green (3/3), run on its own, never alongside e2e |
| Seed / load / perf | `db:seed` ×3 identical; `db:seed:load` ok; `perf:check` all within target |

### Known limitations carried forward

- **Open, Phase 5:** RLS backs up only sessions that connect as `RLS_APP_ROLE`. The API runs
  as the table owner, so isolation rests on the request context, the Prisma extension and
  explicit tenant predicates in raw SQL (see `ARCHITECTURE.md` §4.2). Switching the runtime
  role is a Phase 5 item.
- **Resolved (d), (e):** schedules still need a saved report (by design), but an unsaved draft
  now gets "Save the report first" in the builder and from the API. External recipients get no
  app link (by design, documented in `ARCHITECTURE.md` §6b) and a "Generated by TalentFlow for
  {workspace}" footer.
- By design: scheduled and background runs use the requester's or owner's access **at run
  time**. A schedule whose owner loses reporting access fails (owner notified) rather than
  sending less.
- **Resolved (c):** `task_assigned` now has a producer.
- The `v0.4.0` tag is created on `main` after the Phase 4 PR merges.

---

## Phase 4 close-out (2026-12-22)

Carried-forward issues that should not wait for Phase 5. One commit each, all with tests.

| # | Issue | Fix | Proof |
|---|---|---|---|
| a | **Submission `_own` scope (security).** Only the list was scoped. A caller without `application:read_all` could open, download, transition, give feedback on or send **any** submission in the workspace by id. | One predicate (owner, creator, submitter, or assigned to the job's recruiters) guards the list and every single-record path (`detail`, document, `submit`, status, feedback). Another recruiter's submission is now a 404, never a 403 that would confirm it exists. Metric and report drill-downs were already scoped by `report:view_*` on `submittedById`, and the builder by owner/creator. | `submissions.e2e-spec.ts` +4: every read/write 404s and nothing is written; a draft cannot be sent; the list excludes it while an `_all` reader sees both; job assignment and "sent by me" grant access |
| b | **Worker error handling.** Five workers had no `error` listener (an unhandled event is fatal in Node), and none recorded permanent failures. | All ten workers forward `error` and `failed` to `WorkerFailureService`. Retries log as warnings and the final attempt as an error, with queue, job id, name, tenant and `attempt=n/max` only (no payload; error text redacted for emails, phone numbers and credentials). The final failure goes to `dead_letter_jobs` (platform model, migration `20261222100000_phase4_dead_letter_jobs`). **Platform → Failed jobs** (`/admin/failed-jobs`, `GET /admin/dead-letters`, `POST …/:id/resolve`) behind a new `SuperAdminGuard`. | `worker-failures.e2e-spec.ts` 3/3 (real `email` worker; 2 retry warnings + 1 error, dead-lettered at 3/3, recipient in no log line or row; single attempt; tenant admin 403, super admin sees other workspaces, resolves, 404). `worker-failure.spec.ts` 3/3 (redaction) |
| c | **"Task assigned" had no producer.** | `TaskNotificationsService`: in-app and/or email per `task_assigned` (in-app on, email off by default) when a task is created for, or reassigned to, someone else, with the due date on the assignee's clock. Nothing when assigning to yourself, keeping the same assignee or unassigning. Never fails the task write. New `task-assigned` template. | `task-reminders.e2e-spec.ts` +4 (create, email opt-in, muted, self-assign, reassignment rules) |
| d | **Scheduling an unsaved builder draft.** The button was hidden and the API answered with a generic discriminator error. | The builder shows Schedule on drafts (`aria-disabled`, tooltip) and explains "Save the report first…" instead of opening the dialog. The API returns 422 on `source` with the same `UNSAVED_REPORT_SCHEDULE_MESSAGE`. | `schedule-timing.spec.ts` +1, `report-delivery.e2e-spec.ts` +1 (422, nothing created), Playwright builder flow |
| e | **External schedule recipients.** | Template gets an explicit `external` flag: no app link (by design: no account, and it would expose app URLs) and the footer "Generated by TalentFlow for {workspace}. Sent on behalf of {owner}". Documented in `ARCHITECTURE.md` §6b. | `report-delivery-template.spec.ts` 2/2 (rendered, both audiences), `report-delivery.e2e-spec.ts` (flag per recipient) |

**Playwright harness.** The first full run timed out twice on cold `next dev` compiles of
`/reports` and `/reports/schedules` (4–12 s each, inside 60 s tests), and one run lost the
Playwright-spawned API mid-run ("Failed to fetch"; not reproduced against a logged API, which
reported no errors). Global setup now also warms the reporting, goals and deals routes. The new
draft-schedule step clicks with `force`, because Playwright treats `aria-disabled` as disabled.

### Checks (run one after another, never concurrently)

| Check | Result |
|---|---|
| `pnpm typecheck` | green (5/5) |
| `pnpm lint` | green: 0 errors (warnings are the existing `consistent-type-imports` hints) |
| `pnpm test` (unit) | green: API 12 suites / 70 tests |
| `pnpm build` | green (3/3) |
| API `test:e2e` (full) | **29 suites / 451 tests, all passed** (1 722 s) |
| Web `test:e2e` (Playwright) | **10/10** after the harness fixes above (first full run 8/10, both cold-compile timeouts) |
