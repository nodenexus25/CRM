# Phase 5 — Verification

SaaS, billing and launch. One section per module, appended as each lands. Numbers marked
**local** were measured on the development machine (Windows 11, Docker Desktop, Postgres 16
in a container), not on staging.

---

## Gate (2026-12-22)

Branch `phase-5` from `main` @ `d2dbaa7` (tag `v0.4.0`); working tree clean before any change.

| Gate | Result |
|---|---|
| `pnpm typecheck` | ✅ 5/5 packages |
| `pnpm lint` | ✅ 0 errors (warnings: types 3, api 272, web 1 — unchanged from Phase 4) |
| `pnpm test` | ✅ 12 suites, 70 tests |
| `pnpm build` | ✅ 3/3 |
| `pnpm test:e2e` | The gate run was interrupted when the machine's Docker session ended. The same tree (`main` = `3245331` + merge) passed 451/451 API e2e and Playwright 10/10 earlier the same day (PHASE-4-VERIFICATION.md, close-out). Module 0 re-runs the full suite under the new restricted role, which is the stronger check. |

Inputs read: ARCHITECTURE.md, ROADMAP.md, PHASE-4-VERIFICATION.md, `schema.prisma`
(Tenant / Plan / Subscription / Invoice), `tenant-models.ts`, `rls.sql`, the permission
catalogue, the super admin area (Failed jobs only) and `docker-compose.yml`.
- `SECURITY.md` did not exist; it was created in Module 0.
- `PARSER-V2-VERIFICATION.md` does not exist.

---

## Module 0 — Security debt (2026-12-22)

### What shipped

- **Three database roles.** All three are NOSUPERUSER and NOBYPASSRLS (docs/SECURITY.md §2).
  - `talentflow_migrator` owns the schema and runs migrations, `rls.sql` and the seed.
  - `talentflow_app` is the runtime role for every request and job: DML only, owns nothing, no CREATE.
  - `talentflow_system` serves `prisma.asSystem()` through a new `system_access` policy, and Postgres logs every write it makes (`log_statement = 'mod'`).
  - The bootstrap superuser is used only by `pnpm db:roles`.
- **Provisioning.**
  - `prisma/setup-roles.ts` (`pnpm db:roles`) is idempotent. It creates or updates the roles, transfers ownership object by object, and grants DML plus default privileges.
  - `docker/initdb/20-roles.sql` does the same for fresh volumes.
  - `prisma/with-migrator.ts` runs Prisma CLI commands as the migrator.
  - `migrate dev` / `reset` are dev-only. They run as the admin, because the shadow DB needs `CREATE EXTENSION vector`, and hand ownership back afterwards.
- **`app.tenant_id` on every statement.** `PrismaService` has an app pool and a system pool.
  - `client` and `raw` resolve per call: system pool inside `asSystem()`, app pool otherwise.
  - The tenancy extension is now top-level `query.$allOperations`. In a tenant context, outside a transaction, each statement runs as `[set_config('app.tenant_id', $1, true), statement]`. This covers model calls, raw SQL, and platform models whose includes reach tenant tables.
  - `$transaction` is wrapped: interactive transactions set the GUC first, and batches get it prepended.
  - Statements inside a transaction are detected through `__internalParams.transaction`.
  - A client reference captured before `asSystem()` is re-dispatched to the system pool.
- **Config.**
  - `DATABASE_URL` (app), `DATABASE_SYSTEM_URL` (system; required in production, refused at boot if missing), `DATABASE_MIGRATION_URL` and `DATABASE_ADMIN_URL`.
  - `RLS_APP_ROLE` was removed.
- **Test harness.**
  - The API under test connects as `talentflow_app_test` / `talentflow_system_test`. Fixtures and truncation use the migrator.
  - `prisma/test-db.ts` reuses `setupRoles` + `applyRls` + `verifyRls`.
- **Checks.**
  - `pnpm db:check-rls` (`apply-rls.ts --check`, also in CI) fails on:
    - a `TENANT_MODELS` table missing from `rls.sql`;
    - an unclassified `tenantId` table;
    - a missing policy;
    - a runtime role that owns relations or bypasses RLS;
    - any probe row visible with no tenant or an unknown tenant.
  - `test/database-roles.e2e-spec.ts` (10 tests) asserts through the app's own `PrismaService`:
    - the restricted role is used, owns 0 relations and cannot run DDL;
    - a raw `count(*)` with no tenant returns **0**;
    - tenant raw queries see only that tenant;
    - interactive and batch transactions are bound;
    - rollback is atomic (pins the `__internalParams` detection);
    - a cross-tenant raw `INSERT` is rejected by RLS;
    - `asSystem()` runs as the system role and sees all tenants;
    - captured references are re-dispatched;
    - the GUC never leaks onto a pooled connection.
- **CI.** `.github/workflows/ci.yml` has three jobs.
  - `checks`: typecheck, lint, unit, build, then `pnpm audit --prod --audit-level high`.
  - `secrets`: gitleaks with `.gitleaks.toml`, redacted.
  - `e2e`: pgvector, Redis and MinIO services; roles from `docker/initdb`; `db:deploy`, `db:rls`, `db:check-rls`; then the full API e2e.
- **Dependencies.** `pnpm audit` went from 1 critical + 14 high to 0 critical + 0 high, with 1 high ignored with rationale.
  - nodemailer 6 → 10.
  - `pnpm.overrides` for cross-spawn, postcss (Next's nested copy), multer, unzipper, deepmerge-ts and effect.
  - `GHSA-mrhx-c7xc-m3w5` (zod ≤ 4.6.5) is accepted: the fix is the zod 3 → 4 major, and the 100 kB JSON body cap bounds the exposure. It is documented in SECURITY.md §8 and tracked for Phase 6.
- **Docs.**
  - `docs/SECURITY.md` is new: roles, every `asSystem()` call site with its reason, auth, SAQ-A, secrets, supply chain.
  - ARCHITECTURE §4.2 is rewritten (layer 3 now binds).
  - docker-compose comments and the ROADMAP are updated.

### Checks

| Check | Result |
|---|---|
| `pnpm db:roles` / `db:deploy` / `db:rls` | ✅ "RLS OK: 66 tenant tables, both policies live; talentflow_app is bound and sees nothing without app.tenant_id." |
| `test:db:setup` | ✅ roles provisioned; RLS applied **and verified** on `talentflow_test` |
| Full API e2e **as `talentflow_app_test`** | ✅ **29 suites, 451/451**. Nothing broke: every request path already ran inside a tenant context, and every cross-tenant path already went through `asSystem()`. |
| `database-roles.e2e-spec.ts` | ✅ 10/10. The first run failed 3 tests because the spec's own helper returned a lazy Prisma promise outside the context; fixed in the helper. |
| `pnpm db:seed` (as migrator) | ✅ |
| typecheck / lint / unit after the dependency upgrades | ✅ 5/5 · 0 errors · 70/70 |
| `pnpm audit --audit-level high` | ✅ 0 high / 0 critical (1 ignored, documented) |

### Cost of binding RLS (local)

`pnpm --filter @talentflow/api db:rls-overhead`: 300× `candidate.findMany(take 25)` on the demo tenant.

| Path | p50 | p95 |
|---|---|---|
| A. owner, no RLS (how Phase 4 ran) | 9.02 ms | 14.95 ms |
| B. app role, `set_config` batch per statement | 13.32 ms | 18.52 ms |
| C. app role, inside one interactive transaction | 8.22 ms | 10.43 ms |

That is about **+4.3 ms per standalone statement locally**: four round trips (BEGIN, set_config,
query, COMMIT) to Docker Desktop's VM network instead of one. Same-AZ production round trips are
about 0.3 ms, so expect about 1 ms. Statements inside a transaction pay nothing. The k6 run in
Module 6 measures the end-to-end effect against the p95 targets.

### Known limitations

- `exports.process`, `report-delivery.deliver` and `loadMetricsSettings` use `asSystem()`
  although they know the tenant id. They are correct, but they could be narrowed to
  `runInTenant` (SECURITY.md §3); tracked for Phase 6.
- RLS stays `NO FORCE`, so the owner (migrator) bypasses it for the seed and fixtures. Set
  `RLS_FORCE=true` only when the owner never reads tenant data at runtime, which is already
  the case.

---

## Module 1 — Plans, entitlements & usage metering (2026-12-23)

### What shipped

- **Versioned catalogue.** `plan-catalog.ts` defines Starter, Growth, Pro (self-serve) and Enterprise (by quote).
  - Each plan has INR and USD prices; annual is two months free. Every plan also carries 10 limits, 10 features, overage policies and audit retention.
  - `syncPlanCatalog` runs at API boot and from the seed. It content-hashes each definition and creates version n+1 only when the definition changed. Subscriptions point at the version they bought (`Subscription.planVersionId`).
  - Add-on packs: +500 AI parses, +50 GB storage, +1,000 emails a day.
  - **Prices are placeholders** (LAUNCH-CHECKLIST.md §Pricing).
- **`EntitlementService`** computes effective entitlements = plan version ⊕ unexpired overrides ⊕ active add-ons.
  - Results are cached in Redis. The TTL is capped at the next time-based change (trial end, grace end, override expiry).
  - API: `can`, `limit`, `usage`, `assertFeature`, `assertWithinLimit`, `view`.
  - A workspace without a subscription (the platform workspace, legacy fixtures) is *unmanaged*: no limits.
- **Enforcement.**
  - `EntitlementsGuard` (global, after `PermissionsGuard`):
    - read-only workspaces answer **402 `WORKSPACE_READ_ONLY`** on every non-GET outside `@AllowWhenReadOnly()` (auth, own profile, notifications, exports, report runs, billing);
    - `@RequiresFeature` answers **402 `FEATURE_NOT_IN_PLAN`** with the cheapest plan that has the feature. It covers report builder, custom dashboards, scheduled reports, deals and commissions, and only writes and feature screens, never reads.
  - Limits are checked in services just before the write and answer **402 `PLAN_LIMIT_REACHED`** with `{ key, limit, usage, upgradeTo }`:
    - seats on invite and reactivate;
    - active jobs on create and on status change;
    - candidates on create, résumé intake and import (the whole file is counted);
    - storage on upload;
    - emails a day on send;
    - scheduled reports on create and resume;
    - custom dashboards on create.
  - At the AI parse limit, uploads still parse with the offline parser.
- **Metering.** `UsageService.record` writes idempotent `usage_events` (unique per `(tenant, idempotencyKey)`) and bumps the period counter in the same transaction.
  - Level limits (seats, jobs, candidates, storage, schedules, dashboards) are counted live, so they cannot drift.
  - Warnings go out at 80 % and 100 %, once per key and period (`usage_alerts`), in-app and by email to `billing:manage` holders.
- **Super admin overrides.** `POST/GET/DELETE /admin/tenants/:id/overrides`: raise a limit, toggle a feature, or extend a trial.
  - A reason is required and an expiry is optional.
  - Each change is audited in the customer's own audit log.
- **Web.**
  - `useEntitlements()`, Settings → Plan & billing (plan, usage meters, plan comparison in INR/USD, monthly/annual).
  - An access banner shows when the workspace is read-only, suspended or near the end of its trial.
  - An upgrade prompt explains any 402, wherever it came from.

### Checks

| Check | Result |
|---|---|
| typecheck / lint / unit / build | ✅ 5/5 · 0 errors · 102/102 (incl. `entitlements.spec.ts`) · 3/3 |
| `test/entitlements.e2e-spec.ts` (15 tests, incl. a walk of **every GET route** of a read-only Starter workspace at limit 0, which must never answer 402) | ⏳ written, **not yet run** (Docker was not running on this machine during the session) |
| Playwright `billing.spec.ts` (plan, meters, comparison) | ⏳ written, not yet run (same reason) |

---

## Module 2 — Billing & payments (2026-12-23)

### What shipped

- **`PaymentProvider`** has three implementations over plain `fetch`, with no SDK.
  - **Razorpay** (INR): Subscriptions, plus Payment Links for add-ons.
    - Each seat count is a Razorpay plan, created on demand and cached, because Razorpay prices `amount × quantity`.
    - Cancellation is *deferred*, because Razorpay cannot undo a cycle-end cancel: we keep the flag ourselves and send the cancel in the last day of the period.
  - **Stripe** (USD): Checkout, Billing and the Customer Portal.
  - **Fake**: dev and tests only, refused in production. It plays the hosted page at `/billing/fake-checkout` and sends HMAC-signed webhooks through the real endpoint.
  - Routing: INR → Razorpay, else Stripe, else fake. Each is switchable by env.
- **Webhooks.** `POST /billing/webhooks/:provider`.
  - The raw-body signature is verified (Stripe with a 5-minute replay window). Rotated secrets are accepted as a list.
  - Each event is stored once (`(provider, eventId)` unique) with personal and payment fields stripped, then queued on `billing` (5 attempts, exponential, then dead-lettered).
  - Events are applied under a per-workspace advisory lock. An event older than `providerUpdatedAt` never moves a subscription, but an older *payment* is still invoiced.
  - Super admin: `GET /admin/billing/webhooks`, `POST …/:id/replay`, `GET /admin/billing/drift`.
- **Lifecycle**, hourly and idempotent (`remindersSent`):
  - trial reminders on days 7, 11 and 13, then "trial ended";
  - dunning on days 3 and 6, then read-only after the 7-day grace;
  - read-only for 30 days → suspended (`suspendedReason = 'billing'`). Admins can still sign in, pay and export; everything else answers 402 `TENANT_SUSPENDED` (`@AllowWhenSuspended`);
  - suspended for 90 days → deletion scheduled with 14 days' notice (the deletion itself is Module 4);
  - scheduled downgrades apply on their date.
  - A payment restores the workspace.
- **Reconciliation**, nightly: each paid subscription is compared with its provider.
  - Status, period end and the cancel flag are fixed and recorded.
  - A seat mismatch is flagged for a person (`billing_drift`).
- **Self-serve billing** (`/billing`):
  - summary, billing details (state = place of supply, GSTIN checked against the state);
  - checkout with seats and a coupon;
  - change preview and change: upgrades now with a prorated estimate; downgrades at period end, refused while usage exceeds the new limits;
  - drop a scheduled change; cancel with the exit survey; reactivate;
  - Stripe portal, add-on purchase, and invoices with PDF download.
  - Trial plans can be switched freely. Invoice-billed (manual) workspaces cannot self-switch.
- **GST invoices** (`TF/26-27/000123`, ≤ 16 characters, gap-free per Indian financial year in IST).
  - The number and the invoice row are written in the webhook's transaction.
  - Each provider payment is invoiced once.
  - The invoice is built from the **gross the provider collected**, so its total always equals the payment:
    - CGST + SGST within the seller's state;
    - IGST to other states;
    - 0 % for exports under LUT;
    - no GST without a seller GSTIN.
  - Checkout charges the GST-inclusive price, so taxable value = plan price.
  - The PDF (rule 46 fields) is rendered by the Chromium renderer on first download and stored.
- **Web:**
  - choose-a-plan, change-plan (live preview) and cancel dialogs;
  - reactivate, keep the current plan, update the payment method;
  - billing details form, invoices table, add-ons card, and the fake hosted page.
- **Docs:** SECURITY.md (§3 new `asSystem` sites, §6 webhooks), `.env.example`, and the new `LAUNCH-CHECKLIST.md` (§Pricing, §Tax, §Payments).

### Checks

| Check | Result |
|---|---|
| Unit: `gst.spec.ts` (7, incl. gross→invoice re-summing to the paisa for odd amounts), `providers.spec.ts` (10: Stripe/Razorpay/fake signatures, rotation, replay window, tampering, normalisation, sanitising) | ✅ |
| typecheck / lint / unit / build | ✅ 5/5 · 0 errors · 102/102 · 3/3 |
| `test/billing.e2e-spec.ts` (15 tests: checkout→ACTIVE with a CGST/SGST invoice, IGST + export, bad signature 400 / unknown provider 404 / duplicate skipped, out-of-order events, past due → recovery, trial switch, prorated upgrade, downgrade refused / scheduled / applied, cancel + reactivate, provider cancel → read-only, reminders once + suspension + pay to restore, reconcile drift, add-on, cross-tenant 404/403, super admin list + replay without double invoicing) | ⏳ written, **not yet run** (Docker not running) |
| Playwright: signup → choose a plan → fake hosted page → Active + invoice | ⏳ written, not yet run |
| `[ext]` Razorpay / Stripe test-mode runs | LAUNCH-CHECKLIST.md §Payments |

### Known limitations

- Razorpay upgrades take effect at once but are charged from the next cycle (Razorpay does not invoice the difference); the preview's "due now" is the Stripe figure.
- Razorpay preset plan ids are assumed GST-inclusive; an INR buyer outside India (rare) would pay the GST-inclusive price.
- The API process also runs the `billing` worker until Module 6 splits API and worker.

## Module 3 — Onboarding (2026-12-24)

### What shipped

- **Signup checks.**
  - Disposable mailboxes are refused with a 422 on `email`. The built-in list covers ~95 providers and their sub-domains; `BLOCKED_SIGNUP_DOMAINS` adds more and `ALLOW_DISPOSABLE_EMAIL` turns the check off locally.
  - Reserved workspace URLs (`www`, `app`, `api`, `admin`, `status`, `help`, `w`…) are refused, skipped when a slug is derived from the company name, and reported by `check-slug` (`reason: 'reserved'`, with a suggestion).
- **Workspace URLs.**
  - The web middleware rewrites `{slug}.{ROOT_DOMAIN}` (`/` and `/login`) to the workspace's branded sign-in page. `/w/{slug}` serves the same page on any host (local, previews).
  - The login sends `workspaceSlug`, so only that workspace is tried.
  - `GET /auth/workspaces/:slug` returns name, logo and colour, or 404.
- **Country presets** (15 countries): time zone, currency, date format, calling code, billing currency (INR for India, USD elsewhere) and the tax-id label. The wizard applies one, and the trial subscription's billing currency follows it until the first payment.
- **Wizard** (`/onboarding`; signup lands here):
  1. Profile: country, team size, hiring model; locale editable.
  2. Team: invite.
  3. Data: sample data, import with a preset, assisted migration, or start fresh.
  - Every step is skippable. State lives in `Tenant.onboarding`; finishing sets `onboardedAt`. Members without `tenant:update` see a welcome card instead.
- **Getting-started checklist** on the dashboard: profile, invite, client, job, candidate, submission, first email, billing details.
  - Computed from real rows on every read, so it cannot drift.
  - Rows from the sample load never tick an item.
  - Dismissible.
- **Sample data** (2 clients + contacts, 3 open jobs, 10 candidates, 11 applications across the stages, 3 tasks, 2 notes). All names are fictional and use `.example` addresses; every row carries the `sample-data` tag.
  - Each created row is registered in `sample_records` in the same transaction.
  - Removal deletes exactly those rows, children first. A sample row the user has built on (their candidate applied to a sample job, an interview on a sample application) is archived instead, so nothing of theirs breaks.
  - An unexpected foreign key makes removal fall back to archiving everything.
  - Loading counts against plan limits like any other rows.
- **Migration presets** for Zoho Recruit, Ceipal, Manatal, JobDiva, Bullhorn and generic Excel. Each has the vendor's export steps and its column map per entity (candidates, clients, jobs, contacts).
  - The import wizard has an "Exported from" picker, and `?preset=` opens it.
  - Preset columns win over the generic guess; unknown headers still get the generic guess.
- **Assisted migration and support tickets** (`SupportTicket`, `TF-000123`): `POST/GET /support/tickets`, open while read-only and while suspended.
  - The support inbox (`SUPPORT_EMAIL`) gets every detail, with reply-to set to the requester; the requester gets a confirmation.
  - The "Contact support" form attaches the page URL, browser and app version. Module 8's "Report a problem" reuses it.
- **Product tours**: highlight and card, no library. The dashboard tour starts once per *user*: seen tours are stored on `User.uiState`, so another device does not replay them. Help → "Take the product tour" restarts it. Escape closes it.
- **Help widget** in the top bar: help centre (Module 8), tour, shortcut, contact support, assisted migration, your requests (`/support`).
- **Schema** (`20261224090000_phase5_onboarding`):
  - `Tenant.onboarding`, `Tenant.sampleDataLoadedAt`, `User.uiState`;
  - `sample_records` and `support_tickets`, both tenant tables in `TENANT_MODELS` and `rls.sql`.

### Checks

| Check | Result |
|---|---|
| Unit: `disposable-email.spec.ts` (4), `import-fields.spec.ts` (4: Bullhorn/JobDiva header maps, generic fallback, every preset column points at a real field) | ✅ |
| typecheck / lint / unit | ✅ 5/5 · 0 errors · 110/110 |
| `test/onboarding.e2e-spec.ts` (13 tests: disposable + reserved signup refusals, workspace branding 404, workspace-scoped login, signup → wizard state, preset applied + billing currency + completion, viewer 403 vs admin skip, checklist from real rows + cross-tenant, sample load counts + 409 + isolation, exact removal with archive of a referenced job/client, migration ticket + cross-tenant 404, validation + open while suspended, tours per user) | ⏳ written, **not yet run** (Docker not running) |
| Playwright `onboarding.spec.ts`: signup → wizard with India preset → sample data → checklist → remove → contact support; `/w/acme-demo` branded sign-in and unknown workspace. `auth.spec.ts` / `billing.spec.ts` updated for the wizard landing. | ⏳ written, not yet run |
| `[ext]` wildcard DNS + certificate, support inbox | LAUNCH-CHECKLIST.md §Onboarding & support |

### Known limitations

- Tours are steps over stable `data-tour` anchors (sidebar, search, help). Deeper in-page tours (pipeline board, submission builder) are left to the help centre articles in Module 8.
- Migration presets map the columns that have a TalentFlow field. Vendor-specific extras (custom fields, owner names, activity history) need the assisted migration.

## Module 4 — Account security & compliance (2026-12-23)

### What shipped

- **Two-factor sign-in (TOTP).** Enrol from *Sign-in & security* (`/settings/security`): QR code (rendered in the browser from the `otpauth://` URI) or the key by hand, confirm with a code, then ten recovery codes shown once (copy / download).
  - RFC 6238 SHA-1, 6 digits, ±30 s. A used step is recorded, so a code cannot be replayed. The secret is AES-256-GCM encrypted; recovery codes are stored hashed and burned on use. Regenerating codes and turning 2FA off both need a current code (and the password, to turn it off).
  - Sign-in becomes password → challenge → code (or recovery code). The challenge is a single-use Redis token (5 min, 5 attempts). "Don't ask again on this device" sets an `httpOnly` trusted-device cookie for `TRUSTED_DEVICE_DAYS`; remembered devices are listed and can be forgotten.
- **Sessions.** Every signed-in device with browser, IP, sign-in method and last activity; sign out one, or everywhere else. Revocation is immediate (a Redis revocation mark checked by the JWT guard), not at access-token expiry. Changing the password signs out the other sessions and keeps the current one; a reset signs out all of them. Admins can sign a member out and reset a member's 2FA (404 for anyone outside the workspace).
- **Workspace security policy** (`/settings/security-policy`, `tenant:manage_settings`):
  - require 2FA for everyone (members are sent to set it up; the admin must have it first);
  - IP allowlist, IPv4/IPv6 CIDR (a save that would lock the admin out is refused; their current IP is shown);
  - minimum password length, breached-password refusal (HIBP k-anonymity), password expiry, maximum session age;
  - candidate retention (months) and audit retention (days; the plan sets the ceiling);
  - SSO settings for SAML 2.0 / OIDC with our service-provider URLs. **The SSO sign-in flow itself is not built** (`available: false`; enforcing it is refused) — see Known limitations.
  - A 403 `TWO_FACTOR_SETUP_REQUIRED` / `PASSWORD_EXPIRED` from anywhere sends the member to the screen that fixes it (`<SecurityGate>`).
- **Data & privacy** (`/settings/data`):
  - full workspace export (zip of JSON Lines + CSV per table, resume and attachment files, README; built by the `compliance` worker, emailed, 7-day signed download);
  - audit log as CSV for a date range;
  - erasure records;
  - workspace deletion: typed name + password, `WORKSPACE_DELETION_COOLING_DAYS` (7) during which any admin can cancel, every admin emailed.
- **Candidate rights** on the candidate profile: *Export data* (a zip of everything held, for an access request) and *Erase* (typed name + reason). Erasure anonymises in place, so placements and figures survive, and leaves an erasure record with keyed hashes of the email/phone instead of the data.
- **Nightly compliance sweep** (01:45 IST): due workspace deletions (also unpaid workspaces the billing lifecycle scheduled), retention erasure of inactive candidates, audit purge, export expiry.
- **Workspace deletion** keeps the tax invoices in `retained_invoices` (8 years), deletes every row and file, and issues a certificate (`DC-2026-000123`, SHA-256) that anyone can verify at `/deletion-certificates/{number}`.
- **Public `/security` page**, linked from the marketing header and footer. It only states what the code does.
- `docs/SECURITY.md` §4 (authentication and sessions) and §9 (compliance) are complete. §3 lists the new `asSystem` call sites, plus `entitlements/overrides.service.ts` `toItems` from Module 1, which had been missed.
- **Schema** (`20261225090000_phase5_security`):
  - `refresh_tokens.lastUsedAt` / `authMethod`, `users.passwordChangedAt`;
  - tenant tables `user_two_factors`, `trusted_devices`, `tenant_security_policies`, `data_export_jobs`, `erasure_records`, `tenant_deletion_requests` (all in `TENANT_MODELS` and `rls.sql`);
  - platform tables `deletion_certificates`, `retained_invoices`.
- New env: `SECURITY_ENCRYPTION_KEY` (required in production), `HIBP_ENABLED`, `HIBP_TIMEOUT_MS`, `TRUSTED_DEVICE_DAYS`, `WORKSPACE_DELETION_COOLING_DAYS`, `INVOICE_RETENTION_YEARS`.

### Checks

| Check | Result |
|---|---|
| Unit: `security-primitives.spec.ts` (20: the six RFC 6238 Appendix B SHA-1 vectors, base32, drift and replay, otpauth URI, recovery codes; AES-GCM round-trip / tamper / wrong key; keyed hashes; IP allowlist v4/v6/mapped/invalid; HIBP range parsing with a stubbed `fetch`; export CSV quoting and formula defusing) | ✅ 20/20 |
| typecheck / lint / unit | ✅ 5/5 · 0 errors · 130/130 (18 suites) |
| `pnpm build` | ✅ 3/3 — `/settings/security`, `/settings/security-policy`, `/settings/data`, `/security`, `/deletion-certificates/[number]` built |
| `test/security.e2e-spec.ts` (17 tests: enrol + challenge + replay refused + single-use challenge; recovery code once; trusted device; disable needs password + code; sessions list/revoke with immediate 401; admin sign-out + cross-tenant 404 + viewer 403; policy admin-only, self-lockout, 2FA-first, SSO refusal, isolation; IP allowlist at request and login; required 2FA gate; password expiry + min length + current session kept; candidate export + 403/404; erasure in place + record + no PII + second erase refused + cross-tenant; retention sweep + audit purge + isolation; workspace export via the worker + download + 409 + cross-tenant; audit CSV; deletion: name/password checks, 409, cancel, cooling period, execution, retained invoice, public certificate, beta untouched; deletion scoped per workspace) | ⏳ written, **not yet run** (Docker not running) |
| Playwright `security.spec.ts`: signup → enrol 2FA from the QR key → recovery codes → sign in again with a code → data & privacy export → public `/security` | ⏳ written, not yet run |
| `[ext]` encryption key in the secrets manager, outbound HIBP, `trust proxy`, sweep alerting | LAUNCH-CHECKLIST.md §Account security & compliance |

### Known limitations

- **SSO is settings only.** SAML/OIDC metadata is stored and our endpoints are shown, but there is no sign-in flow; enforcing SSO is refused with a clear message. It ships with the first Enterprise customer that needs it.
- The workspace export holds the zip in memory while it is built (files are capped at 250 MB, the rest listed). Very large workspaces need a streamed zip; this is tracked for Phase 6.
- Erasure hashes are recorded, but imports do not yet warn when an erased person is re-added (`ErasureService.wasErased` exists; wiring it in is Phase 6).
- `retained_invoices` are not purged after `retainUntil` yet. The first rows expire in 2034; the purge is tracked for Phase 6.
- Super admin 2FA, separate login and IP rules belong to Module 5. Impersonating staff are exempt from workspace 2FA/IP/expiry rules.

## Module 5 — Super admin console (2026-12-23)

### What shipped

- **Platform sign-in** (`/admin/login`, `POST /auth/admin/login`):
  - only super admins of the platform workspace; 2FA is mandatory (staff without it are told to enrol first);
  - always password → code; the device is never remembered;
  - the session is marked `admin:password+totp` and ends after `PLATFORM_SESSION_HOURS` (8);
  - `PLATFORM_ADMIN_IP_ALLOWLIST` is checked at sign-in, at refresh and on every console request.
- **Only that session reaches the console.** A normal session of the same super admin gets 403 `PLATFORM_SESSION_REQUIRED` on every `/admin/*` route, on impersonation (`X-Tenant-Id`) and on `switch-tenant`; the web sends them to `/admin/login?next=…`. The three existing suites that used a super admin (billing webhooks, entitlement overrides, dead letters) now sign in through a shared `platformSession()` test helper.
- **Overview** (`/admin`): MRR, ARR, paying / trialing / past-due counts, 12-month NRR, 90-day trial conversion, and per month:
  - MRR with new, expansion, contraction and churned movements;
  - ARPA, NRR, logo churn, trials converted;
  - AI cost, and AI cost as a share of MRR.

  Every definition lives in one file, `modules/platform/saas-metrics.ts`: MRR counts ACTIVE and PAST_DUE subscriptions only, a yearly price ÷ 12, plus add-on packs; non-USD at `PLATFORM_FX_RATES`. Numbers come from monthly snapshots (`platform_metric_snapshots`), written nightly (02:30 IST) or on *Recompute now*. Each month's snapshot is rewritten until the month ends, then frozen.
- **Health score** (0–100), stored with the snapshot and computed live on the detail page:
  - adoption 40 (seats active in 14 days);
  - activity 25 (jobs, candidates, applications and placements in 30 days, against 25 per active seat);
  - billing 15;
  - setup 10 (onboarded, real data beyond the sample, billing details);
  - support 10 (minus open tickets and failed jobs this week).
- **Workspaces** (`/admin/tenants`): search by name, slug, id or a member's email; filter by status; sort by newest, MRR, health or name. Each row shows plan, MRR, seats and users, health and last activity.
  - **Detail page:** subscription, health factors, usage against every plan limit, record counts, admins (with 2FA status), open tickets, scheduled deletion, flags that are on, MRR history, recent audit, and internal notes (platform-only).
  - **Actions:**
    - *suspend*: reason required; members are locked out at their next request (402 `TENANT_SUSPENDED`);
    - *lift suspension*: back to TRIAL, ACTIVE or PAST_DUE to match the subscription;
    - *extend trial*: 1–60 days, on both the subscription and the workspace, entitlements re-read;
    - *open workspace*.

    Each action is written to the workspace's own audit log.
- **Feature flags** (`/admin/flags`, `GET /features`, `useFeature()` in the web):
  - resolution order: deny list, then allow list, then enabled + plan list + a stable rollout bucket (`sha256(key:tenant) mod 100`);
  - raising the percentage never switches a workspace off;
  - servers read the rules through a 30-second cache;
  - the console shows how many workspaces each flag is on for.
- **Queues** (`/admin/queues`): counts for every BullMQ queue, pause and resume, recent jobs by state, and retry of a failed job. Job payloads are never returned. Failed jobs (dead letters) stay on their own page.
- **Webhooks & drift** (`/admin/billing`): the Module 2 webhook log with filters and replay, plus reconciliation drift (open / all).
- **Deliverability** (`/admin/deliverability`): sent, bounced and failed counts, opt-outs and bounce rate over 7, 30 or 90 days; by day; the workspaces with the most bounces; the system email queue backlog.
- **Maintenance** (`/admin/maintenance`, public `GET /status`):
  - *read-only* refuses writes; *full* refuses everything (503 `MAINTENANCE`);
  - optional message and end time; a passed end time switches it off by itself;
  - `MaintenanceGuard` runs right after authentication and never blocks platform sessions or the `@AllowDuringMaintenance()` routes (health, sign-in/refresh/sign-out/session, status, announcements, payment webhooks, email tracking);
  - the app shows a banner in read-only and a full-screen notice in full mode, polling every minute and re-checking at once on a 503.
- **Announcements** (`/admin/announcements`, `GET /announcements`): info, warning or critical, targeted by plan, workspace and permission, inside a start/end window, optionally dismissible. Each member's dismissals live in their `uiState`. Shown as a bar under the top bar.
- **Platform audit log** (`/admin/audit`): staff actions across every workspace (impersonated writes and anything done by a super admin) or all activity, filterable by workspace and actor.
- Sidebar → *Platform* lists the console; the console has its own section tabs.
- **Schema** (`20261226090000_phase5_platform`): platform tables `platform_metric_snapshots`, `feature_flags`, `platform_settings`, `announcements` and `platform_tenant_notes`, all in `PLATFORM_MODELS`.
- **Config:** new env `PLATFORM_ADMIN_IP_ALLOWLIST`, `PLATFORM_SESSION_HOURS`, `PLATFORM_FX_RATES`, `AI_CREDIT_COST_USD`, `AI_PARSE_COST_USD`; new `platform` queue.
- **Docs:** `docs/SECURITY.md` §5a (platform staff) and seven new `asSystem` rows in §3.

### Deviations from the plan

- **Bull Board is replaced by a native queue page.** Bull Board would have needed a second auth path (an Express mount outside Nest guards) and shows job payloads. The native page sits behind the same platform-session guard and never returns payloads.
- **Fewer tables than planned:**

  | Planned | Built as |
  |---|---|
  | `SaasMetricMonthly` + `TenantHealth` | one `PlatformMetricSnapshot` per workspace per month |
  | `FeatureFlagRule` | the rules are columns on `FeatureFlag` |
  | `MaintenanceWindow` | a `PlatformSetting` row |
  | `PlatformAuditLog` | the existing `audit_logs`, read across workspaces (one trail, which the customer also sees) |
  | `Lead` | moves to Module 7 with the demo form |

### Checks

| Check | Result |
|---|---|
| Unit: `saas-metrics.spec.ts` (8 tests) | ✅ 8/8 |
| Unit: `platform-rules.spec.ts` (9 tests) | ✅ 9/9 |
| typecheck / lint / unit | ✅ 5/5 · 0 errors · 147/147 (20 suites) |
| `pnpm build` | ✅ 3/3 — `/admin`, `/admin/login`, `/admin/tenants`, `/admin/tenants/[id]`, `/admin/flags`, `/admin/queues`, `/admin/billing`, `/admin/deliverability`, `/admin/announcements`, `/admin/maintenance`, `/admin/audit` built |
| `test/platform.e2e-spec.ts` (16 tests) | ⏳ written, **not yet run** (Docker not running) |
| Updated `billing`, `entitlements`, `worker-failures` e2e suites (platform session helper) | ⏳ not yet run |
| Playwright `platform.spec.ts` | ⏳ written, not yet run |
| `[ext]` staff accounts, IP allowlist, rollup alerting, FX and AI cost rates | LAUNCH-CHECKLIST.md §Platform console |

`saas-metrics.spec.ts` covers MRR (yearly ÷ 12, add-ons, statuses), the movement classes, NRR, a cohort, and the health score bounds.

`platform-rules.spec.ts` covers:

- rollout buckets: stable, roughly uniform, independent per flag, monotonic;
- flag precedence: deny > allow > disabled; plan limits; 0%;
- announcement windows and targeting by workspace, plan and permission.

`platform.e2e-spec.ts` covers:

- **platform sign-in:**
  - tenant admin 401; super admin outside the platform workspace 401;
  - no 2FA 403; challenge only, no cookies; wrong password 401;
- **a normal super admin session:** 403 `PLATFORM_SESSION_REQUIRED` on the console and on impersonation; the platform session reaches both;
- tenant admins refused every console route;
- **the directory:**
  - sort, plan, MRR, health, search by name and by member email;
  - detail with usage and admins; 404, and 403 for the platform workspace;
- **suspend and lift:**
  - 409 on a second suspend;
  - member locked out with 402; sign-in 402;
  - restored; both entries in the workspace's audit log;
- **extend trial:**
  - exact +14 days on the subscription and the workspace;
  - 409 on a paid workspace; 422 over 60 days;
  - notes kept platform-only;
- **metrics:** refresh counts, MRR/ARR, paying and trialing, new MRR, idempotent rollup;
- **flags:**
  - allow on a disabled flag; plan + deny; deny removed;
  - delete; 409 duplicate; 422 bad key; 404;
- **queues:** every queue listed, no payloads, 404 unknown queue and job;
- **deliverability:** totals, bounce rate, top workspace;
- **maintenance:**
  - read-only: reads OK, writes 503 with details;
  - full: reads 503; session, sign-in and health still work; staff and impersonation still work;
  - off again; a passed `until` ends maintenance;
- **announcements:** workspace / permission / schedule targeting, per-member dismiss, non-dismissible stays, 404, end;
- **audit log:** staff scope includes suspension and flag entries and excludes customer actions; workspace filter; all scope;
- a second staff member signs in with their own 2FA.

The Playwright spec has the seeded super admin enrol 2FA, get sent from `/admin` to the platform sign-in, sign in with a code (no "remember device"), recompute metrics, open the Acme Demo workspace, and switch read-only maintenance on (banner) and off. It then turns 2FA off again so the seed stays reusable.

### Known limitations

- MRR uses fixed FX rates from config, not daily rates. That is fine for trends; finance should use the invoices.
- Snapshots are monthly. A workspace that starts and cancels inside one month never shows as MRR. Daily granularity can come later if it matters.
- Flag and maintenance caches are per API instance (30 s and 5 s). A change takes up to that long to reach every server.
- *Open workspace* uses the existing `switch-tenant` flow. Impersonation still sends `X-Tenant-Id` per request, as in Phase 1.


---

## Module 6 — Production infrastructure (2026-12-23)

### What shipped

- **Images** (`docker/api.Dockerfile`, `docker/web.Dockerfile`, `.dockerignore`):
  - api: bookworm-slim with Chromium and Noto fonts, production dependencies only (`pnpm deploy`), non-root, `tini`, `HEALTHCHECK`;
  - a `migrate` target: `prisma migrate deploy`, then `rls.sql`, then `db:check-rls`;
  - web: Next.js standalone (`NEXT_OUTPUT=standalone`, traced from the monorepo root). `NEXT_PUBLIC_*` are build arguments and no secret enters any image.
- **API / worker split** (`src/runtime/process-role.ts`):
  - `PROCESS_ROLE=all|api|worker`. In the `api` role every BullMQ worker is built idle (`IdleWorker`, `autorun: false`), so the API enqueues but never consumes.
  - The `worker` role answers only `/health*` (on `WORKER_HEALTH_PORT`) and 404s everything else.
- **Logs** (`src/runtime/logging.ts`, nestjs-pino): JSON in production. Each line carries `requestId`, `tenantId` and `userId`. Query strings are stripped, `/health` is not logged, and headers and secret fields are redacted (`LOG_REDACT_PATHS`).
- **Errors** (`src/runtime/instrument.ts`, `@sentry/node` 11):
  - on only with `SENTRY_DSN`; no user, cookie, body, query or sensitive-header collection;
  - `scrubEvent` masks emails, credentials and card-like numbers;
  - reported: unexpected 5xx (exception filter), permanently failed jobs (`WorkerFailureService`) and boot failures, which are flushed before exit.
- **CORS** accepts `https://*.<domain>` entries in `WEB_ORIGIN` (one whole leading label; bad patterns throw at boot). `X-Turnstile-Token` is an allowed header.
- **Turnstile** (`TurnstileService`, `HumanCheckGuard`, web `useTurnstile()`): signup and forgot-password require a token when `TURNSTILE_SECRET_KEY` is set. Verification is server-side, with the client IP, and fails closed (403 `HUMAN_CHECK_FAILED`). The forms reset the widget after a failure.
- **SES deliverability:**
  - every send carries `X-SES-CONFIGURATION-SET`, and the SES message id is parsed from `250 Ok <id>` and stored as `providerMessageId`;
  - new `POST /email/webhooks/ses` (SNS, `text/plain`) checks `SES_SNS_TOPIC_ARNS`, verifies SNS signatures v1/v2 against a certificate fetched only from `sns.<region>.amazonaws.com` (cached a day) and confirms subscriptions;
  - Permanent bounces and complaints suppress the address in the sending workspace; Transient bounces are recorded only;
  - the shared-secret bounce webhook now also works during maintenance.
- **Config fixes found on the way:**
  - `COOKIE_SECURE`, `SMTP_SECURE` and `S3_FORCE_PATH_STYLE` were parsed with `z.coerce.boolean()`, which reads `"false"` as true, so production's "`COOKIE_SECURE` must be true" check never fired. They now accept exactly `true`/`false`.
  - BullMQ dropped TLS for `rediss://` and did not URL-decode passwords (ElastiCache needs both).
  - Empty `S3_ACCESS_KEY`/`S3_SECRET_KEY` now means the AWS default credential chain (ECS task role).
  - `trust proxy` is `TRUST_PROXY_HOPS` instead of a hard-coded 1.
- **Single VPS** (`deploy/vps`):
  - `compose.prod.yml`: Caddy, web, api, worker, Postgres 16 + pgvector, Redis with a password, a one-off migrate, and a backup daemon;
  - a Caddy build with Cloudflare DNS-01 (wildcard certificate) and `caddy-ratelimit`;
  - Caddyfile: `*.<domain>` routes `/api/*` to the API and the rest to web; the apex serves the marketing site's static files (Module 7); edge rate limits; `/health` is not public;
  - `.env.example`.
- **AWS** (`deploy/terraform`, `ap-south-1`):
  - network: VPC with public, private and database subnets; NAT (one, or one per AZ in production); S3 gateway endpoint;
  - data: RDS PostgreSQL 16 (gp3, encrypted, PITR, Performance Insights, Multi-AZ and deletion protection in production); ElastiCache Redis 7 (TLS, auth token, `noeviction`, failover in production); S3 files and backups buckets (versioned, private, lifecycle rules, CORS for presigned uploads);
  - registries and secrets: ECR (immutable tags, scan on push); one Secrets Manager secret, where Terraform generates the passwords, JWT keys, encryption key and backup passphrase and operators add provider keys;
  - compute and edge: ECS Fargate ARM64 services web / api / worker (circuit breaker with rollback; API autoscaling on CPU); a migrate task; a nightly backup task on EventBridge Scheduler; ALB (TLS 1.3, `/health*` hidden) with an ACM apex + wildcard certificate; WAF (AWS managed rules plus per-IP limits on auth and overall, with webhooks exempt);
  - email: SES identity (DKIM, MAIL FROM, SPF, DMARC), configuration set and SNS subscription;
  - alarms: CloudWatch (5xx rate, p95, unhealthy API, worker down, RDS CPU and storage, Redis memory, SES bounce and complaint rates, error logs, missing backup);
  - a **single-EC2 profile** (`profile = "ec2"`, Session Manager only, IMDSv2) against managed data;
  - staging, production and single-EC2 tfvars.
- **CI/CD:**
  - `deploy.yml` builds four ARM64 images and pushes them to ECR over GitHub OIDC: `main` after green CI → staging; `v*` tags → production behind environment approval;
  - `scripts/ecs-deploy.sh` registers task definitions, runs migrate (and stops on failure), rolls the services and waits for them to stabilise; then `/api/v1/status` is smoke-tested;
  - `ci.yml` gains an `images` job: hadolint, `docker compose config`, both images built, the api image booted to its env check, Chromium present, and Terraform fmt + validate.
- **Backups:**
  - `scripts/backup.sh`: `pg_dump -Fc`, optional AES-256 (PBKDF2), SHA-256 checksum, retention, S3 upload, and a daily daemon mode;
  - `scripts/restore-drill.sh`: newest local or S3 dump, checksum check, decrypt, restore into a scratch database, row counts against live, JSON summary with the restore time, scratch dropped.
- **Load tests** (`perf/k6`):
  - `recruiter-day.js`: smoke, load (100 VUs) and stress (300 VUs) profiles; one sign-in shared by every VU; dashboards, lists, profiles, search, pipelines and occasional notes; p95/p99 and error-rate thresholds;
  - `smoke-public.js`.
- **Docs:**
  - new `docs/DEPLOYMENT.md` and `docs/OPERATIONS.md`: alarm runbook, maintenance, backups, restore drill log, recovery, releases, secret rotation, incidents;
  - `SECURITY.md`: §7 rewritten for logs, Sentry, Turnstile, edge limits and the SNS webhook; §3 and §4 rows updated;
  - `.env.example` and LAUNCH-CHECKLIST → Infrastructure.

### Deviations from the plan

- **Tracing goes through the Sentry SDK** (built on OpenTelemetry) via `SENTRY_TRACES_SAMPLE_RATE`. There is no separate OTLP exporter or collector. Adding one is configuration on the same OTel instrumentation when a backend (Grafana, Honeycomb) is chosen.
- **No Sentry SDK in the web app yet.** Browser errors are not reported; server-side Next.js errors surface in the web container logs.
- **The CloudFront → ALB hop is not built.** The marketing site is served as static files by Caddy on the VPS, and its CDN is decided with Module 7. The app goes straight to the ALB.
- **Uptime checks and the status page are external services** (LAUNCH-CHECKLIST). The code side is `/api/v1/status`.

### Checks

| Check | Result |
|---|---|
| Unit: `process-role.spec.ts` (role parsing, `IdleWorker`, origin wildcards) | ✅ 6/6 |
| Unit: `scrub.spec.ts` | ✅ 3/3 |
| Unit: `turnstile.spec.ts` (off, pass/fail with IP, fails closed) | ✅ 3/3 |
| Unit: `ses-notifications.spec.ts` (v1/v2 signatures, tampering, cert host, parsing, bounce mapping) | ✅ 5/5 |
| Unit: `ses-webhook.controller.spec.ts` (records, cert cache, subscription, refusals) | ✅ 3/3 |
| Unit: `provider-message-id.spec.ts`, `connection-from-url.spec.ts`, `validation.spec.ts` | ✅ 2/2 · 2/2 · 3/3 |
| typecheck / lint / unit | ✅ 5/5 · 0 errors · 174/174 (28 suites) |
| `pnpm build` | ✅ 3/3 |
| `NEXT_OUTPUT=standalone next build` + `node apps/web/server.js` | ✅ built; `/login` answered 200 from the standalone server |
| `bash -n` on `backup.sh`, `restore-drill.sh`, `ecs-deploy.sh`; YAML parse of `deploy.yml`, `ci.yml`, `compose.prod.yml` | ✅ |
| `test/infrastructure.e2e-spec.ts` (6 tests) | ⏳ written, **not yet run** (Docker not running) |
| Playwright `infrastructure.spec.ts` | ⏳ written, not yet run |
| Docker image builds, hadolint, `terraform validate` | ⏳ not available here (Docker stopped; no terraform/hadolint). The CI `images` job runs all of them |
| `[ext]` AWS/VPS provisioning, SES production access, Sentry, Turnstile, uptime, restore drill and k6 on staging | LAUNCH-CHECKLIST.md §Infrastructure |

`test/infrastructure.e2e-spec.ts` posts real `text/plain` SNS bodies, signed with a key generated in the test (the controller's certificate fetcher is pointed at it). It covers:

- a signed hard bounce: the message is marked BOUNCED and the address suppressed in the sending workspace only (the other workspace's list stays empty);
- a transient bounce: recorded, not suppressed;
- an unknown message id: 200 with nothing recorded;
- refusals: forged message (403), foreign topic (403), certificate off the SNS host (403), non-SNS body (422), with nothing suppressed;
- subscription confirmation: follows only an SNS link;
- `/status` without a session.

The Playwright spec checks the web app's security headers (no `X-Powered-By`). It sends forgot-password without a Turnstile widget (the local default), sees that signup renders without a security check, and reads the public status API.

### Known limitations

- The API image ships the full production dependency tree plus Chromium, so it is large (size not measured here). A slimmer runtime (prebuilt Chromium layer, pruned Prisma engines) is a later optimisation.
- Releases on the single VPS are a restart of the changed containers, not a rolling deploy.
- The restore drill compares row counts, not contents. Contents are covered by `pg_restore --exit-on-error` and the migrations count.
- `SECURITY_ENCRYPTION_KEY` cannot be rotated in place (OPERATIONS.md §7).
- Terraform, Docker builds and k6 have not run in this environment. Their first real runs are CI and staging.

## Module 7 — Marketing site & legal (2026-12-23)

### What shipped

- **`apps/marketing`**: a Next.js 15 static export (`output: 'export'`, trailing slashes) for the apex domain. 38 pages, no server. It shares the design tokens (`@talentflow/ui/tokens.css`), the Tailwind preset and the plan, lead and import-preset types with the app.
  - **Home**, **Features** (every item is shipped behaviour), **Security** (the in-app security statements), **Book a demo**, **Contact sales**, **404**.
  - **Pricing**, built from the public plan API (`GET /plans`): read at build time (`MARKETING_API_URL`), falling back to the committed `content/plans.snapshot.json` with a build warning, then refetched in the browser, so a catalogue change shows without a rebuild. It has INR/USD and monthly/yearly toggles (currency guessed from the time zone), plan cards, a seat calculator that respects each plan's seat cap, a full limits and features table (Phase 6 entitlements hidden), add-ons, a GST note and an FAQ.
  - **Switch pages** (`/switch/{spreadsheets,zoho-recruit,ceipal,manatal,jobdiva,bullhorn}/`). The export steps come from `MIGRATION_PRESETS`, so the site and the importer cannot disagree. Each links to the demo form pre-filled with `kind=MIGRATION&from=<system>`.
  - **Comparisons** (`/compare/<vendor>/`). Competitor rows are cautious and general; each vendor has `reviewed: false` until someone checks them against the vendor's site. Until then the page shows a draft banner, is `noindex` and stays out of the sitemap.
  - **Blog** (3 MDX posts, RSS at `/blog/feed.xml`), **Changelog** (3 releases) and **Legal**: six MDX templates (Terms, Privacy for DPDP Act 2023 / GDPR, DPA with security annex, Cookies, Acceptable use, Sub-processors), each `status: draft`. Drafts carry a "pending legal review" banner, `noindex` and no sitemap entry, and have `[bracketed]` items to complete. MDX is rendered at build time with GFM tables.
  - **SEO**: per-page titles, descriptions and canonicals; Open Graph and Twitter cards with a build-time `og.png` (a real extension, so static hosts serve `image/png`); JSON-LD for Organization, SoftwareApplication with offers, FAQPage, HowTo (switch pages) and BlogPosting; `sitemap.xml` of indexable pages only; `robots.txt` that allows crawling only when `MARKETING_INDEXABLE=true`; `/.well-known/security.txt`.
  - **Consent and analytics**: the site sets no cookies. Plausible (cookieless) is loaded only after "Allow analytics", and is removed again when consent is withdrawn from the footer. The choice is kept, versioned, in localStorage (`tf_consent`). With no `NEXT_PUBLIC_PLAUSIBLE_DOMAIN` there is no banner and no script. First-touch UTM parameters, or the external referrer, are kept in sessionStorage for the visit and sent with the demo form.
  - **Demo / contact form** → `POST /api/v1/public/demo-requests`: shared zod schema, Turnstile header when configured, a honeypot, the API's field errors shown inline, and friendly 403/429/network messages.
- **API `MarketingModule`** (`src/modules/marketing`):
  - `leads` platform table (migration `20261227090000_phase5_marketing`, in `PLATFORM_MODELS`);
  - public `POST /public/demo-requests` (202), with `@Public`, `@AllowNoTenant`, `@AllowDuringMaintenance`, the auth rate limit and `HumanCheckGuard`. A honeypot hit answers 202 and stores and sends nothing. The disposable/blocked-domain check reuses signup's. A resend from the same email within 10 minutes is the same lead. The IP is kept as a daily-salted hash. Sales gets an email with reply-to set to the requester (`SALES_EMAIL`, default `SUPPORT_EMAIL`), and the requester gets a confirmation;
  - console `GET/PATCH /admin/leads[/:id]` (`SuperAdminGuard`, audited update): filter by status, kind and text; status and staff notes.
- **Console → Leads** (`apps/web/src/app/(app)/admin/leads`, `leads-console.tsx`): list, filters, detail drawer, status and notes. Nav entries in the console shell and sidebar.
- **Deploy**:
  - `deploy/terraform/marketing.tf` (ecs profile): private versioned S3 bucket, CloudFront with OAC, a us-east-1 ACM certificate for the apex and `www`, a viewer-request function (`/x/` → `/x/index.html`, add the trailing slash, `www` → apex), security headers, 403/404 → `/404.html` with status 404, and Route 53 A/AAAA records. The ec2 profile gets apex records to the host;
  - `scripts/marketing-publish.sh` (`s3` | `rsync` | `dir`): hashed assets immutable for a year, everything else revalidated, then a CloudFront invalidation;
  - `deploy.yml` gains a `marketing` job after the rollout: build with the environment's URLs (production only indexable), publish when `MARKETING_BUCKET` is set, and smoke-test `/`, `/pricing/` and `/sitemap.xml`;
  - `ci.yml` gains a `marketing` job: the static export plus the Playwright suite;
  - Caddy: cache headers on the apex and `X-Frame-Options`. `WEB_ORIGIN` includes the apex in `compose.prod.yml` and `ecs.tf`.
- **Config and docs**: `SALES_EMAIL` (API) and the marketing build variables in `.env.example`; local `WEB_ORIGIN` adds `:3001`; turbo caches `out/**` and hashes `NEXT_PUBLIC_*` / `MARKETING_*`. `DEPLOYMENT.md` §9, the `SECURITY.md` asSystem row and bot-protection note, `ARCHITECTURE.md` layout, and the LAUNCH-CHECKLIST → Marketing site & legal section.

### Deviations from the plan

- **No CMS.** Blog, changelog and legal are MDX in the repo, published by a rebuild. That suits a small team; a headless CMS can feed the same pages later.
- **Comparison pages ship as drafts.** Statements about other vendors go stale and carry legal risk, so they stay unindexed until someone has checked them (LAUNCH-CHECKLIST).
- **The in-app `(marketing)` group stays** (`app.<domain>/`, `/pricing`, `/security`, deletion certificates). The apex is now served by `apps/marketing`. Redirecting the app's `/` to the apex is a one-line middleware change, left for when the domain is live.
- **Help centre and "Report a problem"** are Module 8.

### Checks

| Check | Result |
|---|---|
| Unit: `leads.service.spec.ts` (stores and normalises, emails sales with reply-to and confirms, honeypot, de-dup, disposable/blocked domains) | ✅ 3/3 |
| typecheck / lint / unit | ✅ 6/6 · 0 errors · 177/177 (29 suites) |
| `pnpm build` | ✅ 4/4 (marketing: 38 static pages, snapshot fallback logged; web: 63) |
| Playwright `apps/marketing/e2e/marketing.spec.ts` against the built export | ✅ 8/8 |
| `bash -n scripts/marketing-publish.sh`; YAML parse of `ci.yml` and `deploy.yml` | ✅ |
| `test/marketing.e2e-spec.ts` (3 tests) | ⏳ written, **not yet run** (Docker not running) |
| Playwright `platform.spec.ts`, Leads step (anonymous demo request → console → qualify with notes) | ⏳ written, not yet run (needs the API and database) |
| `terraform validate` on `marketing.tf` | ⏳ not available here; the CI `images` job runs fmt + validate |
| `[ext]` CloudFront/DNS, Turnstile on the apex, Plausible, Search Console, Lighthouse on production, legal review | LAUNCH-CHECKLIST.md §Marketing site & legal |

The Playwright suite builds the export against an API port nothing listens on and a fake analytics host, then serves `out/` the way Caddy does (`scripts/serve-out.mjs`). It covers:

- home hero, calls to action, JSON-LD and the OG image;
- pricing from the snapshot: INR/USD, monthly/yearly ($29 → $24.17 a month billed yearly), the seat estimate (₹4,396 for 5 users on Starter) and the seat cap;
- live API prices replacing the snapshot in the browser;
- the demo form from a switch page: UTM captured on the landing page, `kind=MIGRATION`, the system pre-filled, the exact payload checked, no honeypot value;
- the API's field errors shown inline with `aria-invalid`;
- draft legal and comparison pages: banner, `noindex`, left out of the sitemap; robots, RSS and `og.png` content type;
- analytics only after consent, remembered across reloads, withdrawable;
- unknown paths answered with the 404 page and status 404.

`test/marketing.e2e-spec.ts` covers:

- an anonymous demo request stored and normalised (country upper-cased, UTM, page, IP hash);
- a quick resend kept as one lead, the honeypot storing nothing, 422 for disposable domains and invalid fields;
- `/admin/leads` answering 401 anonymously and 403 to a workspace admin; a platform session listing, filtering by kind and text, qualifying with notes; 404s and 422 for an empty patch.

### Known limitations

- Prices in the static HTML are those of the last build (or the snapshot). Browsers replace them on load; crawlers that do not run JavaScript see the build-time prices.
- One social card for every page; no per-post images.
- Old hashed assets are never deleted from the bucket (kept for open tabs). They are small; add a lifecycle rule if that ever matters.
- Lighthouse has not been run. The pages are static, ship 103–160 kB of first-load JS, and load no web fonts or third-party scripts before consent.

---

## Module 8 — Support & launch (2026-12-23)

### What shipped

- **Help centre** (`packages/help`, new workspace package `@talentflow/help`):
  - a browser-safe catalogue of 25 articles in 7 categories, with app paths and keywords, plus `articlesForPath` (longest prefix first) and `searchHelp` (every word must match; title hits rank first);
  - `@talentflow/help/server` loads the MDX in `content/` and refuses a file whose front-matter title differs from the catalogue;
  - 25 articles, each checked against the code: roles and scopes, seats taken by pending invites, sample data counting toward limits, job and stage types, search syntax (`websearch_to_tsquery`), submission, interview, offer and placement states, email limits, dashboards and TV mode, goals, trial, grace and cooling-off periods, 2FA and recovery codes, export and erasure;
  - rendered statically in both apps (`generateStaticParams`, `dynamicParams = false`), so there is no file read at run time.
- **Marketing** `/help/` and `/help/<slug>/`: search, categories, related articles, TechArticle + BreadcrumbList JSON-LD, canonicals, a sitemap entry and a footer link.
- **In-app** `/help` and `/help/<slug>`: the same articles with in-app links. The help menu gains "Help for this page" (top 3 for the current path) and "Report a problem". Each article ends with "Still stuck?", which opens the support dialog with the subject filled in.
- **Report a problem**:
  - `lib/last-error.ts` keeps the last API failure for 30 minutes. It ignores expected answers (401, 402, 409, 422, 429, validation errors) and the support endpoint itself;
  - the dialog attaches the request id, the last error and, from the new `(app)/error.tsx` boundary, the error digest. The user sees exactly what is sent.
- **Ticket conversations**:
  - new `SupportTicketMessage` model (migration `20261228090000_phase5_support`, tenant-scoped, in `rls.sql` and `TENANT_MODELS`), plus `lastCustomerMessageAt` / `lastStaffMessageAt` on tickets;
  - customers: `GET /support/tickets/:id` (internal notes never returned) and `POST /support/tickets/:id/messages`. A reply reopens a ticket that is waiting on them or resolved, emails the support inbox and is audited. A closed ticket refuses replies (409);
  - `/support` rows open a drawer (`?ticket=` deep link, which the reply email uses) with the thread and a reply box.
- **Console → Support** (`/admin/support`, `SupportAdminController`, `SuperAdminGuard`):
  - lists every workspace's tickets with search (TF number, subject, email, workspace), state and category filters, and "waiting on us";
  - the drawer shows status, diagnostics and the thread. Staff can send a reply (emails the contact and sets *Waiting on you* by default) or add an internal note;
  - resolving emails the customer, and every action is audited in the ticket's workspace.
- **Transactional email set**:
  - `email-renderer.ts`: an isolated Handlebars instance, a shared `layout` partial (preheader, header with the logo or name, footer with the reason and `MAIL_COMPANY_ADDRESS`) and a `button` helper with a readable text colour. Every email has a plain-text part;
  - all 13 templates moved onto the layout, plus a new `security-alert`;
  - workspace branding (logo and colour) for the six emails a workspace sends to its own people or clients: invite, task assigned and reminder, goal update, report delivery and export ready. Only `http(s)` logos and `#RRGGBB` colours are accepted. `EmailBrandingService` reads the tenant through `asSystem` and caches it for 60 s.
- **Console → Emails** (`/admin/emails`): every template rendered from sample data in a sandboxed iframe, with HTML and plain-text tabs, and branded templates shown with a sample workspace brand.
- **Security notices** (`SecurityNoticesService`): emails for 2FA turned on, off or reset; recovery codes renewed or used; and a sign-in from a browser not seen in the user's last 50 sessions. A user's first sign-in sends nothing, and a failure to send never blocks the action.
- **Launch**:
  - `LAUNCH-CHECKLIST.md` gains "Support, help centre & email" and "Launch day" (go/no-go at T-7, T-1, launch smoke test, first week);
  - `MAIL_COMPANY_ADDRESS` added to `.env.example`, `deploy/vps/.env.example` and DEPLOYMENT.md;
  - `packages/help` added to the web Dockerfile and ARCHITECTURE.md.

### Deviations from the plan

- **No inbound email.** Customers reply in the app; the reply email links straight to the ticket. Parsing replies sent by email (SES inbound → ticket) is listed in the LAUNCH-CHECKLIST as a later step.
- **No screenshot upload** on "Report a problem". The request id, last error and digest locate the failure in the logs, and the user can attach files when staff ask.
- **Help is not a CMS.** Articles are MDX in the repo, like the blog, and a rebuild publishes them.

### Checks

| Check | Result |
|---|---|
| `packages/help` tests (25 articles, files match the catalogue, internal links resolve, allowed components only, `articlesForPath`, `searchHelp`) | ✅ 7/7 |
| Unit: `email-renderer.spec.ts`, `support-admin.service.spec.ts` (5), `security-notices.service.spec.ts` (4), `report-delivery-template.spec.ts` | ✅ |
| `pnpm typecheck` / `pnpm lint` / `pnpm test` | ✅ 7/7 · 0 errors (warnings: types 4, api 468, web 1) · api 208/208, help 7/7 |
| `prisma validate` + `migrate diff` against the previous schema | ✅ |
| `pnpm build` marketing / web | ✅ marketing: `/help` + 25 article pages · web: 91 static pages including `/help/[slug]` ×25, `/admin/support`, `/admin/emails` |
| Playwright `apps/marketing/e2e` (adds: 25 articles by category, search, article pages in the sitemap) | ✅ 9/9 |
| `test/support.e2e-spec.ts` (conversation both ways, internal notes hidden, closed refuses, isolation between workspaces, console access 401/403, email previews) | ⏳ written, **not yet run** (Docker not running) |
| `test/security-notices.e2e-spec.ts` (new browser alert, first sign-in silent, 2FA on, recovery codes renewed) | ⏳ written, not yet run |
| Playwright `onboarding.spec.ts` (help for this page, help search, Report a problem, `/support` reply) and `platform.spec.ts` (console reply → *Waiting on you*, email preview) | ⏳ written, not yet run (needs the API and database) |
| `[ext]` support inbox and rota, a legal review of the articles, a real-inbox render check (Gmail, Outlook, Apple Mail) | LAUNCH-CHECKLIST.md §Support, help centre & email |

### Known limitations

- Help search is client-side over titles, summaries and keywords, not the article bodies. With 25 articles that is enough; a search index can come with the CMS.
- An email client that blocks images shows the workspace name instead of the logo; the brand colour still applies.
- "New browser" compares browser and OS labels, not a device fingerprint. A browser upgrade on the same machine does not trigger an alert, but a second Chrome profile does not either.

---

## Phase 5 close-out (2026-12-23)

All nine items (Modules 0–8) are delivered on `phase-5`. Every module passes typecheck, lint, unit tests and the build.

- **Not yet run:** the database-backed suites from Modules 7 and 8 (`marketing`, `support` and `security-notices` e2e specs, and the new Playwright steps). Docker Desktop was not running on this machine, and starting it would bring up other projects' containers. Run `pnpm test:e2e` with the stack up before tagging `v0.5.0`.
- **`[ext]`:** everything that needs a live account (Razorpay and Stripe live keys, SES production access, DNS and certificates, Turnstile, Plausible, Sentry, the legal review) is code plus runbook, collected in `LAUNCH-CHECKLIST.md`.
