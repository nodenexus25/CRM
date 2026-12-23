# TalentFlow — Phase 6 Plan (AI & Integrations)

Status: **in progress** · owner: full-stack · depends on: Phase 5 (all nine modules, see
[`PHASE-5-VERIFICATION.md`](./PHASE-5-VERIFICATION.md))

Phase 6 makes TalentFlow reach outside itself: AI that ranks, writes and summarises; a careers
page and job boards that bring candidates in; mailbox and calendar sync; a public API with
webhooks; portals for candidates and clients; and a sourcing extension for the browser.

Legend: `[x]` done · `[~]` in progress · `[ ]` pending · `[ext]` needs an external account,
partner contract or live environment, so it is delivered as code + a fake provider + a runbook
and verified locally (the same rule Phase 5 used for billing).

---

## 0. Principles

- **Every external system sits behind an interface with a fake.** The fake is deterministic,
  offline and used by unit tests, e2e tests and local development. The real implementation
  is selected by configuration. Nothing in CI needs a network call or a secret.
- **AI is optional, metered and explainable.** With `LLM_PROVIDER=regex` (the default) every
  AI feature still works through deterministic heuristics, labelled as such in the UI. Each
  AI call costs credits (`aiCreditsPerMonth`, metered from this phase) and is logged with its
  provider, model, tokens and outcome. Scores always come with reasons.
- **Untrusted text stays data.** Résumés, job descriptions, emails and profile pages go into
  prompts inside delimited blocks, with an instruction that they are data. Model output is
  validated against a schema before anything is stored.
- **Tenancy holds everywhere.** Every new tenant table is in `TENANT_MODELS` and `rls.sql`.
  Public surfaces (careers, feeds, portals, API keys, webhooks, OAuth callbacks) resolve the
  tenant first and then run inside `requestContext.runInTenant`. Any `asSystem` use is
  registered in `SECURITY.md` §3.
- **Secrets at rest are sealed** with `encryptSecret` (AES-256-GCM, `SECURITY_ENCRYPTION_KEY`):
  OAuth tokens and webhook signing secrets. API keys and portal tokens are stored only as hashes.

## 1. Modules

| # | Module | Main deliverables |
|---|---|---|
| 0 | AI foundation | `AiModule`: `LlmProvider` (Anthropic SDK, OpenAI, heuristic), `EmbeddingProvider` (OpenAI, local hashing), credit costs per operation, `ai_requests` log, AI cost in platform metrics, workspace AI settings (on/off, data notice) |
| 1 | Matching & semantic search | Candidate and job embeddings kept current by a queue, HNSW index, backfill; hybrid match score (vector + skills + experience + location + authorisation) with reasons; job → candidates and candidate → jobs; add from matches to the pipeline; semantic mode in candidate search |
| 2 | Generative AI | JD generator (structured sections → job form), candidate summary (cached by source hash, regenerate, shown on the profile), prompt-injection guards, credits |
| 3 | Careers page & job boards | Per-tenant careers site (`/careers/<slug>`), job pages with JSON-LD `JobPosting`, apply form (résumé → candidate + application, consent, Turnstile, honeypot); `JobBoardPublisher`: XML feeds (Indeed, LinkedIn Limited Listings, generic) and API publishers (Naukri, Dice) `[ext]`; postings per job with status |
| 4 | Public REST API & webhooks | API keys (hashed, scoped, expiring), `/api/v1/open/*` resources (candidates, jobs, applications, clients, stages) with cursor pagination, per-key rate limit, `apiCallsPerMonth` metering, OpenAPI document; webhook endpoints, signed deliveries, retries with backoff, delivery log + replay, SSRF guard |
| 5 | Email & calendar sync | OAuth connections (Google, Microsoft) with sealed tokens; `MailSyncProvider` (Gmail, Graph) → inbound messages matched to candidates and contacts, sending through the mailbox; `CalendarProvider` → interviews as events, updates and cancellations, free/busy `[ext]` |
| 6 | Candidate & client portals | Magic-link access (hashed tokens, expiry, revocation); candidate portal: applications, interviews, profile and résumé update, withdraw; client portal (`clientPortal` feature): submissions for their jobs, résumé view, feedback, interview requests |
| 7 | Sourcing extension | `apps/extension` (Chrome MV3): sign in with a personal API key, capture the profile being viewed (LinkedIn and generic pages), review, duplicate check, save as a candidate, add to a job |

## 2. Data (one migration per module)

| Module | Tables / columns |
|---|---|
| 0 | `ai_requests`; `tenants.aiSettings` (JSON) |
| 1 | `candidate_embeddings` gains `contentHash`, `status`; HNSW index on `embedding` (cosine) |
| 2 | `ai_summaries` (entity, contentHash, body, model) |
| 3 | `careers_settings` (per tenant); `jobs.publishOnCareers`, `jobs.slug`; `job_postings` |
| 4 | `api_keys`, `webhook_endpoints`, `webhook_deliveries` |
| 5 | `integration_connections`, `calendar_events`; `email_messages` gains `connectionId`, `externalThreadId` |
| 6 | `portal_access_tokens`, `client_feedback` |

## 3. Plans and limits

No new plan features, so no new plan versions and no grandfathering. Gating uses what the
catalogue already has: `aiCreditsPerMonth` (metered from Module 0), `apiCallsPerMonth`
(0 on Starter → no public API), and `clientPortal` (Pro and Enterprise). Careers page, job
feeds, mailbox sync and the candidate portal are on every plan.

## 4. Configuration

| Variable | Default | Notes |
|---|---|---|
| `LLM_PROVIDER`, `LLM_API_KEY`, `LLM_MODEL`, `LLM_BASE_URL` | `regex` | Existing. `anthropic` uses the official SDK and defaults to `claude-opus-5-5`; `openai` keeps `gpt-4o-mini` |
| `EMBEDDING_PROVIDER`, `EMBEDDING_API_KEY`, `EMBEDDING_MODEL` | `local` | `openai` → `text-embedding-3-small` (1536 dims); `local` is feature hashing, offline |
| `GOOGLE_CLIENT_ID/SECRET`, `MICROSOFT_CLIENT_ID/SECRET`, `INTEGRATIONS_FAKE_ENABLED` | fake on outside production | Module 5 |
| `NAUKRI_*`, `DICE_*` | empty | Module 3, API publishers stay off until set |
| `WEBHOOK_ALLOW_PRIVATE_TARGETS` | `false` | Module 4; tests set it to reach a local receiver |

## 5. Order of work

Modules in order, one commit each (`Phase 6 / Module N: …`), each with its section in
`PHASE-6-VERIFICATION.md` and its ROADMAP tick. Gates for every module: typecheck, lint
(0 errors), unit tests, builds. DB-backed e2e and Playwright tests are written with each
module and run whenever the Docker stack is up.
