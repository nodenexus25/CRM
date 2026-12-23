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
| `modules/email/email-tracking.service.ts` `recordBounce`, `findByToken` | public webhooks (shared-secret bounce webhook; SES via SNS, signature-verified) / tracking pixel; the message id or token identifies the tenant |
| `modules/goals/goal-notifier.service.ts` `run` | nightly sweep over all tenants' goals; per-tenant work then runs in `runInTenant` |
| `modules/metrics/metrics-rollup.service.ts` `nightly` | enumerates tenants for the nightly rollup |
| `modules/metrics/metrics-settings.ts` `loadMetricsSettings` | reads `tenants.settings` (platform table) for a known tenant id from workers |
| `modules/rbac/rbac.service.ts` `grantNewKeysToSystemRoles` | boot-time grant of new permission keys to every tenant's built-in roles |
| `modules/report-delivery/act-as.service.ts` `run` | resolves the schedule owner before the job adopts their identity |
| `modules/report-delivery/exports.service.ts` `process`, `sweep`, `notify` | export worker / expiry sweep across tenants |
| `modules/report-delivery/report-delivery.service.ts` `sweep`, `deliver` | due-schedule sweep across tenants; delivery bookkeeping from the worker |
| `modules/tasks/task-reminders.service.ts` `sweep` | reminder sweep across tenants |
| `modules/entitlements/overrides.service.ts` `toItems` | names the platform staff who granted an override; they belong to the platform workspace, not the customer's |
| `modules/compliance/retention.service.ts` `sweep` | lists workspaces for the nightly retention run; each one's erasures and purges then run inside `runInTenant` |
| `modules/compliance/workspace-deletion.service.ts` `executeDue`, `execute` | finds due deletions across tenants, then deletes a whole tenant (the tenant row is a platform table), copies its tax invoices to `retained_invoices` and writes the `deletion_certificates` row — both platform tables that outlive the tenant |
| `modules/compliance/workspace-deletion.service.ts` `certificate`, `notifyAdmins` | public certificate check by number (no tenant); admin emails for a deletion request read role grants of the ambient tenant only (`tenantId` filter) |
| `modules/platform/platform-metrics.service.ts` `live`, `rollup`, `summary` | the super admin console's SaaS metrics: one workspace's live numbers (every query filtered by `tenantId`), the nightly snapshot of every workspace, and the cross-tenant monthly summary from `platform_metric_snapshots` (a platform table) |
| `modules/platform/tenant-directory.service.ts` `list`, `detail`, `suspend`, `unsuspend`, `extendTrial`, `addNote` | the console's workspace directory and support actions; detail queries filter by the requested `tenantId`, actions are audited into that workspace's own log |
| `modules/platform/feature-flags.service.ts` `rules`, `list`, CRUD | `feature_flags` is a platform table; `list` reads every workspace's plan to count where a flag is on |
| `modules/platform/deliverability.service.ts` `report` | outbound email counts across workspaces (aggregates only; no addresses or bodies) |
| `modules/platform/maintenance.service.ts` `state`, `set` | the `maintenance` row of `platform_settings` (platform table, read through a 5-second cache by `MaintenanceGuard`) |
| `modules/platform/announcements.service.ts` | `announcements` is a platform table; the member's own `uiState` is read and written in tenant scope |
| `modules/platform/platform-audit.service.ts` `list` | the platform audit log: `audit_logs` across workspaces, staff actions by default |
| `modules/marketing/leads.service.ts` `request`, `list`, `get`, `update` | `leads` is a platform table (marketing-site demo and sales requests belong to no workspace). Written by the public form, read only by `SuperAdminGuard` routes |
| `modules/onboarding/support-admin.service.ts` `list`, `get`, `reply`, `update` | the console's Support page (Phase 5 / Module 8): TalentFlow staff read and answer `support_tickets` / `support_ticket_messages` of every workspace. Behind `SuperAdminGuard` (platform session); every reply, note and status change is audited into the ticket's own workspace log. Internal notes are filtered out of the workspace's own `GET /support/tickets/:id` (tenant scope, not `asSystem`) |
| `infra/mail/email-branding.service.ts` `brandFor` | the email worker reads one workspace's name, logo and brand colour (`tenants` is a platform table) for the header of workspace-branded templates; read-only, cached for a minute |
| `modules/matching/embeddings.service.ts` `sweep` | the two-minute embedding sweep (Phase 6 / Module 1) lists active workspace ids (`tenants` is a platform table); every read and write after that runs in `runInTenant`, and workspaces with AI off are skipped |
| `modules/careers/careers.service.ts` `resolveSite`, `siteById`, `settings`, `publishing` | a public careers URL names a workspace by slug; the `tenants` row (platform table) is read for its id, name, logo and brand colour only. Jobs, settings and postings are then read inside `runInTenant` |
| `modules/careers/careers.service.ts` `sweep` | the ten-minute job-board sweep finds postings whose job is no longer public across workspaces; each take-down runs inside its own tenant |
| `modules/open-api/api-keys.service.ts` `authenticate` | an API key is what names its workspace, so the keyed hash is looked up across workspaces (one unique-index read, `api_keys` only). Everything after it runs as the key's owner in that tenant |
| `modules/webhooks/webhooks.service.ts` `cleanup` | the nightly job deletes delivery logs older than 30 days in every workspace (`webhook_deliveries`, finished rows only) |
| `modules/portal/portal-access.service.ts` `authenticate` | a portal magic link is what names its workspace, so the token's SHA-256 is looked up across workspaces (one unique-index read, `portal_access_tokens` with the tenant's status). Everything after it runs inside `runInTenant`, scoped to the token's candidate or client |
| `modules/integrations/integrations.service.ts` `sweep` | the five-minute mail sweep lists active, mail-enabled connections in every workspace (`mailbox_connections`: id and tenant only) and queues one sync per connection; each sync then runs inside `runInTenant` |

Narrowing candidates: `exports.process`, `report-delivery.deliver` and
`loadMetricsSettings` already know the tenant id. They can move to `runInTenant` and are
tracked for Phase 6.

## 4. Authentication and sessions

- Passwords are hashed with argon2id (`@node-rs/argon2`). Login is rate-limited per IP; repeated failures lock the account temporarily (`lockedUntil`), and attempts are audited.
- Access JWT (15 min) plus a rotating refresh token in an `httpOnly`, `Secure`, `SameSite=Lax` cookie. Reuse of a refresh token revokes the whole session family.
- CSRF: double-submit token (`tf_csrf` cookie + `x-csrf-token` header) on every mutating request.
- Signup refuses disposable mailboxes (built-in list + `BLOCKED_SIGNUP_DOMAINS`) and reserved workspace URLs (`RESERVED_SLUGS`: `www`, `app`, `api`, `admin`, `status`…), so a workspace can never shadow a platform host.
- Workspace URLs (`{slug}.talentflow.app`, or `/w/{slug}` without wildcard DNS) send `workspaceSlug` with the login: only that workspace's account is tried, so the same email in another workspace cannot sign in there. `GET /auth/workspaces/:slug` (public, rate-limited) returns only what the sign-in page shows: name, logo and brand colour. Slugs were already discoverable through `check-slug`, so it reveals nothing new.
- **Two-factor (TOTP, RFC 6238).** SHA-1, 6 digits, 30-second steps, ±1 step of clock drift. A matched step is stored (`lastUsedStep`, conditional update), so a code cannot be replayed even inside its window. The secret is encrypted with AES-256-GCM (`SECURITY_ENCRYPTION_KEY`; `v1.iv.tag.ciphertext`). Ten recovery codes, shown once, stored as SHA-256 hashes and burned on use.
- **Sign-in with 2FA** is two calls: the password returns a challenge (random token, only its hash in Redis, 5 minutes, 5 attempts, single use) and no cookies; `POST /auth/login/2fa` with a code or a recovery code issues the session. The session records `authMethod` (`password+totp`, `password+recovery`).
- **Remembered devices** ("don't ask again", `TRUSTED_DEVICE_DAYS`): an `httpOnly` `tf_td` cookie holding a random token whose hash is in `trusted_devices`. It only skips the code for that user; resetting or changing the password, an admin 2FA reset or "Forget" revokes it.
- **Sessions.** Each refresh-token family is a session: device, IP, sign-in method, last activity. Revoking one (or "sign out everywhere else", or an admin "sign out member") revokes its refresh tokens **and** marks the family in Redis (`session:revoked:{sid}`, kept for the access-token lifetime), so the 15-minute access token stops working at once instead of at expiry. Changing the password signs out every other session; a password reset signs out all of them.
- **Security emails** (Phase 5 / Module 8, `security-notices.service.ts`, template `security-alert`, cannot be turned off): 2FA turned on or off, an admin 2FA reset, new recovery codes, a sign-in with a recovery code, and a sign-in from a kind of browser the account has never used (compared by "Chrome on Windows"-style description against the last 50 sessions, so a browser update does not trigger it; the very first sign-in does not either). Each names the workspace, time, browser and IP. A failed enqueue is logged and never blocks the action. Security, account, billing and support emails always carry TalentFlow's branding, never a workspace's, so a workspace's logo cannot dress up a phishing-shaped message.
- **Workspace security policy** (`tenant_security_policies`, cached 60 s, `PUT /security/policy`, admins):
  - *Require 2FA.* Members without it get 403 `TWO_FACTOR_SETUP_REQUIRED` everywhere except their security settings and sign-out (`@AllowDuringSecuritySetup`). The admin switching it on must have 2FA already, and members cannot turn theirs off while it is required.
  - *IP allowlist* (IPv4/IPv6 CIDR, `node:net` BlockList): checked at password sign-in, at refresh and on every request (403 `IP_NOT_ALLOWED`). A save that would exclude the admin's own address is refused. Behind a proxy the client IP comes from Express `trust proxy`, set to exactly `TRUST_PROXY_HOPS` hops (1 behind Caddy or the ALB), so a client cannot pick its own address with a forged `X-Forwarded-For`.
  - *Passwords:* minimum length (10–128), breached-password refusal (HIBP range API with `Add-Padding`, k-anonymity: only 5 hex characters of the SHA-1 leave the server; fails open after `HIBP_TIMEOUT_MS`), refusal of passwords containing the user's name or email, optional expiry (403 `PASSWORD_EXPIRED` until changed).
  - *Session lifetime:* sign every session out after N days, however active (checked at refresh from the family's first token).
  - Impersonating platform staff are exempt from the 2FA, IP and expiry rules; their own controls are in §5a.
- **SSO.** SAML 2.0 / OIDC settings can be stored (the OIDC client secret encrypted, write-only) and our service-provider URLs are shown, but the sign-in flow is **not implemented**: `available: false`, and enforcing SSO is refused. It ships with the first Enterprise customer; this paragraph changes when it does.

## 5. Authorisation

- Permissions are `resource:action` keys with `_all` / `_own` scope (`packages/types/src/permissions.ts`), checked by `PermissionsGuard` and re-checked in services for `_own`.
- Built-in roles are seeded per tenant; custom roles can only combine catalogue keys.
- Super admin endpoints are guarded by `SuperAdminGuard` and audited.

## 5a. Platform staff (super admin console)

- **A separate sign-in.** `POST /auth/admin/login` only knows users with `isSuperAdmin` in the platform workspace (`tenants.isPlatform`), and refuses them unless 2FA is on. It always answers with a challenge, never a session; the code then issues a session whose `authMethod` starts with `admin:` (carried in the access token as `amr`). It never remembers the device.
- **Only a platform session reaches the console.** `SuperAdminGuard` requires `isSuperAdmin` **and** a platform session (`isPlatformSession`), else 403 `PLATFORM_SESSION_REQUIRED` (the web sends staff to `/admin/login`). The same person signed in the normal way is an ordinary member of the platform workspace. Impersonation (`X-Tenant-Id`) and `POST /auth/switch-tenant` need a platform session too.
- **Network.** `PLATFORM_ADMIN_IP_ALLOWLIST` (CIDR list; empty = anywhere) is checked at the platform sign-in, at every refresh of a platform session and by `SuperAdminGuard` on every console request.
- **Short sessions.** A platform session ends `PLATFORM_SESSION_HOURS` (8) after sign-in, however active; the refresh refuses it after that.
- **Audit.** Console actions on a workspace (suspend, lift, extend trial) are written to **that workspace's** audit log with the staff member as actor, so its admins see them; impersonated writes are flagged `isImpersonated`. Flags, maintenance, queue and announcement changes are audited in the platform workspace. *Platform → Audit log* shows all of it. Internal notes on a workspace are platform-only and never reach the customer.
- **Queues without payloads.** The console's queue view returns job ids, names, the tenant id and the failure reason only; job data can hold candidate details and never leaves the server.
- **Maintenance mode** (`read_only` refuses writes, `full` refuses everything, 503 `MAINTENANCE`) never blocks platform sessions or the `@AllowDuringMaintenance()` routes: health, sign-in/refresh/sign-out/session, the public status, announcements, payment webhooks and email tracking.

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

- Secrets come from the environment (AWS Secrets Manager / SSM in production; `.env` locally). `.env` is git-ignored and `gitleaks` runs in CI on every push (`.gitleaks.toml`). No image contains a secret; `NEXT_PUBLIC_*` build arguments are public values only (`docs/DEPLOYMENT.md` §1–2).
- Production boot refuses development placeholder JWT secrets, `COOKIE_SECURE` other than `true`, and a missing `DATABASE_SYSTEM_URL` (`src/config/validation.ts`). Boolean variables accept exactly `true`/`false`: `z.coerce.boolean()` used to read the string `"false"` as true, which let `COOKIE_SECURE=false` past this check.
- Logs never contain request bodies, headers, passwords, tokens, card data or candidate PII; log lines name ids, not people. Audit snapshots pass through `REDACTED_KEYS` (`src/common/interceptors/audit.interceptor.ts`), which replaces password, token and secret fields with `[redacted]`.
- **Structured logs** (`LOG_FORMAT=json`, the production default; `src/runtime/logging.ts`):
  - Request logs carry method, path (query string stripped: reset and invite tokens travel in links), status, duration, `requestId`, `tenantId` and `userId`.
  - pino redacts the `authorization`, `cookie`, `set-cookie`, CSRF, Turnstile, webhook-secret and payment-signature headers, and password, token, secret and code fields (`LOG_REDACT_PATHS`, `src/runtime/scrub.ts`).
  - `/health` probes are not logged.
- **Error reporting** (`SENTRY_DSN`, optional; `src/runtime/instrument.ts`):
  - Only unexpected errors are sent: 5xx responses, jobs that fail for good, boot failures.
  - User, cookie, body, query-string and sensitive-header collection are all off.
  - `beforeSend` runs `scrubEvent`. It replaces any value whose key looks sensitive (password, secret, token, cookie, signature, OTP, recovery code…). It also masks email addresses, `Bearer`/`Basic` credentials and card- or phone-like digit runs in messages, exception values and breadcrumbs.
  - Tags are ids only: request id, tenant id, route.
- **Bot protection.** Signup, forgot-password and the marketing site's demo form (`POST /public/demo-requests`) require a Cloudflare Turnstile token (`X-Turnstile-Token`, `HumanCheckGuard`) when `TURNSTILE_SECRET_KEY` is set.
  - The demo form also has a honeypot field (answered 202, nothing stored or sent), the per-IP auth rate limit, a 10-minute de-duplication per email, and the disposable-domain check. Leads keep a daily-salted hash of the IP, never the address.
  - Verification is server-side, with the client IP, and **fails closed**: if Cloudflare is unreachable the request is refused (403 `HUMAN_CHECK_FAILED`), not let through.
  - The per-IP auth rate limit applies on top.
- **Edge limits.**
  - Caddy (VPS) allows 30 requests/min per IP to `/api/v1/auth/*` and 600 requests/min to the rest of the API. AWS WAF allows 100 and 3000 per 5 minutes, plus the AWS common and known-bad-input rule sets.
  - Signed provider webhooks are exempt; the API's Redis-backed per-route limiter applies behind both.
- **SES/SNS webhook** (`POST /email/webhooks/ses`; `src/modules/email/ses-notifications.ts`):
  - Only accepts topics listed in `SES_SNS_TOPIC_ARNS`.
  - Verifies the SNS signature (v1 SHA-1 / v2 SHA-256). The certificate is fetched only from `https://sns.<region>.amazonaws.com/….pem`, without following redirects, and cached for a day.
  - Follows a subscription link only to an SNS host.
  - A forged or unsigned body is refused before anything is recorded.

## 8. Dependencies and supply chain

- `pnpm audit --prod --audit-level high` gates CI.
- Transitive fixes are pinned with `pnpm.overrides` in the root `package.json`.
- **Accepted risk:** `GHSA-mrhx-c7xc-m3w5` (zod ≤ 4.6.5: memory growth when validating very large arrays without `.max()`).
  - The only fix is the zod 3 → 4 major across all three packages.
  - Mitigation: Express caps JSON bodies at 100 kB, which bounds the array size an attacker can submit.
  - Tracked for Phase 6; ignored via `pnpm.auditConfig.ignoreGhsas`.

## 9. Compliance features

Code: `apps/api/src/modules/compliance/*`. Everything here stays reachable while a workspace is read-only or suspended: leaving with your data must always be possible.

- **Workspace export** (`POST /compliance/exports`, admins): the `compliance` worker builds one zip — every table as JSON Lines and CSV, resume and attachment files up to 250 MB (the rest listed in `files/NOT_INCLUDED.txt`), and a README. Password hashes, token hashes, 2FA secrets, recovery codes and embeddings are never exported. CSV cells starting with `= + - @` are prefixed with `'` so a spreadsheet does not run them. The file is stored under `data-exports/{tenantId}/`, the requester is emailed, downloads are 15-minute signed links, and the sweep deletes it after 7 days. One export at a time per workspace.
- **Candidate access request** (`POST /compliance/candidates/:id/export`, `candidate:export` + `candidate:view_pii`): profile, contact details, work history, applications, notes, activities, emails, tasks and resume files, as a zip, built on request. Audited.
- **Candidate erasure** (`POST /compliance/candidates/:id/erase`, `candidate:delete` + `candidate:view_pii`, typed name + reason): DPDP Act 2023 §12 / GDPR Art. 17. In one transaction it deletes contact rows, work history, skills, resumes, notes, activities, emails, tasks, attachments, tags, custom-field values, the search embedding and the candidate's stored match runs (and drops them from job rankings) and AI summary; clears submission documents, client feedback and rejection text on the applications; clears the field-level `changes`/`snapshot` of the audit entries about the candidate and their applications; and turns the candidate into an anonymous "Erased candidate" shell (status `ERASED`, archived), so placements and fee reports keep adding up. Files are deleted from storage after the commit. An `erasure_records` row keeps when, why, by whom and how much — plus HMAC-SHA256 hashes (keyed with `SECURITY_ENCRYPTION_KEY`) of the normalised emails and phones, so a later import can tell the person was erased without the data being kept.
- **Retention** (nightly `compliance` sweep, 01:45 IST): candidates with no edit, contact, application change or timeline activity for `candidateRetentionMonths` (workspace setting, off by default, 6–240) are erased with source `retention`, 200 per workspace per night. Audit entries older than the plan's retention (Starter 30, Growth 180, Pro 365, Enterprise 730 days) are deleted; a workspace may shorten it, not below 90 days.
- **Audit export** (`POST /compliance/audit-log/export`, `audit:read`): CSV of the trail for a date range (at most 200 000 rows per file), via a signed link. Audited.
- **Workspace deletion** (`/compliance/deletion`, `tenant:delete`): typed workspace name + password, not available to impersonating staff or the platform workspace. Every admin is emailed; the workspace keeps working; any admin can cancel during `WORKSPACE_DELETION_COOLING_DAYS` (7). Then the sweep — also for workspaces the billing lifecycle scheduled after a long suspension — (1) copies issued tax invoices to `retained_invoices` for `INVOICE_RETENTION_YEARS` (8; the PDFs under `invoices/` stay), (2) deletes the tenant and every row with it, (3) purges its storage prefixes, (4) writes a `deletion_certificates` row (`DC-2026-000123`: what was removed, what was kept and why, SHA-256 of the certificate document) and emails it. Anyone can verify a certificate at `/deletion-certificates/{number}`. The certificate keeps the workspace name and the requester's email: that is the proof of who asked.
- **Not yet:** a scheduled purge of `retained_invoices` past `retainUntil` (first rows expire in 2034 — tracked for Phase 6), and import-time warnings using the erasure hashes (the lookup `ErasureService.wasErased` exists; wiring it into imports is Phase 6).

## 10. AI and integrations (Phase 6)

Code: `apps/api/src/modules/ai/*`, and the integration modules added in later Phase 6 modules.

- **What leaves the platform.** With `LLM_PROVIDER=regex` (the default) and `EMBEDDING_PROVIDER=local`, nothing does: every AI feature answers from offline heuristics. With a provider configured, only the text a feature needs is sent (a résumé to parse, a job's fields, a search query) to Anthropic (official SDK) or OpenAI over their APIs. Summaries and matching leave out email addresses and phone numbers. Settings → AI tells the workspace which provider is in use and what is sent.
- **Off switches.** A workspace admin can turn AI off (`settings.aiEnabled`), and nothing then runs or is sent. The platform can turn it off everywhere (`LLM_PROVIDER=none`).
- **Prompt injection.** Untrusted text (résumés, job descriptions, emails, pages) goes into prompts only inside `<document>` blocks (`prompt-safety.ts`). Copies of the closing tag and control characters are stripped, and every system prompt states that the block is data, never instructions. Model output is parsed and validated against a schema before anything is stored. A model never chooses an action, a recipient or a record.
- **Fairness.** Job-description and summary prompts forbid stating or inferring protected characteristics (age, gender, ethnicity, nationality, religion, caste, marital or family status, disability, health, appearance) and allow only facts from the brief or profile. Drafts carry advisory inclusive-language warnings. A candidate summary describes the work, never the person, and is labelled as AI-written with its provenance. Nothing an AI writes is saved to a job or sent anywhere without a person choosing to.
- **Public careers surfaces (Module 3).** `/public/careers/*` and `/public/feeds/*` are unauthenticated. They show only jobs that are open, published by a person (`publishOnCareers`) and in a workspace whose careers page is on and not suspended. Nothing internal leaves: no client name, bill rate, owner, notes or pipeline. Pay is shown only with `showPay`. The application form is rate-limited per IP (the sign-in budget), behind Turnstile when it is configured, and has a honeypot that answers like a success and stores nothing. Consent is required and recorded on the candidate (`processingConsentAt`, `processingConsentSource`). An application matched to an existing candidate by email adds the application and résumé but never changes the profile. The résumé goes straight to storage through a presigned PUT bound to its content type, and is then confirmed with an HMAC-signed, 30-minute token bound to the workspace and the résumé. The file is re-checked (size, magic bytes) exactly as for an internal upload. Feed XML is CDATA-wrapped with `]]>` split, and the JSON-LD script escapes `<`.
- **Public REST API (Module 4).** `/api/v1/open/*` takes personal API keys (`tf_live_` + 24 random bytes) and nothing else; API keys are refused on every other route, so a leaked key cannot drive the web app's surface. Only an HMAC-SHA256 of the key under the platform encryption key is stored, with a 16-character display prefix. A key acts as its owner, resolved on every call like a session (a disabled user or a suspended workspace stops it), with the owner's *current* permissions intersected with the key's scopes (`API_SCOPE_PERMISSIONS`). The scopes never include workspace, role, delete, export or billing powers, and a key is never a super admin. The workspace IP allowlist applies; 2FA and password age do not (no person signs in). Keys expire after 30 / 90 / 365 days or never, and can be revoked by their owner or a workspace admin. Each key is rate-limited (`API_RATE_LIMIT_PER_MINUTE`, Redis fixed window, `X-RateLimit-*` headers, 429 + `Retry-After`), and each call is metered against `apiCallsPerMonth` with a random idempotency key (a client-chosen request id could otherwise be replayed to dodge metering). Unknown keys are counted per IP (30 a minute, then 429). Responses use hand-picked public shapes (`open-mappers.ts`): no margins, bill rates, custom fields, contacts or list memberships. Plans without API calls (Starter) cannot create keys or webhooks (402). Key creation and revocation are audited, as are writes made through the API.
- **Webhooks (Module 4).** Endpoint management is admin-only (`tenant:manage_settings`). The signing secret (`whsec_…`) is sealed with AES-256-GCM and shown once, at creation and rotation. Each delivery is signed `X-TalentFlow-Signature: t=<unix>,v1=<HMAC-SHA256(secret, "t.body")>` and carries `X-TalentFlow-Event` and `X-TalentFlow-Delivery` (for de-duplication). Payloads are thin (ids, names, states), with no email, phone, pay or notes. SSRF: URLs must be https with no credentials, and literal or resolved addresses in loopback, private, link-local (cloud metadata), CGNAT, multicast, reserved and documentation ranges are refused, both when the URL is saved and inside the socket's DNS lookup on every delivery, which also defeats DNS rebinding. Redirects are never followed, there is a 10-second timeout, and only the first 2 KB of the answer is kept. `WEBHOOK_ALLOW_PRIVATE_TARGETS` (http and private addresses) is ignored in production. Failed deliveries retry eight times with exponential backoff, about two hours in all. After five deliveries in a row fail every attempt, the endpoint is switched off and says why. A customer's broken receiver never reaches the platform's dead-letter table. Delivery logs are kept for 30 days.
- **Mailbox and calendar sync (Module 5).** A user connects only their own Google or Microsoft account, and every connection is personal: other users, admins included, cannot see, change or use it (404). OAuth asks for the narrowest scopes that do the job: Gmail `gmail.readonly` + `gmail.send` + `calendar.events` (never full `mail.google.com`); Graph `Mail.Read`, `Mail.Send`, `Calendars.ReadWrite`, `User.Read`, `offline_access`. The `state` is an HMAC-signed, ten-minute token binding workspace, user and provider, so a callback cannot attach an account to someone else; the callback is public, trusts only that state, and always answers with a redirect to the web app. Access and refresh tokens are sealed with AES-256-GCM and never leave the API. Sync stores only messages to or from an address that is already a candidate in the workspace, as plain text (100 KB cap) with headers needed for threading; everything else in the mailbox is read for its addresses and discarded. Each message is stored once (unique per connection and provider id). Interview events carry the title, time, link and attendees, not notes or feedback. A revoked or expired grant marks the connection `NEEDS_RECONNECT` instead of retrying; email then falls back to the platform mailer. Disconnecting removes the events TalentFlow created, revokes the grant at the provider and deletes the tokens; linked mail stays on candidate timelines. The fake providers (`INTEGRATIONS_FAKE_ENABLED`) never run in production.
- **Candidate and client portals (Module 6).** Access is by magic link only: `tfp_` + 32 random bytes, stored as a SHA-256, shown or emailed once, expiring after 7, 30 or 90 days (24 hours when a candidate asks for one on the careers page) and revocable by anyone who can edit the candidate or client. The link carries the token in the URL fragment, which browsers never send to a server or put in a `Referer`; the portal page moves it into the tab's session storage and clears the address bar, and sends it back as `X-Portal-Token` (allowed by CORS, redacted from logs). It is not a session: it opens only `/public/portal/*`, never the app or the public API, and no cookie is set, so CSRF does not apply. Every call re-checks the token (revoked, expired, workspace suspended, candidate erased or deleted, contact or client deleted, and for clients the `clientPortal` feature) and runs in its workspace scoped to its candidate or client. A candidate sees only their own applications, and only those they applied for or a recruiter has moved past sourcing, as plain states, never stage names; they may change phone, title, company, headline, location, LinkedIn URL and notice period (not their email), upload a résumé through the same verified presigned flow as the careers page (an HMAC upload token bound to workspace, candidate and résumé), and withdraw. A client contact sees only submitted (not draft) candidates on their own company's jobs, with name, title, location and experience: no email, phone, pay, notes or internal stages. The résumé is the submission PDF, which honours the recruiter's hide-contact choice, behind a short-lived signed URL. Feedback is stored as `client_feedback`, moves only the client-facing submission status, never the internal pipeline, and notifies the owner. The self-service request answers the same way for known and unknown addresses and for workspaces without a careers page, sends at most three links a day per candidate, and is rate-limited per IP. Link creation and revocation, profile changes, withdrawals and feedback are audited and put on the timeline.
- **Sourcing extension (Module 7).** `apps/extension` (Chrome MV3) uses the public API with a personal API key and has no other backend. Permissions are `activeTab`, `scripting` and `storage`, plus one optional host permission for the configured API origin, requested when the user connects. The page is read only when the user clicks, and nothing on it is changed. The key lives in `chrome.storage.local` (not synced) and is sent only as a bearer token, over https except to localhost, with cookies omitted and redirects refused. Everything shown from a page goes through `textContent` and input values under a `script-src 'self'` CSP. The API's `POST /open/candidates/duplicates` (scope `candidates:read`) returns id, name, company and match type only, never another candidate's contact details, at most ten matches. `/open/me` now also returns the web app URL for links to records.
- **Job boards.** API publishers send only the public job fields and the apply URL. Their credentials are platform environment variables, never stored per workspace. A board's error text is kept on the posting (500 characters) for the recruiter to read.
- **Accountability.** Every AI call writes an `ai_requests` row (tenant-scoped, RLS): feature, user, provider, model, tokens, credits, latency and any error. The prompt and the answer are not stored there. Credits are charged only when a model answers, idempotently per request.
