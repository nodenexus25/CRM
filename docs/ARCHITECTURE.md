# TalentFlow — Architecture

> Multi-tenant SaaS ATS + Recruitment CRM for staffing agencies and recruiting firms.
> Competitors: Ceipal, Zoho Recruit, Manatal, JobDiva.
> Product name is configurable via `NEXT_PUBLIC_APP_NAME` / `APP_NAME`.

---

## 1. System Overview

```
                          ┌──────────────────────────────────────────┐
                          │              Clients                     │
                          │  Next.js 15 web app (apps/web :3000)     │
                          │  Marketing site + Tenant workspace       │
                          └────────────────┬─────────────────────────┘
                                           │ HTTPS / REST + httpOnly cookies
                                           ▼
                          ┌──────────────────────────────────────────┐
                          │           NestJS API (apps/api :4000)    │
                          │  /api/v1/*   Swagger at /api/docs        │
                          │  Guards: Throttle→Jwt→Tenant→Csrf→Perms │
                          └───┬───────────┬───────────┬──────────────┘
                              │           │           │
                  ┌───────────▼──┐  ┌─────▼─────┐  ┌──▼────────────┐
                  │ PostgreSQL   │  │  Redis    │  │ MinIO / S3    │
                  │ + pgvector   │  │ + BullMQ  │  │ files         │
                  │ (Prisma)     │  │ cache/q   │  │               │
                  └──────────────┘  └───────────┘  └───────────────┘
                              │
                    ┌─────────▼─────────┐
                    │ Mailpit (SMTP)    │  dev only
                    │ Nodemailer        │
                    └───────────────────┘
```

---

## 2. Stack

| Layer | Technology | Notes |
|---|---|---|
| Monorepo | Turborepo + pnpm workspaces | Remote-cache ready |
| Web | Next.js 15 (App Router), React 19, TypeScript | Server Components where possible, RSC + Route Handlers as BFF proxy |
| Styling | Tailwind CSS v4, shadcn/ui (Radix primitives) | CSS custom-property design tokens |
| Data fetching | TanStack Query v5 + typed fetch client | Optimistic updates |
| Forms | React Hook Form + Zod (schemas from `packages/types`) | Single source of truth |
| Charts | Recharts | Phase 4 |
| API | NestJS 11, TypeScript, REST | Swagger/OpenAPI at `/api/docs` |
| ORM | Prisma 6 | Client extensions for tenancy |
| DB | PostgreSQL 16 + pgvector | FTS now, OpenSearch later behind a search adapter |
| Queue | Redis 7 + BullMQ | `email`, `email-outbound`, `resume-parse`, `import`, `bulk` |
| Cache | Redis (`ioredis`) | sessions, rate limits, aggregates |
| Objects | S3-compatible (MinIO local) | presigned upload/download |
| Auth | JWT access (15m) + refresh (30d) in httpOnly cookies | argon2id hashing, refresh-token rotation w/ reuse detection |
| Email | Nodemailer + SMTP (Mailpit) | Handlebars templates |
| Validation | Zod (API boundary) + class-validator at controller edges where native | DTO ↔ Zod parity tests |
| Testing | Jest (unit), Supertest (e2e), Playwright (critical flows) | |
| Logging | pino + nestjs-pino | request-id correlation |

---

## 3. Monorepo Layout

```
talentflow/
├── apps/
│   ├── api/                    # NestJS REST API
│   │   ├── prisma/
│   │   │   ├── schema.prisma
│   │   │   ├── migrations/
│   │   │   ├── rls.sql          # Row Level Security policies (layer 3)
│   │   │   ├── apply-rls.ts     # applies + verifies rls.sql
│   │   │   ├── seed.ts          # demo workspace
│   │   │   └── seed-load.ts     # 100k-candidate load seed (pnpm db:seed:load)
│   │   ├── src/
│   │   │   ├── main.ts
│   │   │   ├── app.module.ts
│   │   │   ├── common/          # cross-cutting
│   │   │   │   ├── audit/
│   │   │   │   ├── decorators/  # @CurrentUser, @Tenant, @RequirePermissions, @Public
│   │   │   │   ├── filters/     # all-exceptions.filter
│   │   │   │   ├── guards/      # jwt, tenant, permissions
│   │   │   │   ├── interceptors/# audit, transform, tenant-context
│   │   │   │   ├── middleware/  # request-context (AsyncLocalStorage)
│   │   │   │   └── pagination/
│   │   │   ├── config/          # typed configuration + zod validation
│   │   │   ├── infra/           # prisma, redis, storage, queue, mail
│   │   │   └── modules/         # feature modules
│   │   │       ├── auth/                # login, refresh, verify, reset, session
│   │   │       ├── tenant/              # workspace settings
│   │   │       ├── users/  teams/  rbac/
│   │   │       ├── pipeline/            # tenant + per-job stages, rejection reasons
│   │   │       ├── jobs/                # list, CRUD, clone, recruiters, stats, board
│   │   │       ├── applications/        # add, move, reject, withdraw, history
│   │   │       ├── candidates/          # list + advanced filters + boolean FTS, dedupe/merge
│   │   │       ├── candidate-lists/     # hotlists / talent pools
│   │   │       ├── resumes/             # upload → queue → parse → review
│   │   │       ├── bulk-operations/     # queued bulk actions
│   │   │       ├── imports/             # CSV/Excel import + templates
│   │   │       ├── saved-views/         # per-entity saved filter views
│   │   │       ├── clients/             # clients + nested contacts (Phase 3)
│   │   │       ├── submissions/         # candidate → client submissions, feedback (Phase 3)
│   │   │       ├── interviews/          # scheduling, panel, scorecards, calendar (Phase 3)
│   │   │       ├── offers/  placements/ # offer lifecycle, placement + margin (Phase 3)
│   │   │       ├── activities/          # polymorphic activity feed (log / correct / delete)
│   │   │       ├── tasks/               # tasks, reminders, My Day read model (Phase 3)
│   │   │       ├── notes/               # author-owned, pinnable notes (Phase 3)
│   │   │       ├── email/               # templates, merge renderer, send + message log (Phase 3)
│   │   │       ├── notifications/
│   │   │       ├── search/              # grouped global search (SearchAdapter)
│   │   │       └── health/
│   │   └── test/
│   ├── extension/              # Chrome MV3 sourcing extension over the public API (Phase 6 / Module 7)
│   ├── marketing/              # talentflow.app: Next.js static export (Phase 5 / Module 7)
│   │   ├── content/             # MDX: blog, changelog, legal templates; plans.snapshot.json
│   │   ├── src/app/             # home, features, pricing, compare, switch, demo, blog, legal, sitemap
│   │   └── e2e/                 # Playwright against the built export
│   └── web/                    # Next.js 15
│       ├── src/
│       │   ├── app/
│       │   │   ├── (marketing)/ # public landing + pricing (Phase 5)
│       │   │   ├── (auth)/      # login, signup, forgot, reset, verify
│       │   │   └── (app)/       # authenticated workspace shell
│       │   ├── components/
│       │   │   ├── ui/          # shadcn primitives
│       │   │   ├── layout/      # sidebar, topbar, command-palette
│       │   │   └── *.tsx        # flat feature components
│       │   ├── hooks/
│       │   ├── lib/             # api client, auth, utils
│       │   └── providers/       # query, theme, toast
│       └── e2e/
├── packages/
│   ├── types/                  # shared Zod schemas + inferred TS types + enums
│   ├── ui/                     # shared presentational components (token-driven)
│   ├── help/                   # help-centre catalogue + MDX articles, shared by web and marketing (Phase 5 / Module 8)
│   └── config/                 # eslint-config, tsconfig, tailwind preset
├── docker-compose.yml
├── turbo.json
├── pnpm-workspace.yaml
└── docs/
```

---

## 4. Multi-Tenancy

### 4.1 Model: shared database, shared schema, `tenant_id` discriminator

Every tenant-owned table carries `tenantId String` with an index. Global (platform) tables
(`Plan`, `Tenant`, `PlatformAuditLog`) are the only exceptions.

### 4.2 Enforcement — three layers

**Layer 1 — Request context.** `RequestContextMiddleware` opens an `AsyncLocalStorage`
store per request holding `{ requestId, tenantId, userId, permissions, ip, userAgent }`.

**Layer 2 — Prisma client extension.** A `$extends({ query: { $allOperations } })`
wrapper (`tenancy.extension.ts`):
- injects `tenantId` into `where` for `findMany/findFirst/findUnique/count/aggregate/update*/delete*`
- injects `tenantId` into `data` for `create/createMany`
- **throws** `TenantIsolationError` if a tenant-scoped model is queried with no tenant in
  context (unless the caller explicitly opts out via `prisma.asSystem()` for platform jobs).

```ts
// apps/api/src/infra/prisma/tenant.extension.ts  (shape)
prisma.$extends({
  query: {
    $allModels: {
      async $allOperations({ model, operation, args, query }) {
        if (!TENANT_MODELS.has(model)) return query(args);
        const ctx = requestContext.get();
        if (ctx?.bypassTenant) return query(args);
        if (!ctx?.tenantId) throw new TenantIsolationError(model, operation);
        args.where = { ...args.where, tenantId: ctx.tenantId };
        return query(args);
      },
    },
  },
});
```

**Layer 3 — Postgres Row Level Security (binding since Phase 5).** `prisma/rls.sql` enables
RLS on every tenant-owned table with two policies:

- `tenant_isolation` (all roles): `"tenantId" IS NOT NULL AND "tenantId" = current_setting('app.tenant_id', true)`.
  It fails closed: with `app.tenant_id` unset, the setting is `NULL` and no row matches.
- `system_access` (only `talentflow_system`): `USING (true)`, for audited `asSystem()` work.

The API connects with three roles (docs/SECURITY.md §Database roles):

| Role | Env | Used by | Bound by RLS |
|---|---|---|---|
| `talentflow_migrator` | `DATABASE_MIGRATION_URL` | migrations, `rls.sql`, seed, test fixtures | no (owner) |
| `talentflow_app` | `DATABASE_URL` | every request and job | **yes**: DML only, owns nothing, no BYPASSRLS |
| `talentflow_system` | `DATABASE_SYSTEM_URL` | `prisma.asSystem()` only | by `system_access` (sees all), writes logged by Postgres |

`PrismaService` holds two pools. `client` and `raw` are getters: inside `asSystem()` they
return the system pool, everywhere else the app pool. On the app pool the tenancy extension
(top-level `query.$allOperations`) sends every statement made in a tenant context outside a
transaction as a two-statement batch `[SELECT set_config('app.tenant_id', $1, true), <statement>]`.
This covers model calls, raw SQL and platform models whose `include` reaches tenant tables.
`$transaction` is wrapped so interactive transactions set the GUC as their first statement
and batches get it prepended. Statements already inside a transaction are detected through
Prisma's `__internalParams.transaction` and pass straight through (pinned by
`test/database-roles.e2e-spec.ts`). `set_config(..., true)` is transaction-local, so the tenant
never leaks onto a pooled connection.

Measured cost (`pnpm --filter @talentflow/api db:rls-overhead`, local Docker on Windows): about
4.3 ms p50 per standalone statement (BEGIN, set_config, query and COMMIT round trips), and nothing
inside a transaction. On a same-AZ production database the round trip is about 0.3 ms, so this is about 1 ms.

`pnpm db:check-rls` (also in CI) fails when:
- a model in `TENANT_MODELS` is missing from `rls.sql`;
- a table with `tenantId` is unclassified;
- a policy is missing;
- the runtime role owns anything or can bypass RLS;
- a raw count without `app.tenant_id` returns rows.

### 4.3 Tenant resolution
1. Authenticated `user.tenantId` (default).
2. Super Admin may pass `X-Tenant-Id` header to scope a request to another tenant
   (audited as `impersonation`).
3. Slug resolution for public careers pages (`/public/careers/:slug`, `/public/feeds/:slug/*`; shipped in Phase 6 / Module 3): the workspace is found by slug, then everything runs in `runInTenant`.

---

## 5. Data Model

### 5.1 Model map

```
Platform
  Plan 1─* Subscription *─1 Tenant
  Tenant 1─* Invoice
  Tenant 1─* TenantSettings (1:1 row)  : logo, brandColor, timezone, currency, dateFormat, slug

Identity & Access
  Tenant 1─* User *─* Role *─* Permission
  Tenant 1─* Team 1─* TeamMember *─1 User
  User 1─* RefreshToken / AuthToken (reset, verify, invite)

CRM
  Tenant 1─* Client 1─* ClientContact
  Client 1─* Job

ATS
  Job 1─* JobPipelineStage          (tenant default when jobId = null, else a full per-job copy)
  Job 1─* JobAssignment *─1 User
  Job *─* Skill (JobSkill)          Skill.aliases[] feeds the parser + boolean search
  Candidate 1─* CandidateResume / CandidateExperience / CandidateEducation
  Candidate 1─* CandidateEmail / CandidatePhone / CandidateCertification / CandidateLanguage
  Candidate *─* Skill (CandidateSkill)
  Candidate *─* CandidateList (CandidateListMember)   # hotlists / talent pools
  Candidate.dedupeKey + email/phone/linkedin normalised columns  → duplicate scan + merge
  Candidate 1─* Application *─1 Job
  Application 1─* StageHistory      (stageEnteredAt + JobPipelineStage.slaDays → SLA)
  Application 1─* Interview
  Application 1─* Offer 1─1 Placement
  RejectionReason (tenant catalogue), TenantSequence (per-entity code counters)

Engagement
  Activity (polymorphic: candidate|client|job|contact|application)
  Task, Note, Attachment, Tag + TagLink (polymorphic)
  EmailTemplate, EmailMessage (threaded, linked to activity)
  Notification (per user)

Extensibility
  CustomField (entity: candidate|job|client) 1─* CustomFieldValue (recordId)
  SavedSearch (entity + filter JSON, per user or shared)
  ImportJob (CSV/Excel import with mapping + error report) + ImportTemplate (reusable mapping)
  BulkOperation (queued bulk action with progress + result summary)

Governance
  AuditLog (actor, action, entity, entityId, before/after diff, ip)
```

### 5.2 Conventions (applied to every tenant-owned table)
- `id String @id @default(cuid())`
- `tenantId String` + `@@index([tenantId])`; composite indexes on hot paths
- `createdAt`, `updatedAt`, `deletedAt DateTime?` (soft delete)
- `createdById`, `updatedById String?`
- `@@unique` constraints always compound with `tenantId` (never globally unique on user data)
- Selective `@@index([tenantId, deletedAt])` to keep list queries fast

### 5.3 Enums (abridged — 42 total)
`TenantStatus`, `UserStatus`, `RoleKey` (SUPER_ADMIN | TENANT_ADMIN | RECRUITER_MANAGER |
RECRUITER | ACCOUNT_MANAGER | VIEWER), `JobStatus`, `JobType` (FULL_TIME | CONTRACT | C2C | W2 |
PART_TIME), `RemoteType`, `ClientStatus`, `ApplicationStage`, `ApplicationStatus`,
`InterviewType`, `OfferStatus`, `PlacementStatus`, `ActivityType`, `TaskStatus`, `Priority`,
`CustomFieldType`, `ImportEntityType`, `ImportStatus`, `InvoiceStatus`, `SubscriptionStatus`.

Phase 2 added `StageCategory` (INTAKE | ACTIVE | HIRED | REJECTED | WITHDRAWN), `SkillProficiency`,
`ResumeParseStatus` (incl. `NEEDS_OCR`), `CandidateSource`, `WorkAuthorization`,
`ExperienceLevel`, `Availability`, `BulkOperationType`, `BulkOperationStatus`. Every enum is kept
in lockstep with `packages/types` by `apps/api/test/enum-parity.e2e-spec.ts`.

---

## 6. RBAC

Permissions are strings `resource:action` (e.g. `candidate:create`, `job:read_all`,
`placement:read_own`, `settings:manage`, `billing:manage`); the catalogue holds **101**
permissions. A tenant can clone-and-customise the built-in role templates; `Role.permissions` are
join rows, so overrides are per tenant.

Guard pipeline: `Throttle → JwtAuthGuard → TenantGuard → CsrfGuard → PermissionsGuard`.
`@RequirePermissions('candidate:update')` on a handler; `PermissionsGuard` reads the resolved
permission set cached in Redis (key `perm:{tenantId}:{userId}`, 60s TTL, invalidated on role change).

Record-level scoping (`_all` vs `_own`) is applied in services via a
`scopeFilter(user, 'candidate')` helper so a `Recruiter` only sees records they own or are
assigned to, while `Recruiter Manager` sees the whole tenant.

Some rules a route guard cannot express are re-checked in the service:

- **`task:assign`** — `PATCH /tasks/:id` needs `task:update`, but *changing* `assigneeId` also
  needs `task:assign` (`ACCOUNT_MANAGER` can edit its tasks but not hand them off).
- **Note authorship** — `note:update` means "edit your own notes". Editing someone else's note
  additionally needs the moderator-tier `note:delete` (Tenant Admin / Recruiter Manager). The
  override grant is deliberately one the route does *not* already require, or the author check
  could never fail.
- **`placement:view_margin`** — margin fields are stripped from placement responses unless the
  caller holds it.

---

## 6a. API surface (Phase 3 additions)

**196 endpoints across 29 controllers** (Phase 2: 146 / 20). All follow the conventions in §6
and §8: `@RequirePermissions`, Zod schemas from `packages/types`, the `{ data }` envelope and
the audit interceptor.

| Controller | Endpoints | Permissions | Highlights |
|---|---|---|---|
| `clients` | 8 | `client:*`, `contact:read_*` | list (status/industry/owner/q), stats, CRUD, contacts list + create; delete blocked while open jobs exist (409) |
| `client-contacts` | 2 | `contact:update` / `delete` | `PATCH /contacts/:id` (`isPrimary` demotes siblings), `DELETE` blocked while an open job references the contact |
| `submissions` | 5 | `submission:send`, `application:*` | `GET /submissions`, `POST /applications/:id/submit` (hide-contact resume), status transitions, client feedback, detail |
| `interviews` | 7 | `interview:*` | list, schedule, detail, reschedule (`RESCHEDULED` on start change), cancel, feedback 1–5, calendar window |
| `offers` | 5 | `offer:*` | list, create, edit/status (`sentAt` / `respondedAt`), accept → `Placement`, delete |
| `placements` | 4 | `placement:*` | list (`_all`/`_own`), stats (needs `view_margin`), edit (margin recomputed), delete |
| `activities` | 4 | `activity:*` | list (type, `from`/`to`, `mine`), log, **correct** (`PATCH`, link immutable), delete |
| `tasks` | 6 | `task:*` | list (status/priority/`assigneeId=me`/due bounds/`overdue`/`rootOnly`), create, edit, complete (idempotent), delete, `GET /tasks/my-day` |
| `notes` | 4 | `note:*` | list (pinned first), create, edit (author or moderator), delete |
| `email` | 8 | `email:*` | template CRUD (system templates deactivatable, not deletable; key unique incl. soft-deleted), `POST /email/preview`, `POST /email/send`, message log + detail |

**My Day** (`GET /tasks/my-day`) is a read model, not a table: the caller's unfinished tasks due
in the current **UTC** day, their overdue backlog (top 20), today's interviews they sit on, and
counts (`open`, `inProgress`, `dueToday`, `overdue`, `completedToday`).

---

## 6b. Reporting layer (Phase 4)

**268 endpoints across 43 controllers** after Phase 4 (Phase 3: 196 / 29).

| Area | Controllers | Notes |
|---|---|---|
| Revenue & BD | `deals` (6), `exchange-rates` (3), placement commission splits, email tracking (`t`: pixel, click, unsubscribe; opt-outs) | Amounts are stored per record currency; reports convert with the month's rate (latest earlier month, else 1.0) |
| Metrics | `metrics` (5): catalogue, query, records (drill-down), rollup coverage, backfill | One catalogue in `packages/types/src/metrics.ts` drives every number; see [`METRICS.md`](./METRICS.md) |
| Dashboards | `dashboards` (9) | Four system dashboards plus custom ones on a 12-column grid; publish to roles/teams |
| Reports | `reports` (3), `report-builder` + `saved-reports` (13) | 15 standard reports over the metrics layer; a whitelisted custom builder |
| Goals | `goals` (8) | Pace against a linear expected-to-date; hourly at-risk / period-end notifier |
| Delivery | `exports` (5), `report-schedules` (9) | Background exports and emailed schedules |

**Metrics layer.** `MetricsService.evaluate()` answers any set of catalogue metrics for a
range, comparison, grouping and scope. Additive metrics read daily rollups
(`metric_rollups`, built by the `metrics` queue: nightly trailing-90-day refresh plus on-demand
backfills); the rest are computed live from fact SQL. Results are cached in Redis under a
per-tenant version key (`metrics:ver:{tenantId}`) that every relevant write bumps. Scope
(`own` / `team` / `tenant`) is resolved from `report:view_*` permissions at query time, never
stored.

**Custom report builder** (`modules/report-builder`). A definition (entity, columns, filters,
grouping, measures, sort) is validated against `BUILDER_CATALOGUE`; the compiler
(`compile.ts`) emits SQL whose identifiers come only from the registry (`registry.ts`) and
whose values are always bound. Every base table and join carries a `"tenantId"` predicate,
soft-deleted rows are excluded, and the runner's scope is applied as
`attribution = ANY(scopeUserIds)` (plus the owner column for `_own` record permissions).
Sensitive fields (`revenue`, `pii`) need `report:revenue` / `candidate:view_pii` or the run is
refused with 403. Runs execute in a transaction with `statement_timeout` (15 s on screen, longer
for exports) and `app.tenant_id` set; screens return up to 1 000 rows, direct downloads 5 000,
background exports 50 000.

**Exports & schedules** (`modules/report-delivery`). Workers never act with more access than
a person: `ActAsService` loads the user (must be active), resolves their permissions **at run
time** through `RbacService`, and runs the work inside a request context built exactly like an
HTTP request's. Background exports run as the requester (queue `exports`), store the file in
MinIO for 7 days (hourly sweep deletes expired files) and notify per the `export_ready`
preference; downloads are 5-minute signed links. Schedules (queue `reports`, 5-minute sweep)
run as their **owner**, claim each due slot with a conditional update on `nextRunAt` before
sending, compute the next slot on the schedule's own wall clock (`nextScheduleRun`, DST-safe),
send one email per recipient with the file attached (linked above 8 MB), honour the
`report_delivery` preference for workspace users, skip empty reports when asked, and pause
themselves when the owner is deactivated. Recipients outside the workspace need
`report:schedule_external` and are written to the audit log.

External recipients get the file and **no link into the app**, by design: they have no account,
so an "Open in TalentFlow" button would only reach a login page and would expose the app's URL
and report paths to people outside the workspace. Their email instead ends with "Generated by
TalentFlow for {workspace}. Sent on behalf of {owner}", so a client can tell who sent it and
whom to ask to stop it. Above 8 MB they get a 7-day signed storage link to the file, not an app
link. Schedules need a saved report: an unsaved builder draft has no stored definition to
re-run, so the API refuses `source: 'builder'` with "Save the report first" and the builder's
Schedule button says the same.

**Failed jobs.** Every BullMQ worker forwards `error` and `failed` to `WorkerFailureService`.
Retries are logged as warnings and the final attempt as an error, with queue, job id, job name,
tenant id and attempt count only (never the payload; error text is redacted for emails, phone
numbers and credentials). The final failure is written to `dead_letter_jobs`, a platform model
that super admins read and resolve at **Platform → Failed jobs** (`/admin/failed-jobs`,
`GET /admin/dead-letters`, behind `SuperAdminGuard`).

`PrismaService.asSystem()` awaits its work inside the system scope (a bare Prisma query is a
lazy thenable; returning it unawaited ran it after the scope closed). Workers, which have no
ambient request context, rely on this.

---

## 7. Auth Flows

| Flow | Endpoint | Notes |
|---|---|---|
| Signup (creates tenant + admin) | `POST /auth/signup` | creates `Tenant` + default roles + pipeline stages + admin user; sends verification mail |
| Login | `POST /auth/login` | sets `tf_at` (15m) + `tf_rt` (30d) httpOnly cookies; returns user + permissions |
| Refresh | `POST /auth/refresh` | rotation + reuse detection (revokes family on replay) |
| Logout | `POST /auth/logout` | revokes refresh token, clears cookies |
| Verify email | `POST /auth/verify-email` + `GET /auth/verify-email?token=` | 24h single-use token |
| Forgot / reset password | `POST /auth/forgot-password`, `POST /auth/reset-password` | 1h single-use token, argon2id rehash, revokes all sessions |
| Me | `GET /auth/me` | user + tenant + permissions |

Cookies: `httpOnly`, `secure` in prod, `sameSite=lax`, `path=/`. CSRF: double-submit token
for state-changing routes (`tf_csrf` cookie echoed in `X-CSRF-Token`).

---

## 8. Cross-cutting Concerns

- **Validation** — global `ZodValidationPipe`; every DTO is a Zod schema from `packages/types`.
- **Errors** — `AllExceptionsFilter` maps Prisma/Zod/domain errors to a stable
  `{ statusCode, code, message, details, requestId }` envelope; no stack traces in prod.
- **Audit** — `AuditInterceptor` + explicit `AuditService.record()` for sensitive reads.
  Writes actor, tenant, action, entity, entityId, `before`/`after` diff, IP, UA.
- **Rate limiting** — `@nestjs/throttler` backed by Redis; stricter bucket on `/auth/*`.
- **Security headers** — Helmet; CORS allow-list from `WEB_ORIGIN`.
- **Search** — `SearchService` adapter interface (`search/search.adapter.ts`); the Postgres adapter
  combines a trigger-maintained `searchVector` (GIN, `websearch_to_tsquery` / `ts_rank`) with
  `pg_trgm` `ILIKE` for fuzzy matches, grouped per entity and filtered by the caller's read
  permissions. `OpenSearchAdapter` is the later swap-in. No caller touches SQL directly.
- **Files** — `StorageService` writes to S3/MinIO; DB stores only keys + metadata.
  Presigned PUT for direct browser upload, presigned GET for viewer.
- **Queues** — `email`, `email-outbound`, `resume-parse`, `import`, `bulk` queues with
  retry/backoff and a DLQ.
- **Tenant-composed email** — `POST /email/send` renders merge fields server-side, stores an
  `EmailMessage` (`QUEUED`) plus an `EMAIL` `Activity` on the linked record, and hands delivery
  to the `email-outbound` worker. Merge keys are a whitelist (`MERGE_FIELD_GROUPS` in
  `packages/types/src/email.ts`): any other `{{key}}` renders empty and is never read, even if
  the caller supplies it in `mergeData`. The worker is retry-safe — only the SMTP hand-off can
  fail a job, an already-`SENT` message is skipped, and a failure to record the outcome is logged
  rather than thrown, so BullMQ never re-delivers a message that already went out.
- **Observability** — pino JSON logs w/ `requestId`, `/health` (liveness) and `/health/ready`
  (DB + Redis + S3 checks).

---

## 9. Environment

All config is read through `apps/api/src/config/configuration.ts` and validated with Zod at
boot — the process refuses to start on invalid config. See `.env.example` for the full list.
No secret is ever committed; `docker-compose.yml` uses local-only throwaway credentials.

---

## 10. Extension Points (designed now, implemented later)

| Concern | Interface | Phase |
|---|---|---|
| AI providers | `LlmProvider` (Anthropic SDK, OpenAI) + `EmbeddingProvider` (OpenAI, local hashing) behind `AiService` (credits, `ai_requests` log, offline heuristics) — **shipped** | ✅ 6 |
| AI matching | `MatchingService` + `EmbeddingsService` over `pgvector` `candidate_embeddings` (HNSW), explainable `scoreMatch` — **shipped** | ✅ 6 |
| AI writing | `AiWritingService`: job-description drafts (`templateJd` offline) and stored candidate summaries (`ai_summaries`, stale by source hash) — **shipped** | ✅ 6 |
| Job boards | `JobBoardPublisher`: XML feeds (Indeed, LinkedIn, RSS) and API publishers (`HttpJobBoardPublisher` for Naukri / Dice `[ext]`, `FakeJobBoardPublisher` outside production) on the `job-boards` queue — **shipped** | ✅ 6 |
| Public API | `/api/v1/open/*` (`OpenApiController`, `@ApiKeyRoute`): personal API keys authenticated in `JwtAuthGuard`, scopes ∩ owner permissions, `ApiQuotaGuard` (per-key rate limit + `apiCallsPerMonth`), public DTO mappers, OpenAPI 3.1 at `/open/openapi.json` — **shipped** | ✅ 6 |
| Webhooks | `WebhookEmitter.emit(tenant, event, data)` (global, called by the owning services after commit) → `webhook_deliveries` → `webhooks` queue (signed POST, SSRF-safe lookup, backoff, auto-disable) — **shipped** | ✅ 6 |
| Resume parsing | `ResumeParser` (LLM impl + regex fallback) — **shipped** | ✅ 2 |
| Payments | `PaymentProvider` (Stripe, Razorpay) | 5 |
| Search | `SearchAdapter` — Postgres adapter **shipped**, OpenSearch later | ✅ 2 / 6 |
| Job boards | `JobBoardPublisher` (LinkedIn, Indeed, Naukri, Dice) | 6 |
| Email sync | `MailboxProvider` (`GoogleMailboxProvider` via Gmail API, `MicrosoftMailboxProvider` via Graph, `FakeMailboxProvider` outside production): per-user OAuth (`mailbox_connections`, sealed tokens), `mailbox-sync` queue sweep every 5 min linking candidate mail to timelines, outbound send through the user's mailbox from `EmailService` — **shipped** | ✅ 3 / 6 |
| Sourcing extension | `apps/extension` (Chrome MV3, esbuild): `capturePageSnapshot` (injected on click) → `parseProfile` (LinkedIn top card, schema.org Person, page text) → `/open/candidates/duplicates`, `/open/candidates`, `/open/jobs`, `/open/applications` with a personal API key — **shipped** | ✅ 6 |
| Portals | Magic-link portals (`PortalAccessService` → `portal_access_tokens`, SHA-256 only): `/public/portal/candidate/*` (applications in plain states, interviews, details, résumé, withdraw) and `/public/portal/client/*` (`clientPortal` plans: submissions, submission PDF, `client_feedback`); web `/portal` and `/careers/<slug>/portal` — **shipped** | ✅ 6 |
| Calendar sync | same `MailboxProvider` (Google Calendar, Outlook Calendar): `CalendarSyncNotifier` on interview create / update / cancel → `mailbox-sync` queue → one event per interviewer connection (`calendar_event_links`) — **shipped** | ✅ 6 |
