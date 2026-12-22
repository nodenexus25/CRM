# TalentFlow — Security

This document describes how TalentFlow protects tenant data. It is the engineering
companion to the public `/security` page. Each section names the code that enforces it.

- **Report a vulnerability:** security@talentflow.app. We aim to acknowledge within 2
  business days. Please do not test against other customers' workspaces.
- **Scope of this document:** the API (`apps/api`), web app (`apps/web`), workers and
  database. Infrastructure controls are in §8 and `docs/LAUNCH-CHECKLIST.md`.

---

## 1. Tenant isolation

TalentFlow is a shared-database, shared-schema multi-tenant system. Every tenant-owned row
carries `tenantId`. Isolation is enforced in three independent layers
(ARCHITECTURE.md §4.2):

1. **Request context.** The workspace comes from the authenticated session (and the
   subdomain), never from a request body. It is held in `AsyncLocalStorage`
   (`src/common/request-context.ts`).
2. **Prisma extension.** Every operation on a model in `TENANT_MODELS` is rewritten to
   include `tenantId`. With no tenant in context it throws `TenantIsolationError` instead of
   scanning all tenants (`src/infra/prisma/tenancy.extension.ts`).
3. **Postgres Row Level Security.** It binds the runtime role, so a bug in layers 1–2 or a
   raw query without a predicate still sees only the current tenant, or nothing.

Every module's e2e suite asserts that other tenants' records return **404** (not 403, which
would confirm the record exists). It also asserts `_own` scoping for permissions that have
one.

## 2. Database roles

| Role | Connection | Privileges | Purpose |
|---|---|---|---|
| `talentflow_migrator` | `DATABASE_MIGRATION_URL` | owns schema `public` and every table; `CREATEDB` outside production only (shadow DB) | migrations, `rls.sql`, seed, test fixtures. Never used by a request. |
| `talentflow_app` | `DATABASE_URL` | `SELECT/INSERT/UPDATE/DELETE` on tables, `USAGE` on sequences; **not owner, not superuser, NOBYPASSRLS, no CREATE on schema** | every HTTP request and every BullMQ job |
| `talentflow_system` | `DATABASE_SYSTEM_URL` | same DML grants; matched by the `system_access` policy (`USING (true)`); `log_statement = 'mod'` | `prisma.asSystem()` only (§3) |
| `talentflow` (bootstrap superuser) | `DATABASE_ADMIN_URL` | superuser | `pnpm db:roles` only; not configured in any running service |

How it works:
- `talentflow_app` statements in a tenant context run as `[set_config('app.tenant_id', $tenant, true), statement]`.
- Interactive transactions set the GUC first.
- The setting is transaction-local, so it never survives on a pooled connection.
- Without it, the `tenant_isolation` policy matches nothing.

Provisioning:
- `pnpm db:roles` (`prisma/setup-roles.ts`) runs idempotently for existing volumes.
- `docker/initdb/20-roles.sql` covers fresh volumes.
- `pnpm db:rls` applies the policies; `pnpm db:check-rls` verifies them (also in CI).

The check fails when:
- a tenant model is missing from `rls.sql`;
- a `tenantId` table is unclassified;
- a policy is missing;
- the runtime role owns relations or bypasses RLS;
- a probe count with no tenant, or an unknown tenant, returns rows.

Proof: `apps/api/test/database-roles.e2e-spec.ts` goes through the application's own
`PrismaService` and asserts:
- it connects as the restricted role, which owns 0 relations and cannot run DDL;
- a raw `count(*)` with no tenant returns 0;
- a raw query in a tenant context sees only that tenant;
- cross-tenant raw `INSERT` is rejected by RLS;
- interactive-transaction rollback stays atomic;
- `asSystem()` runs as the system role.

The full API e2e suite (480+ tests) runs as `talentflow_app_test` / `talentflow_system_test`.

## 3. `asSystem()`: the audited escape hatch

`PrismaService.asSystem(work)` switches `client`/`raw` to the system pool for the
duration of `work`. A client reference captured earlier is re-dispatched to the
system pool too. There are two audit trails:

- **Postgres:** every write by `talentflow_system` is logged (`log_statement = 'mod'`), so
  cross-tenant writes leave a server-side trail the application cannot suppress.
- **Code review:** every call site is listed below with its reason. A new call site must
  be added here in the same PR. Reviewers reject any one whose reason is not "the tenant
  is not known yet" or "the job spans tenants".

| Call site | Why it cannot run in a tenant context |
|---|---|
| `common/audit/audit.service.ts` `record` | writes an audit row for a tenant other than the ambient one (e.g. a login attempt before the workspace is resolved) |
| `infra/queue/worker-failure.service.ts` `onJobFailed` | BullMQ failure listener; no request context; records a dead letter that may belong to any tenant |
| `modules/admin/admin.service.ts` `listDeadLetters`, `resolveDeadLetter` | super admin console, cross-tenant by definition (guarded by `SuperAdminGuard`) |
| `modules/billing/billing-events.service.ts` `receive`, `process`, `replay`, `list`, `resolveTenant` | public provider webhook: the signed event is stored and its workspace resolved before any tenant is trusted; the event is then applied inside `runInTenant`. Replay/list are super admin (`SuperAdminGuard`) |
| `modules/billing/billing-lifecycle.service.ts` `sweep`, `step` | hourly billing clock across all workspaces; each change is then written inside `runInTenant` |
| `modules/billing/billing-reconcile.service.ts` `run`, `list` | nightly comparison of every paid subscription with its provider; fixes are written inside `runInTenant` |
| `modules/auth/auth.service.ts` `login`, `verifyEmail`, `resendVerification`, `forgotPassword`, `resetPassword`, `acceptInvite` | the tenant is unknown until the email/token is resolved |
| `modules/email/email-tracking.service.ts` `recordBounce`, `findByToken` | public webhook / tracking pixel; the token identifies the tenant |
| `modules/goals/goal-notifier.service.ts` `run` | nightly sweep over all tenants' goals; per-tenant work then runs in `runInTenant` |
| `modules/metrics/metrics-rollup.service.ts` `nightly` | enumerates tenants for the nightly rollup |
| `modules/metrics/metrics-settings.ts` `loadMetricsSettings` | reads `tenants.settings` (platform table) for a known tenant id from workers |
| `modules/rbac/rbac.service.ts` `grantNewKeysToSystemRoles` | boot-time grant of new permission keys to every tenant's built-in roles |
| `modules/report-delivery/act-as.service.ts` `run` | resolves the schedule owner before the job adopts their identity |
| `modules/report-delivery/exports.service.ts` `process`, `sweep`, `notify` | export worker / expiry sweep across tenants |
| `modules/report-delivery/report-delivery.service.ts` `sweep`, `deliver` | due-schedule sweep across tenants; delivery bookkeeping from the worker |
| `modules/tasks/task-reminders.service.ts` `sweep` | reminder sweep across tenants |

Narrowing candidates: `exports.process`, `report-delivery.deliver` and
`loadMetricsSettings` already know the tenant id. They can move to `runInTenant` and are
tracked for Phase 6.

## 4. Authentication and sessions

- Passwords are hashed with argon2id (`@node-rs/argon2`). Login is rate-limited per IP; repeated failures lock the account temporarily (`lockedUntil`), and attempts are audited.
- Access JWT (15 min) plus a rotating refresh token in an `httpOnly`, `Secure`, `SameSite=Lax` cookie. Reuse of a refresh token revokes the whole session family.
- CSRF: double-submit token (`tf_csrf` cookie + `x-csrf-token` header) on every mutating request.
- Signup refuses disposable mailboxes (built-in list + `BLOCKED_SIGNUP_DOMAINS`) and reserved workspace URLs (`RESERVED_SLUGS`: `www`, `app`, `api`, `admin`, `status`…), so a workspace can never shadow a platform host.
- Workspace URLs (`{slug}.talentflow.app`, or `/w/{slug}` without wildcard DNS) send `workspaceSlug` with the login: only that workspace's account is tried, so the same email in another workspace cannot sign in there. `GET /auth/workspaces/:slug` (public, rate-limited) returns only what the sign-in page shows: name, logo and brand colour. Slugs were already discoverable through `check-slug`, so it reveals nothing new.
- 2FA (TOTP + recovery codes), session list/revoke, password policy with breached-password check and IP allowlists: Phase 5 Module 4 (§9).

## 5. Authorisation

- Permissions are `resource:action` keys with `_all` / `_own` scope (`packages/types/src/permissions.ts`), checked by `PermissionsGuard` and re-checked in services for `_own`.
- Built-in roles are seeded per tenant; custom roles can only combine catalogue keys.
- Super admin endpoints are guarded by `SuperAdminGuard` and audited.

## 6. Payments (PCI DSS SAQ-A)

**TalentFlow never sees, transmits or stores card data.**
- Checkout uses the providers' hosted pages and elements only: Razorpay Checkout / Subscriptions and Stripe Checkout / Billing Portal.
- We store provider customer, subscription and payment ids, amounts and status.
- Webhooks (`POST /api/v1/billing/webhooks/{stripe|razorpay|fake}`) are public but authenticated by the provider's HMAC-SHA256 signature over the **raw** body (Stripe: `t=…,v1=…` with a 5-minute replay window; Razorpay: `X-Razorpay-Signature`). Unsigned or tampered bodies get 400 and are never stored.
- Each verified event is stored once (`billing_webhook_events`, unique `(provider, eventId)`), with card, bank, contact, name and address fields stripped (`sanitizePayload`), then processed by the `billing` worker (5 attempts, then dead-lettered; super admins can replay).
- Processing takes a per-workspace advisory lock and compares the event time with `subscriptions.providerUpdatedAt`, so an older event never overwrites a newer state. Payments are invoiced once per `(provider, providerPaymentId)`.
- Webhook secrets accept a comma-separated list, so rotation is "add the new secret, update the provider, remove the old one".
- The fake provider (local development and tests) is refused at boot when `NODE_ENV=production`.

## 7. Secrets and logging

- Secrets come from the environment (AWS Secrets Manager / SSM in production; `.env` locally). `.env` is git-ignored and `gitleaks` runs in CI on every push (`.gitleaks.toml`).
- Production boot refuses development placeholder JWT secrets, `COOKIE_SECURE=false` and a missing `DATABASE_SYSTEM_URL` (`src/config/validation.ts`).
- Logs never contain request bodies, headers, passwords, tokens, card data or candidate PII; log lines name ids, not people. Audit snapshots pass through `REDACTED_KEYS` (`src/common/interceptors/audit.interceptor.ts`), which replaces password, token and secret fields with `[redacted]`.

## 8. Dependencies and supply chain

- `pnpm audit --prod --audit-level high` gates CI.
- Transitive fixes are pinned with `pnpm.overrides` in the root `package.json`.
- **Accepted risk:** `GHSA-mrhx-c7xc-m3w5` (zod ≤ 4.6.5: memory growth when validating very large arrays without `.max()`).
  - The only fix is the zod 3 → 4 major across all three packages.
  - Mitigation: Express caps JSON bodies at 100 kB, which bounds the array size an attacker can submit.
  - Tracked for Phase 6; ignored via `pnpm.auditConfig.ignoreGhsas`.

## 9. Compliance features

Phase 5 Module 4 adds the following (this section is updated as they land):
- tenant data export;
- candidate export and erasure (DPDP / GDPR);
- retention policies;
- workspace deletion with a 7-day cooling-off period and a deletion certificate;
- audit-log retention by plan and audit export.
