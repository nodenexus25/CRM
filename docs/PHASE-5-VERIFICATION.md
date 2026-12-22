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
