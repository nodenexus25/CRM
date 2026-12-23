# TalentFlow — Phase 5 Plan (SaaS, Billing & Launch)

Status: **complete** (2026-12-23, see [`PHASE-5-VERIFICATION.md`](./PHASE-5-VERIFICATION.md)) · owner: full-stack + platform · depends on: Phase 4 (`v0.4.0`, verified —
see [`PHASE-4-VERIFICATION.md`](./PHASE-4-VERIFICATION.md))

Everything needed to sell TalentFlow to paying customers and run it safely in production: real
database-level isolation, plans and entitlements, Razorpay + Stripe billing with GST invoices,
self-serve onboarding, account security and data rights, platform operations, production
infrastructure, the marketing site and launch readiness.

Legend: `[x]` done · `[~]` in progress · `[ ]` pending · `[ext]` needs an external account or a
live environment and is delivered as code + runbook, verified locally

---

## 0. Gate check

| Gate | Result |
|---|---|
| Working tree | clean, branch `phase-5` from `main` @ `d2dbaa7` (`v0.4.0`) |
| `pnpm typecheck` / `lint` / `test` / `build` / `test:e2e` | run sequentially at the start of the phase — results in `PHASE-5-VERIFICATION.md` §Gate |
| `docs/SECURITY.md` | missing — created in Module 0, completed in Module 4 |
| `PARSER-V2-VERIFICATION.md` | not present: Parser v2 has not shipped, so the worker image does **not** bundle LibreOffice/Tesseract (a build arg adds them later) |

### 0.1 What already exists (and what does not)

| Brief assumes | Reality | Phase 5 action |
|---|---|---|
| `Plan`, `Subscription`, `Invoice` from Phase 1 | Present but minimal: one price + currency per plan, flat limit columns, `features` JSON, no versions, no seat price, no tax fields | Extend (Module 1/2): `PlanVersion` holds prices per currency + entitlements; `Subscription` points at a version; `Invoice` gains GST fields |
| A super admin area | Only Platform → Failed jobs (Phase 4 close-out) and `SuperAdminGuard` | Module 5 builds the platform console around it |
| The API sets `app.tenant_id` | It does not; it connects as the table owner (`ARCHITECTURE.md` §4.2) | Module 0 |
| A parser usage tracker to hook into | `resume-parse` queue + `CandidateResume.parser`; no credit counter | Module 1 meters parses at the parse job |

### 0.2 What this environment cannot do — delivered as code + runbook

These need accounts, money, DNS or a live cloud and are marked `[ext]`. Each ships as working
code, configuration and a runbook, is exercised locally (mocks, recorded fixtures, local Docker),
and is listed in `LAUNCH-CHECKLIST.md` for the owner to complete:

- Razorpay / Stripe **test-mode** end-to-end runs (need test keys). Verified with recorded
  webhook fixtures, real signature algorithms and a fake provider that implements the same
  interface.
- AWS / VPS provisioning, staging and production deploys, wildcard DNS and certificates.
- Restore drill **on staging**, k6 load test **on staging**, Lighthouse **on staging**: run
  against the local stack and recorded as local numbers.
- SES domain verification (SPF/DKIM/DMARC), Sentry projects, uptime/status page accounts.
- Merging the PR and tagging `v1.0.0-rc.1` need the owner's confirmation.

---

## 1. Module 0 — Security debt

### 1.1 Database roles

| Role | Login | Owns schema | RLS | Used by |
|---|---|---|---|---|
| `talentflow_migrator` | yes | **yes** (tables, sequences) | bypassed as owner (RLS is `NO FORCE`) | `prisma migrate deploy`, `rls.sql`, seed. `DATABASE_MIGRATION_URL` |
| `talentflow_app` | yes | no | **bound**: `tenant_isolation` policy | API + worker, every tenant request and job. `DATABASE_URL` |
| `talentflow_system` | yes | no | explicit `system_access` policy (`TO talentflow_system USING (true)`), **no `BYPASSRLS`** | `prisma.asSystem()` only: login-by-email, signup, cross-tenant sweeps, rollup scheduling, billing sync, super admin. `DATABASE_SYSTEM_URL` |

`BYPASSRLS` is avoided on purpose: managed Postgres (RDS) restricts it, and a named policy in
`rls.sql` is auditable in one place. Both runtime roles get `SELECT, INSERT, UPDATE, DELETE` on
tables and `USAGE, SELECT` on sequences only — no DDL, no `TRUNCATE`, no ownership — plus
default privileges for tables the migrator creates later.

### 1.2 Setting `app.tenant_id`

`PrismaService.client` becomes a context-aware accessor:

- **Tenant context** (request or `runInTenant`): the app-role client. Every operation outside a
  transaction runs as a two-statement batch transaction
  `[SELECT set_config('app.tenant_id', $tenant, true), <query>]` (transaction-local, so it can
  never leak to the next user of a pooled connection). Interactive transactions set it once as
  their first statement; batch transactions get it prepended. Detection uses Prisma's
  `__internalParams.transaction` (pinned by a unit test so an upgrade that removes it fails loudly).
- **System context** (`asSystem`): the system-role client. Every call site is listed with its
  reason in `SECURITY.md` §Access, and `asSystem` logs a debug line with its label.
- Layer 2 (tenant `where`/`data` injection) is unchanged and still throws without a tenant.

Cost: two extra round trips per non-transactional statement (`BEGIN`/`set_config`/`COMMIT`),
measured with `perf:check` before and after and recorded.

### 1.3 Checks

- `pnpm db:check-rls` (CI): every `TENANT_MODELS` table is listed in `rls.sql` **and** has the
  `tenant_isolation` policy live in the database; every table with a `tenantId` column is
  classified. Fails the build otherwise.
- e2e: the whole API suite runs with the API on `talentflow_app_test` / `talentflow_system_test`;
  a raw query as the app role without `app.tenant_id` returns zero rows on every tenant table.
- `pnpm audit --audit-level high` clean (or documented exceptions); gitleaks in CI.

---

## 2. Module 1 — Plans, entitlements & usage metering

### 2.1 Entitlement model

```
Plan (code, name, sortOrder, isPublic)
 └─ PlanVersion (version n, status draft|active|retired, trialDays,
                 prices: [{currency INR|USD, interval month|year, baseMinor, seatMinor, includedSeats}],
                 limits:   {seats, activeJobs, candidates, storageGb, aiParsesPerMonth,
                            aiCreditsPerMonth, emailsPerDay, scheduledReports, customDashboards, apiCallsPerMonth},
                 features: {reportBuilder, customDashboards, scheduledReports, clientPortal, deals,
                            commissions, brandedResumes, customFields, sso, prioritySupport},
                 auditRetentionDays, overage: {key: 'block'|'allow'})
Subscription → planVersionId  (a price change creates version n+1; existing subscribers keep n
                               until renewal, when the reconciler moves them if the owner opts in)
TenantEntitlementOverride (tenant, key, value, expiresAt, reason, grantedBy)   — audited
AddOnPack (code, key, quantity, priceMinor per currency) + TenantAddOn (purchased, consumedQty)
UsageEvent (tenant, key, quantity, occurredAt, idempotencyKey UNIQUE)
UsageMonthly (tenant, key, month, quantity)                 — derived, idempotent upsert
```

Effective entitlements = plan version ⊕ unexpired overrides ⊕ unconsumed add-ons, computed by
`EntitlementService`, cached in Redis under `ent:{tenant}:{version}` and invalidated on plan,
override and add-on changes. API: `can(feature)`, `limit(key)`, `usage(key)`,
`assertWithinLimit(key, adding)`. `@RequiresFeature('reportBuilder')` guards routes; limit checks
run before writes and answer **402 `PLAN_LIMIT_REACHED`** with `{ key, limit, usage, upgradeTo }`.
Reads and exports are never gated by limits (enforced by a test that walks every `GET` and
export route of a tenant at 0 remaining quota).

Warnings at 80 % and 100 % per key per period, claim-once (`UsageAlert` row), in-app + email to
tenant admins.

### 2.2 Workspace access state

One derived state, `TenantAccess`: `full` | `read_only` | `suspended`. A global
`AccessStateGuard` turns every non-`GET` into **402 `WORKSPACE_READ_ONLY`** (except billing,
auth, profile and export routes) when read-only, and everything except billing/auth into 403
when suspended. The web shows a banner and disables write buttons via `useEntitlements()`.

---

## 3. Module 2 — Billing & payments

### 3.1 Provider design

```ts
interface PaymentProvider {
  readonly id: 'razorpay' | 'stripe' | 'fake';
  isEnabled(): boolean;
  ensureCustomer(tenant, billingDetails): Promise<{ customerId }>;
  createCheckout(input: { tenant, planVersion, price, seats, coupon?, successUrl, cancelUrl })
    : Promise<{ url: string; sessionId: string }>;               // hosted page only (SAQ-A)
  changeSubscription(sub, { planVersion?, price?, seats?, prorate: boolean }): Promise<ProviderSubscription>;
  cancel(sub, { atPeriodEnd: true }): Promise<ProviderSubscription>;
  reactivate(sub): Promise<ProviderSubscription>;
  portalUrl(sub, returnUrl): Promise<string | null>;            // Stripe portal; Razorpay: null (we render our own)
  chargeOneTime(tenant, { amountMinor, currency, description }): Promise<{ url: string }>; // add-ons
  verifyWebhook(rawBody: Buffer, headers): ProviderEvent;        // throws on bad signature
  normalize(event): NormalizedBillingEvent;                      // activated | renewed | payment_failed | cancelled | refunded | ...
  fetchSubscription(providerSubscriptionId): Promise<ProviderSubscription>; // reconciliation
}
```

Selection: INR / billing country IN → Razorpay; everything else → Stripe; each can be disabled by
env (`RAZORPAY_ENABLED`, `STRIPE_ENABLED`). Implemented with plain `fetch` against the REST APIs
(no SDK lock-in) and the providers' documented HMAC-SHA256 signature schemes. A `fake` provider
backs local dev and tests.

### 3.2 Webhooks

`POST /billing/webhooks/:provider` (public, raw body) → verify signature → insert
`BillingWebhookEvent (provider, eventId UNIQUE, type, receivedAt, payloadHash, status)` → enqueue
`billing-webhook` job (BullMQ, 5 attempts, exponential) → handler applies the normalized event
under a per-subscription advisory lock, comparing the event's own timestamp with
`Subscription.providerUpdatedAt` so an older event never overwrites a newer state. Duplicates are
acknowledged and skipped. Dead-lettered after the last attempt (Phase 4 mechanism); super admin
replay re-enqueues the stored event. Payloads are stored with card/PII fields stripped.

Nightly `billing-reconcile` fetches each provider subscription and fixes or flags drift
(`BillingDrift` row, visible to super admins).

### 3.3 Lifecycle

```
TRIALING ──checkout ok──▶ ACTIVE ──payment failed──▶ PAST_DUE ──grace (7d)──▶ read-only
   │                        │  ▲                         │                          │
   │ trial ends, no pay     │  └──────payment ok─────────┘◀─────────payment ok──────┘
   ▼                        └─cancel at period end─▶ CANCELED (at period end) ─▶ read-only
read-only ──+30d──▶ SUSPENDED ──+90d──▶ deletion scheduled (warning emails) ──▶ hard delete
```

Trial reminders on days 7, 11, 13; all windows configurable in `BILLING_*` env. Upgrades are
immediate with provider proration (Stripe `proration_behavior=create_prorations`; Razorpay
`schedule_change_at=now`, which Razorpay prorates by charging the difference on the next cycle —
documented). Downgrades are scheduled at period end after a pre-check that lists everything over
the new limits. Seats: adding prorates on Stripe; on Razorpay it takes effect at the next cycle
(documented). Cancel at period end with an exit survey; reactivate before the end.

### 3.4 Invoices (India GST)

`InvoiceNumberSequence (financialYear, prefix, next)` → `TF/26-27/000123` (GST rule 46 caps the number at 16 characters, so the year is printed short), gap-free, allocated
inside the invoice transaction. Seller details (legal name, address, GSTIN, state code, SAC,
LUT reference) come from `BILLING_SELLER_*` env. Tax:

| Customer | Tax |
|---|---|
| India, same state as seller | CGST 9 % + SGST 9 % |
| India, other state | IGST 18 % |
| Outside India (export of services) | 0 % "zero-rated under LUT {ref}" |
| US / international on Stripe | no GST; Stripe Tax off by default |

All amounts integer minor units; tax computed per line and rounded half-up to the paisa, totals
re-summed (tested). PDF via the Chromium renderer, stored in S3, emailed, downloadable.

---

## 4. Modules 3–8 (summary — detail lands in each verification section)

| # | Module | Main deliverables |
|---|---|---|
| 3 | Onboarding | Disposable-domain check, slug + wildcard subdomain routing (path fallback `/w/{slug}` locally), country presets, onboarding wizard, sample data load/remove, getting-started checklist, migration presets (Zoho Recruit, Ceipal, Manatal, JobDiva, Bullhorn, generic Excel), assisted-migration ticket, tours, help/support widget |
| 4 | Account security & compliance | TOTP 2FA + recovery codes + remember device, enforce per tenant; sessions list/revoke; password policy + HIBP k-anonymity; IP allowlist; SSO interface + settings (SAML/OIDC implementation deferred, documented); tenant export zip, candidate export/erase, retention policies, workspace deletion with cooling period and certificate; audit retention/export; `SECURITY.md` + `/security` page |
| 5 | Super admin | SaaS metrics (MRR movements, NRR, churn, ARPA, conversion, AI cost vs revenue) from one definitions file + monthly rollups; tenant directory + detail + actions; health score; feature flags (global/plan/tenant/% rollout); Bull Board; dead letters; webhook log + replay; deliverability; maintenance mode; announcements; platform audit log; super admin 2FA, separate login, IP allowlist |
| 6 | Production infrastructure | Dockerfiles (web, api, worker), Terraform for AWS (ECS Fargate *and* single-EC2 profile), VPS Compose + Caddy, environments, secrets, GitHub Actions CI/CD, backups + restore drill script, observability (JSON logs, Sentry, OTel, alerts, uptime, status page), SES deliverability, edge + API rate limits, Turnstile, k6 scenario |
| 7 | Marketing & legal | `apps/marketing` (Next.js static export): home, features, pricing from the public plan API, comparisons, switch-from pages, demo form → lead, blog/changelog (MDX), legal MDX templates marked for review, consent banner, analytics, sitemap/robots/OG/structured data |
| 8 | Support & launch | Help center (25 MDX articles), "Report a problem" → tickets, transactional email set, `LAUNCH-CHECKLIST.md` |

---

## 5. Schema changes (one migration per module)

| Module | Change |
|---|---|
| 0 | none (roles live in `docker/initdb` + `prisma/setup-roles.ts`; policies in `rls.sql`) |
| 1 | `PlanVersion`, `Subscription.planVersionId`, `TenantEntitlementOverride`, `AddOnPack`, `TenantAddOn`, `UsageEvent`, `UsageMonthly`, `UsageAlert` |
| 2 | `BillingDetails`, `Coupon`, `CouponRedemption`, `BillingWebhookEvent`, `BillingDrift`, `InvoiceNumberSequence`, `Invoice` GST columns, `CancellationFeedback`, `Subscription` provider timestamps / pending change |
| 3 | `Tenant.onboarding` JSON, `Tenant.sampleDataLoadedAt`, `SampleRecord` (to remove sample data exactly), `SupportTicket` |
| 4 | `UserTwoFactor`, `TrustedDevice`, `Session` metadata on `RefreshToken`, `TenantSecurityPolicy` (2FA enforce, IP allowlist, password policy, SSO config), `DataExportJob`, `ErasureRecord`, `TenantDeletionRequest`, `DeletionCertificate` (platform) |
| 5 | `FeatureFlag`, `FeatureFlagRule`, `Announcement`, `PlatformAuditLog`, `SaasMetricMonthly`, `TenantHealth`, `Lead`, `MaintenanceWindow` |

New tenant tables go into `TENANT_MODELS` and `rls.sql`; platform tables into `PLATFORM_MODELS`;
`db:check-rls` enforces it.

---

## 6. Deployment architecture

```
                         Cloudflare / Route 53  (*.talentflow.app, talentflow.app)
                                         │
                        ┌────────────────┼──────────────────────┐
                        ▼                ▼                      ▼
                 talentflow.app   app.talentflow.app     {slug}.talentflow.app
                 (marketing,       (app + API via         (same web app; slug →
                  static, CDN)      /api/* path)           tenant in middleware)
                        │                │
                   CloudFront ──▶ ALB (ACM wildcard cert) ── WAF rate rules
                                         │
              ┌──────────────────────────┼───────────────────────────┐
              ▼                          ▼                           ▼
       ECS service: web           ECS service: api             ECS service: worker
       (Next.js standalone)       (NestJS, no queues)          (same image, WORKER=1:
        2 tasks, rolling           2 tasks, rolling              BullMQ, schedulers,
                                                                 Chromium PDF)
              └──────────────┬───────────┴───────────┬───────────────┘
                             ▼                       ▼
                RDS PostgreSQL 16 + pgvector   ElastiCache Redis 7       S3 (files, exports,
                (Multi-AZ prod, PITR 30 d,     (BullMQ, cache,           invoices; versioned,
                 roles: migrator/app/system)    rate limits)              lifecycle rules)
                             │
              SES (transactional + bulk configuration sets) · Secrets Manager · CloudWatch
              Sentry · OTel collector · uptime checks · status page
```

Cheapest start: **single VPS** (4 vCPU / 8 GB) running Docker Compose with Caddy (auto-HTTPS,
wildcard via DNS-01), Postgres, Redis, MinIO or S3, web, api, worker — then move to the AWS
layout without code changes (same images, same env contract). Region `ap-south-1`; a US region
is a second stack with its own database (data residency) and a region field on `Tenant`.

## 7. Environments & secrets

| | local | staging | production |
|---|---|---|---|
| Deploy | `docker compose` + `pnpm dev` | auto from `main` | tags `v*` + manual approval |
| Database | Docker Postgres | own RDS / VPS DB | own RDS (Multi-AZ) |
| Providers | `fake`, Razorpay/Stripe test keys optional | test mode | live mode |
| Email | Mailpit | SES sandbox / test domain | SES production |
| Secrets | `.env` (git-ignored) | Secrets Manager / SSM (or Docker secrets) | Secrets Manager / SSM |

Secrets are read from env at boot (validated by the Zod config schema), never baked into images,
never logged (the logger redacts `authorization`, `cookie`, `*secret*`, `*password*`, `*token*`,
card-like numbers). Rotation: every secret is read per boot, so rotation is "update the secret,
roll the service"; webhook secrets accept a comma-separated list so old and new overlap.

## 8. Order of work

0 → 1 → 2 → 3 → 4 → 5 → 6 → 7 → 8, one commit per module (`Phase 5 / Module N: …`), each with
API e2e (cross-tenant 404, `_own` where relevant), a Playwright happy path, a verification
section and ROADMAP ticks. `pnpm build` and `pnpm test:e2e` are never run concurrently.
