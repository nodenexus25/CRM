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
