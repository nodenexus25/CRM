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

- The other five BullMQ workers (`email`, `email-outbound`, `resume-parse`, `import`, `bulk`)
  have no `error` listener; only `task-reminder` does.
- `GET /applications/:id/submission` (and the new `/submission/document`) accept
  `application:read_own` without restricting the row to the caller's applications — pre-existing.
- No tenant logo in the PDF by design (server-side fetch of a tenant URL is an SSRF vector).
- `task_assigned`, `goal_*`, `report_delivery`, `export_ready` preferences are stored but have no
  producer yet (Modules 4 and 6).
