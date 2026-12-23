# Phase 6 — Verification

AI and integrations. One section per module, appended as each lands. As in Phase 5, the
DB-backed suites (API e2e, Playwright) are written with each module and run when the Docker
stack is up; each section says which were run.

---

## Gate (2026-12-23)

Branch `phase-6` from `phase-5` @ `d448d48` (Phase 5 closed, see PHASE-5-VERIFICATION.md).

| Gate | Result |
|---|---|
| `pnpm typecheck` | ✅ 7/7 |
| `pnpm lint` | ✅ 0 errors (warnings: types 4, api 468, web 1) |
| `pnpm test` | ✅ api 208/208, help 7/7 |

Inputs read: ROADMAP.md (Phase 6), ARCHITECTURE.md §10 (extension points), the `CandidateEmbedding` model (pgvector `vector(1536)` since Phase 1), the résumé parser's LLM path, the entitlement catalogue (`aiCreditsPerMonth`, `apiCallsPerMonth`, `clientPortal`) and `UsageService`.

Found at the gate: the Phase 2 parser's `anthropic` path could not work. It defaulted to `gpt-4o-mini` and sent `temperature: 0`, which current Claude models reject. Module 0 moves the parser onto the shared provider, which fixes both.

---

## Module 0 — AI foundation (2026-12-23)

### What shipped

- **`AiModule`** (`src/modules/ai`, global):
  - **`LlmProvider`**:
    - `AnthropicLlmProvider` uses the official `@anthropic-ai/sdk`. It sends `output_config.format` (JSON schema) when the caller has one, and `fallbacks: 'default'` (beta `server-side-fallback-2026-07-01`), so the API re-runs a declined request on a fallback model. It sends no sampling parameters. Refusals and truncated answers are treated as unusable;
    - `OpenAiLlmProvider` keeps the chat-completions call;
    - `createLlmProvider` returns `null` without a key, so callers use their heuristic.
  - **`EmbeddingProvider`**: `OpenAiEmbeddingProvider` (`text-embedding-3-small`, 1536 dimensions) and `LocalEmbeddingProvider`, offline feature hashing over words, word pairs and skill names. Aliases are folded through the résumé skill dictionary, so JS and JavaScript land together. Vectors are L2-normalised to fit `vector(1536)`.
  - **`AiService.run`**:
    - checks the workspace switch and the platform switch (`LLM_PROVIDER=none`);
    - checks credits (`aiCreditsPerMonth`, now metered), runs the model, and records the credits idempotently, keyed by the request;
    - otherwise answers from the feature's heuristic for free, with a provenance notice (`credits_exhausted`, `model_failed`);
    - writes one `ai_requests` row per call.
  - **`prompt-safety.ts`**: untrusted text goes into prompts only inside `<document>` blocks, with nested tags and control characters stripped, next to a rule that the content is data, not instructions.
- **Config**:
  - `resolveAiConfig`: defaults depend on the provider (`anthropic` → `claude-opus-5-5` and `https://api.anthropic.com`; `openai` → `gpt-4o-mini`);
  - new `LLM_TIMEOUT_MS` and `EMBEDDING_*` settings;
  - `.env.example` rewritten for both.
- **Résumé parser**: `LlmResumeParser` calls the shared `LlmProvider`, with the résumé in an untrusted block. Regex fallback and `aiParsesPerMonth` metering are unchanged.
- **Data**: `ai_requests` (migration `20261229090000_phase6_ai_foundation`, in `rls.sql` and `TENANT_MODELS`). `settings.aiEnabled` (default on) in the validated workspace settings.
- **API**: `GET /ai/status` (`tenant:read`) and `GET /ai/requests` (`tenant:manage_settings`, feature filter). The switch is `PATCH /workspace {settings: {aiEnabled}}`.
- **Web**:
  - Settings → AI: the workspace switch, the model and embedding provider, credits this month with a meter, the credit cost table, a data notice that changes with the configuration, and the request log with a feature filter;
  - `AiProvenanceBadge`, which later modules show next to every AI answer;
  - a nav entry.
- **Metrics**: platform "AI cost vs revenue" already priced `aiCreditsPerMonth` counters, so it now reflects real AI use without changes.

### Checks

| Check | Result |
|---|---|
| Unit `src/modules/ai/ai.spec.ts`: config defaults; no key → no model; Anthropic request shape (structured output, fallbacks, no `temperature`), refusal and truncation; OpenAI JSON mode; JSON parsing; untrusted blocks; local embeddings (deterministic, unit length, alias folding, relevance order); `AiService.run` (model + credits once, offline for free, credits used up, model failure, local embeddings offline, workspace and platform off) | ✅ 13/13 |
| `tsc` (src + tests), eslint on touched files | ✅ |
| `test/ai.e2e-spec.ts` (offline provider, logged per workspace, admin-only log, the switch, isolation) | ⏳ written, not yet run (Docker not running) |

---

## Module 1 — Matching & semantic search (2026-12-23)

### What shipped

- **Embeddings** (`EmbeddingsService`):
  - candidates and jobs are embedded from a profile document (`candidateDocument` / `jobDocument`) that leaves out names, emails, phone numbers and links;
  - a document whose hash (content + model) is unchanged is not sent again;
  - vectors are upserted into `candidate_embeddings` (new `contentHash`) behind an HNSW cosine index (migration `20261229100000_phase6_matching`);
  - the `matching` queue runs a two-minute sweep. It embeds anything edited (or with a newly parsed résumé) since its last embedding, or embedded with another model, at most 200 records per workspace per pass. Workspaces with AI off are skipped;
  - `POST /matching/backfill` (admins) runs a full pass now.
- **Scoring** (`match-scoring.ts`, pure). A 0–100 score from five named factors, each with a sentence:
  - *profile fit* (cosine similarity, mapped per provider's scale);
  - *skills* (required skills count double; minimum years count when known);
  - *experience* (inside, below or above the job's range);
  - *location* (remote, same city, state, country, willing to relocate);
  - *work authorisation* (a stated list the candidate is not on is a flag).
  
  Factors without data drop out, and the rest are reweighted. A flag caps the score at 49, and missing every required skill caps it at 39.
- **Matching** (`MatchingService`):
  - the pool for a job is the union of its 150 nearest candidates in the vector index and the 100 candidates sharing most of its skills (full-text on the title when it has no skills), so records the sweep has not reached still appear. For a candidate, the pool is the nearest jobs, jobs sharing skills, and the 50 most recent open jobs;
  - candidates already in the pipeline are left out unless asked;
  - runs go through `AiService.run` (features `job_matching` / `candidate_matching`, 1 credit when an external embedding model is used). With an external model and no credits left, only the rules run (`usedVectors: false`);
  - runs are stored in `match_runs` (the latest 5 per record), so reopening costs nothing. Opening a stored run re-reads which results have since joined the pipeline.
- **Semantic search** (`GET /matching/search?q=`): reciprocal-rank fusion of the vector neighbours of the query and full-text results (`websearch_to_tsquery`). The score is 60 % semantic and 40 % fusion. Matched terms show skills under their proper names and other words as typed.
- **API**: `GET/POST /matching/jobs/:id`, `GET/POST /matching/candidates/:id` and `GET /matching/search` (`ai:use` + workspace-wide read); `GET /matching/coverage`; `POST /matching/backfill` (`tenant:manage_settings`).
- **Web**:
  - **Matches** tab on jobs: rank, reasons per factor, matched and missing skills, flags, provenance, then select and add to the pipeline;
  - **Matching jobs** tab on candidates, with "Add to job";
  - **AI search** dialog on the candidates list;
  - a **Matching index** card in Settings → AI (coverage, "Index everything now").
- **Docs**: the SECURITY.md §3 row for the sweep's tenant list.

### Checks

| Check | Result |
|---|---|
| Unit `matching.spec.ts`: documents (contact details removed, job layout, hash per model); scoring (strong fit ≥ 80 with every reason, ordering, required-skill and work-authorisation caps, location rules, factors without data dropped, weights rescaled, similarity scales); matched terms | ✅ 7/7 |
| `pnpm --filter @talentflow/api test` | ✅ 228/228 |
| `tsc` api (src + tests) and web; eslint on touched files | ✅ |
| `pnpm --filter @talentflow/web build` | ✅ |
| `test/matching.e2e-spec.ts`: sweep embeds and then skips unchanged records; ranking order, reasons and isolation; stored run, add to pipeline, re-run leaves it out (and `includeInPipeline` keeps it); runs logged for free; candidate → open jobs only; semantic search (React profile first for a frontend query, accountant for a GST query); coverage; erasing a candidate drops their runs and removes them from job rankings; viewer 403, other workspace 404, AI off → 403 and the sweep sends nothing | ⏳ written, not yet run (Docker not running) |
| Playwright `e2e/ai.spec.ts` (Settings → AI, Matches tab → add to pipeline → Matching jobs, AI search) | ⏳ written, not yet run |

### Known limitations

- Local embeddings know vocabulary, not meaning: "frontend" and "UI engineer" only meet through shared words or skills. With `EMBEDDING_PROVIDER=openai` they match on meaning.
- Skill edits that do not touch the candidate row reach the index on the next profile edit or résumé parse, not within the sweep's two minutes.
- Switching embedding models re-embeds every record (the sweep sees the model change), 200 per workspace every two minutes. Run "Index everything now" after a switch.

---

## Module 2 — AI writing: job descriptions and candidate summaries (2026-12-23)

### What shipped

- **Job-description drafts** (`POST /ai/job-description`, `ai:use` + `job:create`, 5 credits with a model):
  - a brief: title, seniority, job type, work arrangement, location, experience range, must-have and nice-to-have skills, company name (optional, so a client can stay confidential), notes and tone (professional, friendly, concise). With `jobId`, the job's own type, location, experience and skills fill whatever the brief leaves out;
  - with a model, structured output (`JD_JSON_SCHEMA`) is checked with zod and tidied: markdown, list markers and duplicates are removed, and empty lists are rejected. The system prompt allows only facts from the brief, so no invented pay, benefits or company facts, and bars any preference about age, gender, nationality, religion, caste, marital status, disability or appearance. Notes and "about the company" go in `<document>` blocks;
  - offline, or when the model fails, `templateJd` writes a complete plain draft that also says nothing the brief does not (benefits stay empty);
  - the answer carries the three job-form fields as text (`jdFields`) and advisory **inclusive-language warnings** (rockstar, ninja, young, native speaker, he/she, gendered titles, gender, age and marital preferences);
  - nothing is saved: the draft goes into the form, and the job is saved as usual.
- **Candidate summaries** (`GET/POST /candidates/:id/ai-summary`, `ai:use` + `candidate:read_all`, 2 credits with a model):
  - written from the same contact-free profile text matching embeds (no name, email, phone or links), with role dates and certifications added;
  - headline, short summary, strengths and "to confirm" items. The prompt describes the work and never the person. Offline, `heuristicSummary` reports facts only: top skills by years, the longest tenure, degree and certifications, plus gaps of six months or more, two or more roles under a year, undated roles and a missing résumé;
  - one stored summary per candidate in `ai_summaries` (migration `20261229110000_phase6_ai_writing`, RLS). `contentHash` is of the source text, so the profile shows **"changed since"** once it is edited. Reading is free; Regenerate replaces it;
  - erasure deletes it.
- **Web**:
  - **Write with AI** in the job form's Description card (create and edit). It opens a brief dialog, then shows the preview with provenance and warnings; "Use this draft" fills the three fields;
  - an **AI summary** card on the candidate overview with Summarise / Regenerate, the stale notice, provenance and the credit cost when a model is connected;
  - both are hidden when AI is off or the user lacks the permissions.
- **Also in this module**: erasure now also deletes a candidate's match runs and removes them from job rankings. This went into the Module 1 commit; the summary deletion is here.

### Checks

| Check | Result |
|---|---|
| Unit `ai-writing.spec.ts`: offline JD (company and "we" forms, seniority, location, experience, skills, no invented benefits), concise tone, form fields, untrusted blocks (closing tag stripped) and system-prompt rules, model answer tidied and malformed answers rejected, inclusive-language warnings, brief validation; offline summary (facts, gap), thin profile, short tenures and undated roles, no contact details in the prompt, stale hash, model answer check | ✅ 12/12 |
| `pnpm --filter @talentflow/api test` | ✅ 240/240 |
| `tsc` api (src + tests) and web; eslint on touched files | ✅ |
| `pnpm --filter @talentflow/web build` | ✅ |
| `test/ai-writing.e2e-spec.ts`: offline JD for free with gaps filled from the job and a warning; fake model → `mode: ai`, 5 credits recorded, notes inside a tagged block; a model answering badly → template with `model_failed`, no credits; summary written, stored, re-read, stale after an edit, rewritten in place; no name or email sent to the model (2 credits); other workspace 404, viewer 403, erasure deletes it, AI off → 403 | ⏳ written, not yet run (Docker not running) |
| Playwright `e2e/ai.spec.ts` (Write with AI fills the job form; Summarise on a candidate) | ⏳ written, not yet run |

### Known limitations

- The template draft is serviceable but plain; the value is in the model path.
- The inclusive-language check is a short English word list, so it gives advice and does not catch everything.
- A user with only `candidate:read_own` does not see summaries, as with matching. Summaries need workspace-wide read, so a summary never reflects a record the user could not open.

---

## Module 3 — Careers page & job boards (2026-12-23)

### What shipped

- **Data** (migration `20261229120000_phase6_careers`, RLS on both new tables):
  - `careers_settings`, one row per workspace: on/off (off by default), headline, intro, privacy notice, privacy-policy link, show pay;
  - `jobs.publishOnCareers` and `jobs.slug` (unique per workspace);
  - `job_postings`, one per job and board: status `PENDING` / `LIVE` / `FAILED` / `REMOVED`, external id and URL, error, attempts;
  - `candidates.processingConsentAt` / `processingConsentSource`.
- **Careers page**: a job is public when it is open, has "Show on the careers page" on, and the workspace's page is on (and the workspace is not suspended or cancelled). The public API gives `GET /public/careers/:workspace` (the list) and `GET /public/careers/:workspace/jobs/:slug`. The job answer carries a schema.org `JobPosting` (employment type, location or `TELECOMMUTE`, `validThrough` from the target fill date, `experienceRequirements`, and `baseSalary` only with "show pay"). The web app serves `/careers/<workspace>` and `/careers/<workspace>/<job>`: server-rendered with a one-minute cache, Open Graph metadata, a canonical URL and the JSON-LD in the page. Slugs come from the title; a clash adds the reference code, and a hand-picked clash is a 409.
- **Applying** (`POST …/jobs/:slug/apply`, then `POST …/uploads/complete`):
  - the form is rate-limited, behind Turnstile when it is configured, and has a honeypot (a success answer, nothing stored). Consent is required;
  - a new applicant becomes a candidate (source `WEBSITE`, "Careers page", consent recorded) within the plan's candidate limit. A returning email adds the application to the existing profile and changes nothing on it;
  - the applicant joins the first pipeline stage (application source `WEBSITE`), with the cover note on the stage history and the activity. Applying twice is harmless;
  - the résumé is uploaded straight to storage and confirmed with a signed 30-minute token bound to the workspace. It is verified like an internal upload and queued for parsing, for a recruiter to review.
- **Job boards** (`JobBoardPublisher`):
  - feeds at `/public/feeds/:workspace/indeed.xml` (Indeed XML), `linkedin.xml` (LinkedIn Limited Listings) and `jobs.rss` (RSS 2.0). They list only public jobs posted to that board, and each item's apply link goes to the careers page. Every value is CDATA with `]]>` split; the feeds are cached for 15 minutes and marked `noindex`;
  - API boards (Naukri, Dice) go through the `job-boards` queue. `HttpJobBoardPublisher` is a POST / PUT / DELETE adapter with a neutral JSON payload, marked `[ext]`: its mapping must be confirmed with each partner. Failures are classified, so 429 / 5xx / network errors retry five times with backoff and 4xx fails at once with the board's message. Without credentials a board is off, or in test mode (`FakeJobBoardPublisher`) outside production;
  - a ten-minute sweep takes jobs that are closed, unpublished or deleted off every board. Turning off "Show on the careers page" does the same at once.
- **API (in the app)**: `GET /careers/settings` (`tenant:read`), `PUT /careers/settings` (`tenant:manage_settings`); `GET/PUT /jobs/:id/publishing`, `POST /jobs/:id/postings`, `DELETE /jobs/:id/postings/:board` (`job:update`). Changes are audited.
- **Web**:
  - **Settings → Careers page**: on/off, public link, text, privacy notice, policy link, pay switch, feed addresses to give the boards, and each API board's state;
  - a **Publishing** tab on jobs: careers toggle, web address, blockers, and each board with Post / Remove / Retry and its live status (refreshed while sending);
  - the public pages and the application form (Turnstile widget, honeypot, consent box, résumé upload).
- **Config**: `INTEGRATIONS_FAKE_ENABLED`, `NAUKRI_API_URL/KEY`, `DICE_API_URL/KEY`, and `API_INTERNAL_URL` for the web server (documented in `.env.example` and DEPLOYMENT.md).

### Checks

| Check | Result |
|---|---|
| Unit `careers.spec.ts`: slugs, location, experience and pay text; text → escaped HTML lists; JSON-LD (fields, pay only when shown, remote → `TELECOMMUTE`, contract → `CONTRACTOR`); Indeed, LinkedIn and RSS feeds (no CDATA breakout, pay only when shown); board options per configuration; HTTP publisher (create, update, auth header, 4xx final, 5xx retryable, 404 on delete is fine); fake publisher; upload tokens (sign, verify, expire, forged payload, bad MAC) | ✅ 8/8 |
| `pnpm --filter @talentflow/api test` | ✅ 248/248 |
| `tsc` api (src + tests) and web; eslint on touched files | ✅ |
| `pnpm --filter @talentflow/web build` | ✅ |
| `test/careers.e2e-spec.ts`: off until enabled; only open published jobs listed; JSON-LD; slug clash → reference suffix, hand-picked clash → 409; apply with résumé through presigned PUT and complete, consent and source recorded, cover note on stage history, token bound to its workspace; returning applicant → one candidate, profile untouched, one application; honeypot stores nothing, no consent → 400, unknown job or other workspace → 404; Indeed feed lists only posted jobs (XML content type, unknown feed 404); Naukri pushed by the worker (fake), Dice 4xx → FAILED with the reason; closing the job → sweep removes every posting, API removal confirmed, page and feed empty; posting blocked until public; settings admin-only, viewer 403, other workspace 404 | ⏳ written, not yet run (Docker not running) |
| Playwright `e2e/careers.spec.ts` (turn on, publish a job, post to Indeed, visitor applies with a résumé and sees the JSON-LD) | ⏳ written, not yet run |

### Known limitations

- Naukri and Dice adapters are `[ext]`: the payload is neutral and has not been checked against either partner's live API. Confirm the mapping when credentials are issued.
- LinkedIn Limited Listings needs the feed registered with LinkedIn (a partner agreement); the feed format follows their XML fields but is validated only by our tests.
- The careers page lists up to 500 jobs on one page, with no search or filters yet.
- No in-app notification for a new careers application yet. It shows on the pipeline and in the activity feed.
- A résumé upload that is never confirmed (the browser closed mid-upload) leaves the application without a résumé; the reserved row stays `PENDING` with no parse.

---

## Module 4 — Public REST API & webhooks (2026-12-23)

### What shipped

- **Data** (migration `20261229130000_phase6_open_api`, RLS on all three tables):
  - `api_keys`: owner, name, display prefix, keyed hash (unique), scopes, last used (time and IP), expiry, revocation;
  - `webhook_endpoints`: URL, events, sealed secret, on/off, consecutive failures, why it was switched off, last delivery;
  - `webhook_deliveries`: event, payload, `PENDING` / `SUCCEEDED` / `FAILED`, attempts, response status and first 2 KB, error, duration, next attempt. Kept 30 days.
- **API keys** (`/api-keys`, any signed-in user; admins see and revoke everyone's with `?all=true`):
  - `tf_live_…` keys, shown once and stored as an HMAC;
  - six scopes (`candidates:read/write`, `jobs:read`, `applications:read/write`, `clients:read`);
  - expiry after 30, 90 or 365 days, or never; at most 25 active keys a user;
  - creation needs a plan with API calls (Starter answers 402). `apiCallsPerMonth` is now a live, metered limit (the `phase: 6` marker is gone, so it shows in billing usage).
- **Authentication**: `JwtAuthGuard` accepts a key (`Authorization: Bearer tf_live_…` or `X-Api-Key`) only on `@ApiKeyRoute` controllers, and refuses keys everywhere else.
  - The owner is resolved as for a session, then narrowed to scopes ∩ current permissions. The principal is never a super admin.
  - The IP allowlist applies, and CSRF does not (no cookie).
  - Unknown keys are counted per IP, and the use of each key is recorded at most once a minute.
- **`/api/v1/open`** (`OpenApiController`, behind `ApiQuotaGuard`):
  - routes: `GET me`; `GET/POST candidates`, `GET/PATCH candidates/:id`; `GET jobs`, `GET jobs/:id` (with pipeline stages); `GET/POST applications`, `GET applications/:id`, `POST applications/:id/move`; `GET clients`, `GET clients/:id`;
  - every route goes through the same service as the web app, so `_own` scoping, contact-detail masking, plan limits, duplicate checks and webhooks are identical. Lists answer `{ data, meta }`, and writes are audited;
  - each call is rate-limited per key (`X-RateLimit-*`, 429 + `Retry-After`) and metered against `apiCallsPerMonth` (402 past the limit);
  - `GET /open/openapi.json` (public) is a hand-written OpenAPI 3.1 document, covering the paths, schemas, scopes, the signature scheme and the `webhooks` section.
- **Webhooks** (`/webhooks`, `tenant:manage_settings`):
  - management: add, edit, switch on or off, delete; new secret; "Send test" (a `ping`, delivered at once, which never counts towards switching the endpoint off); delivery log with detail and replay (a new delivery id);
  - events: `candidate.created/updated`, `job.created/updated/status_changed`, `application.created/stage_changed`, `placement.created`. They are emitted by the owning services after commit (offer accepted → placement) through a global `WebhookEmitter` that never fails the user's action;
  - delivery: on the `webhooks` queue, signed, SSRF-safe (https only; internal addresses refused at save and at connect), no redirects, 10 s timeout, 8 attempts with exponential backoff. After 5 deliveries in a row fail every attempt, the endpoint is switched off. The nightly cleanup removes logs older than 30 days.
- **Web**: **Settings → API & webhooks**:
  - base URL and a link to the OpenAPI reference;
  - API keys: create with scopes and expiry, the key shown once with copy, list with status and last use, revoke, and "everyone's keys" for admins;
  - webhooks (admins): add with events, the secret shown once, on/off, Send test, new secret, delete, and the delivery log (status, answer, attempts, payload and response, replay).
- **Config**: `API_RATE_LIMIT_PER_MINUTE`, `WEBHOOK_TIMEOUT_MS` and `WEBHOOK_ALLOW_PRIVATE_TARGETS` (ignored in production), documented in `.env.example` and DEPLOYMENT.md. SECURITY.md §3 registers the two new `asSystem` call sites (key lookup, log cleanup), and §10 describes the API and webhook controls.

### Checks

| Check | Result |
|---|---|
| Unit `open-api.spec.ts`: scope ∩ owner permissions (never more than the owner, unknown scopes grant nothing); `authenticate` (malformed / unknown → 401 without or with one lookup, revoked, expired, owner narrowed, never super admin, use recorded); keyed hash is case-sensitive and does not contain the key; blocked and allowed addresses (IPv4, IPv6, mapped forms, metadata); URL rules (https, credentials, localhost / `.internal`, literal internal IPs); DNS-time refusal of a name resolving to loopback in both lookup modes; signature format; delivery to a local receiver (headers, 2 KB cap), no redirect following, refusal without private targets; job public shape has no margins, bill rates, custom fields or contact; every `OpenApiController` route is in the OpenAPI document | ✅ 34/34 |
| `pnpm --filter @talentflow/api test` | ✅ 282/282 (37 suites) |
| `tsc` api (src + tests) and web; eslint on touched files | ✅ 0 errors |
| `pnpm --filter @talentflow/web build` (route `/settings/api`) | ✅ |
| `test/open-api.e2e-spec.ts`: key shown once, hash stored, list without secret; `/open` with bearer and `X-Api-Key`, workspace isolation, rate-limit headers, public shape; out-of-scope 403, key on an app route 403, session on `/open` 401, unknown key 401; viewer's key cannot write; create / duplicate 409 / patch / job with stages and no margin / add to job / repeat 409 / move stage / filter; metering (2 calls → 2 usage events), revoked → 401, Starter → 402 for keys and webhooks; admin sees and revokes all, recruiter only own; OpenAPI document unauthenticated; webhook admin-only, secret hidden after creation, other workspace's change not delivered, one signed delivery with verified HMAC and no email in the body, log shows SUCCEEDED, unsubscribed event queues nothing; test ping, rotation, failed ping recorded without counting, replay delivered with its own id; unsafe URLs → 422 | ⏳ written, not yet run (Docker not running) |
| Playwright `e2e/open-api.spec.ts` (create a key, use it with no session, scope 403, revoke → 401; add and delete a webhook endpoint) | ⏳ written, not yet run |

### Known limitations

- Lists page by number (`page`, `pageSize` ≤ 100), not by cursor, and have no `updatedSince` filter yet: integrations that sync should use webhooks for changes.
- The API covers candidates, jobs (read), applications and clients (read). Interviews, offers, placements, notes, files and job writes are not exposed yet.
- Rate limiting is a fixed one-minute window per key, not a sliding window, and fails open if Redis is down.
- Webhook payloads are thin by design; a receiver calls the API for full records.
- There is no email when an endpoint is switched off for failures; the settings page shows the reason.

---

## Module 5 — Gmail / Outlook and calendar sync (2026-12-23)

### What shipped

- **Data** (migration `20261229140000_phase6_mailbox_sync`, RLS on both new tables):
  - `mailbox_connections`: one per user and provider. It holds the address, sealed access and refresh tokens, expiry, scopes, status (`ACTIVE` / `NEEDS_RECONNECT` / `DISCONNECTED`), the three switches (mail sync, send through mailbox, calendar sync), the mail cursor, last sync times and the last error.
  - `calendar_event_links`: an interview's event in one connection's calendar (unique per connection and interview).
  - `email_messages` gains `mailboxConnectionId` and `externalThreadId`, with a unique index on (connection, provider message id), so a message is stored once however often it is read.
- **Providers** (`MailboxProvider`, `src/modules/integrations`):
  - `GoogleMailboxProvider`:
    - Gmail API: first sync covers the last 7 days, then the history API, starting over when Google expires the history id;
    - send as RFC 822 in the original thread;
    - Calendar events with `sendUpdates=none`.
  - `MicrosoftMailboxProvider`:
    - Graph API: messages by received time with immutable ids, following next links;
    - send as a draft, then `send`, so the sent id is known;
    - Outlook Calendar events.
  - `FakeMailboxProvider` (outside production): skips the consent screen, uses an in-memory mailbox and calendar, and is used by e2e and Playwright.
  - `providerFetch` sorts failures: 401 or `invalid_grant` means the user must reconnect; 429, 5xx and network errors are retried; any other 4xx is final.
  - `mime.ts` builds messages with header-injection-safe encoding and parses address lists and encoded words.
- **Connect** (`POST /integrations/mailboxes/:provider/connect` → provider consent → public `GET /integrations/oauth/callback` → 303 to `/settings/integrations?integration=connected|denied|expired|failed|unavailable`):
  - the `state` is HMAC-signed, lasts ten minutes and binds the workspace, user and provider;
  - reconnecting the same account refreshes the tokens on the existing row;
  - a sync is queued at once.
- **Mail sync** (`mailbox-sync` queue, sweep every 5 minutes plus "Sync now"):
  - only messages to or from an existing candidate address (primary or additional) are stored, as text, linked to the candidate, with an `EMAIL` timeline activity;
  - inbound and outbound direction comes from the connected address;
  - duplicates are skipped by the unique index;
  - a revoked grant sets `NEEDS_RECONNECT` and stops the retries.
- **Send through the mailbox**: `EmailService` asks `IntegrationsService.sendThroughMailbox` first.
  - When the sender has an active connection with sending on, the message goes out from their own Gmail or Outlook, keeping the thread, and the `EmailMessage` records the connection.
  - Otherwise (no connection, switched off, or reconnect needed) the platform mailer sends it as before.
- **Calendar sync**:
  - `InterviewsService` create, update and cancel call `CalendarSyncNotifier`, which queues a push and never fails the interview change;
  - each interviewer with calendar sync on gets one event, created, moved or recreated if it was deleted in the calendar;
  - cancelling or removing an interviewer deletes the event; switching calendar sync off takes down every event written to that calendar, and switching it on writes the user's upcoming interviews (next 200).
- **API**:
  - `GET /integrations/mailboxes` (providers with `live` / `fake` / `off`, plus your connections);
  - `PATCH /integrations/mailboxes/:id` (switches);
  - `POST /integrations/mailboxes/:id/sync` (202);
  - `DELETE /integrations/mailboxes/:id`, which is audited, removes created events, revokes the grant and deletes the row.
  - All of these act on your own connections only.
- **Web**: **Settings → Integrations** (nav item for everyone):
  - a provider card each for Google and Microsoft, with Connect / Reconnect and a "Test mode" badge on fakes;
  - your connected accounts, each with status, the three switches, Sync now, Disconnect (with confirmation), messages linked and last sync times;
  - a toast for the OAuth result, after which the query string is cleared.
- **Config**: `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`, `MICROSOFT_CLIENT_ID` / `MICROSOFT_CLIENT_SECRET` / `MICROSOFT_TENANT`, documented in `.env.example` and DEPLOYMENT.md (with redirect URI and scopes). SECURITY.md §3 registers the `sweep` `asSystem` call site, and §10 describes the controls.

### Checks

| Check | Result |
|---|---|
| Unit `integrations.spec.ts`:<br>• OAuth state round-trip; rejection of tampered state, wrong key, expired state and malformed tokens<br>• MIME: CR/LF cannot inject headers, encoded subjects, multipart + `In-Reply-To` + only valid custom headers, quoted address lists, Q-decoding, HTML → text<br>• Google: offline consent with the narrow scopes and login hint, code exchange, first sync vs history vs expired history, raw send in thread, 401 → reconnect, event recreated after 404, 410 delete treated as done, 5xx retryable and 403 final, nested parts<br>• Microsoft: tenant URL and scopes, received-time filter, immutable ids, next links, draft + send with only `X-` headers, recipients<br>• Fake: connect, cursor, sent mail visible, revoke → reconnect<br>• Provider selection: live / fake / off | ✅ 18/18 |
| `pnpm --filter @talentflow/api test` | ✅ 300/300 (38 suites) |
| `tsc` api (src + tests) and web; eslint on api and touched web files | ✅ 0 errors |
| `pnpm --filter @talentflow/web build` (route `/settings/integrations`) | ✅ |
| `test/integrations.e2e-spec.ts`:<br>• both providers listed as `fake`, connect through the callback (303, `ACTIVE`, tokens sealed)<br>• tampered state → `expired`, provider error → no connection, unknown provider 400<br>• only candidate mail linked, with one activity, and a re-read stores nothing new<br>• send goes through the mailbox with the connection recorded, and through the platform when switched off<br>• interview event created for the interviewer, removed and restored by the calendar switch, removed on cancel<br>• connections invisible to and unchangeable by another user (404), and disconnect revokes and deletes<br>• revoked grant → `NEEDS_RECONNECT` | ⏳ written, not yet run (Docker not running) |
| Playwright `e2e/integrations.spec.ts` (connect Google through the fake consent, switch off "Send from Gmail", Sync now, disconnect) | ⏳ written, not yet run |

### Known limitations

- Real Google and Microsoft calls are covered by request-shape unit tests against stubbed `fetch` only. They need a run against real OAuth apps (Google also requires app verification for the Gmail scopes) before customers connect.
- Sync is polling, every 5 minutes. It does not use Gmail `watch` (Pub/Sub) or Graph change notifications, and reads the inbox and sent mail only up to 50 to 100 messages per run (the next run continues).
- Calendar sync is one-way (TalentFlow → calendar). Moving an event in Google or Outlook does not move the interview, and the free/busy lookup for scheduling is not built.
- Attachments are not copied; the message text is. Mail from an address that becomes a candidate later is not backfilled.
- One connection per user per provider. Shared or delegated mailboxes are not supported.

---

## Module 6 — Candidate & client portals (2026-12-23)

### What shipped

- **Data** (migration `20261229150000_phase6_portals`, RLS on both tables):
  - `portal_access_tokens`: kind (`CANDIDATE` / `CLIENT`), origin (`INVITE` / `SELF_SERVE`), token SHA-256 (unique), email, candidate or contact (and the contact's client), expiry, last use (time, IP), revocation, creator.
  - `client_feedback`: application, contact, token, decision (`INTERESTED` / `INTERVIEW_REQUESTED` / `NOT_INTERESTED` / `QUESTION`), comment, availability.
- **Access** (`PortalAccessService`):
  - `tfp_` tokens, shown or emailed once, expiring after 7, 30 or 90 days, with at most 20 active links a person. Revocable.
  - The link is `/portal#token=…`: the token travels in the URL fragment.
  - `authenticate` re-checks the token on every call: revoked or expired; workspace suspended; candidate erased or deleted; contact or client deleted; and `clientPortal` still on the plan for clients.
  - A token is never a session: it does not open the app or `/open`.
  - Recruiter routes:
    - `GET/POST/DELETE /candidates/:id/portal-access` (`candidate:update`);
    - `GET /clients/:id/portal-access`, `POST /clients/:id/contacts/:contactId/portal-access` (`client:update`, `clientPortal` feature → 402 otherwise), `DELETE /clients/:id/portal-access/:accessId`;
    - feedback lists `GET /clients/:id/client-feedback` and `GET /applications/:id/client-feedback`.
  - Self-service: `POST /public/portal/request-link/:tenant`.
    - It answers 202 for known and unknown addresses alike, and for workspaces without a careers page.
    - It sends a 24-hour link to a known candidate, at most three a day, and is rate-limited per IP.
  - A new workspace-branded `portal-link` email, with a preview sample.
- **Candidate portal** (`/public/portal/candidate*`, token header `X-Portal-Token`):
  - applications in plain states (received, in review, interviewing, offer, hired, not selected, withdrawn, on hold). Only jobs they applied for or were moved past sourcing are shown;
  - upcoming interviews (time in the interview's zone, location, meeting link);
  - contact details: phone, title, company, headline, city, country, LinkedIn, notice period; not email. Changes are normalised, logged on the timeline and audited;
  - résumé upload through the careers-page presigned flow, with its own HMAC upload token bound to workspace, candidate and résumé; the file is verified and parsed as usual;
  - withdraw (moves to the job's withdrawn stage with the reason as the note).
- **Client portal** (`/public/portal/client*`):
  - the company's submitted candidates (drafts hidden) with name, title, location and years of experience, plus their roles; no email, phone, pay or notes;
  - "View profile": the branded submission PDF (hide-contact honoured) through a short-lived URL. The first view moves `SUBMITTED` → `CLIENT_VIEWED` and logs it;
  - feedback: a decision, a comment (required for "not a fit" and questions) and availability for interview requests. Interested or interview request → `SHORTLISTED`; not a fit → `REJECTED` (client status only, never the pipeline). The result is also stored on the application's `clientFeedback`, logged on the timeline, audited, and sent to the owner as a notification.
- **Web**:
  - `/portal` (public, noindex, no-referrer): reads the fragment into session storage and clears it, shows the workspace brand, then the candidate or client portal, or a "link does not work" page;
  - `/careers/<slug>/portal`: "Track your application" form, linked from the careers page;
  - candidate profile → **Portal access** (email a link or copy one, expiry, list with status, origin and last opened, revoke);
  - client detail → **Portal** tab (invite contacts by email or copied link, links, and the portal feedback feed).
- **Also**: `X-Portal-Token` allowed by CORS. `X-Portal-Token` and `X-Api-Key` (missing since Module 4) are added to the log redaction paths. SubmissionsModule exports `SubmissionDocumentService`.
- **Fix to earlier modules' e2e specs** (not yet run, so not yet caught): six assertions expected 400 for validation failures (Module 2 JD title, Module 3 upload-token, consent and posting-blocker cases, Module 5 unknown provider). The API answers 422 for both Zod and `ValidationError`, so they now expect 422.
- **Docs**:
  - SECURITY.md: §3 registers `authenticate`, and §10 describes the portal controls;
  - ARCHITECTURE.md gains a Portals row, and the ROADMAP item is ticked;
  - no new environment variables.

### Checks

| Check | Result |
|---|---|
| Unit `portal.spec.ts`: plain states for every stage type and status; client-status moves (forward only, never past an offer); feedback schema (reason for "not a fit", question text, unknown decision); profile schema (only allowed fields, real LinkedIn host); token format; the hash is the lookup key; malformed tokens refused without a lookup; unknown, revoked, expired, suspended, wrong-portal and erased-candidate tokens refused; use recorded at most once a minute; upload tokens bound to workspace, candidate and résumé. `email-renderer.spec.ts` renders the new template | ✅ 36/36 (with the mail specs) |
| `pnpm --filter @talentflow/api test` | ✅ 310/310 (39 suites) |
| `tsc` api (src + tests) and web; eslint api and touched web files | ✅ 0 errors |
| `pnpm --filter @talentflow/web build` (routes `/portal`, `/careers/[tenant]/portal`) | ✅ |
| `test/portal.e2e-spec.ts`:<br>• the candidate link is hashed, expires after 7 days and opens only that candidate's portal<br>• sourced-only job hidden and no stage names; no token / tampered → 401; client route → 403; app route with the token → 401<br>• profile update without email change, withdraw with timeline entry, second withdraw 422<br>• another workspace's application 404, list never shows the token, revoked → 401, viewer 403, other workspace 404<br>• self-service: identical 202s, one 24-hour `SELF_SERVE` link, at most 3 a day<br>• client portal: Growth → 402; only submitted candidates with no email or phone; validation 422; interview request → `SHORTLISTED`, feedback stored, owner notified, timeline entry, staff feedback lists<br>• another client's contact sees nothing (404 for feedback and document), and a contact must belong to the client in the URL<br>• plan downgrade → 402 | ⏳ written, not yet run (Docker not running) |
| Playwright `e2e/portal.spec.ts` (recruiter copies a candidate link; a fresh browser opens it with no session, the fragment is cleared, details are saved; the recruiter revokes it and the next load refuses it) | ⏳ written, not yet run |

### Known limitations

- A link is a bearer credential for its lifetime: a forwarded link works for whoever has it. There is no second factor; expiry, revocation and last-opened tracking are the controls.
- An interview request is feedback plus a notification; the recruiter schedules the interview, and the client does not pick a slot in the portal.
- Clients see every submission to their company's jobs; there is no per-contact restriction to the jobs they manage.
- The candidate portal has no messaging; candidates reply to recruiter email as before.
- Portal pages are in English only.

---

## Module 7 — Sourcing extension (2026-12-23)

### What shipped

- **`apps/extension`** (`@talentflow/extension`, Chrome Manifest V3, built with esbuild into `dist/`, which is loadable unpacked or zipped for the Web Store):
  - **Connect**:
    - the user enters the API address and a personal API key (`tf_live_…`) and Chrome is asked for that one origin;
    - the address must be https (http only for localhost), with no credentials in the URL, and is normalised to `/api/v1`;
    - the key is checked with `GET /open/me` and kept in `chrome.storage.local` (not synced); "Forget this key" removes it.
  - **Read this page** (on click only, `activeTab` + `scripting`): `capturePageSnapshot` is injected into the tab. It is self-contained (checked in the bundle) and read-only, and collects title, meta, JSON-LD, the LinkedIn top card, `mailto:` / `tel:` links, profile links and the start of the visible text.
  - `parseProfile` turns the snapshot into candidate fields, from the LinkedIn top card (or the title), schema.org `Person` (also inside `@graph`), or plain text. It:
    - splits name, headline (" at " / "@") and location;
    - strips credentials, pronouns and emoji from names;
    - makes LinkedIn and GitHub URLs canonical;
    - skips role, no-reply and placeholder emails.
  - **Review**: an editable form.
  - **Duplicate check** (on read and again before save): matches are shown with a link to the record, and saving anyway needs an explicit tick.
  - **Save**: `POST /open/candidates` with source LinkedIn or Other and source detail `Browser extension: <host>`. Then **add to a job**: the open jobs search (`GET /open/jobs?status=OPEN&q=`) and `POST /open/applications`.
  - **Hardening**: page and API text only through `textContent` and input values; CSP `script-src 'self'; object-src 'none'`; requests with `credentials: 'omit'` and `redirect: 'error'`.
- **API**:
  - `POST /open/candidates/duplicates` (scope `candidates:read`): exact email, phone and LinkedIn plus fuzzy name and company, through the existing duplicate check. It returns at most ten matches with id, name, company, match type and score, never contact details. It is in the OpenAPI document.
  - `GET /open/me` also returns `appUrl`, for links to records.
- **Docs**: `apps/extension/README.md` (use, build, load, security); DEPLOYMENT.md §10 (publishing, plan requirement, store privacy notes); SECURITY.md §10; ARCHITECTURE.md (tree and table); ROADMAP ticked.

### Checks

| Check | Result |
|---|---|
| `pnpm --filter @talentflow/extension test`:<br>• parsing: LinkedIn top card with canonical URL; LinkedIn title fallback; JSON-LD Person in `@graph` with employer, address, email, phone, sameAs and website; plain page email skipping no-reply and role addresses; name, headline, location and link cleaning<br>• client: URL rules (https, localhost, credentials, `/open` suffix), key format, bearer header without cookies or redirects, envelope unwrapping, payload with only filled fields and the duplicate override, duplicates and jobs requests, readable 401 / 409 / offline errors | ✅ 11/11 |
| Extension `tsc`, eslint, `build` (`dist/`: manifest, popup.html, popup.css, popup.js); injected function has no bundler helpers | ✅ |
| `open-api.spec.ts` (every route documented, including the duplicates route) | ✅ 34/34 |
| `test/open-api.e2e-spec.ts` additions:<br>• `/me` includes `appUrl`<br>• duplicates: same-workspace email match only, no email or phone in the answer, no match → `[]`, key without `candidates:read` → 403 | ⏳ written, not yet run (Docker not running) |

### Known limitations

- Chrome (and Chromium-based browsers) only. No Firefox build yet.
- LinkedIn's markup changes often. The top-card selectors fall back to the page title, and the recruiter reviews every field before saving. Experience history, education and skills are not captured, and no résumé is attached.
- One key per browser profile. There is no sign-in with a TalentFlow session (by design: API keys are scoped, expiring and revocable).
- No icons are shipped (Chrome shows its default). A store listing needs 16/48/128 px icons and screenshots.

---

## Phase 6 close-out (2026-12-23)

All eight modules (0–7) are delivered on `phase-6`, one commit each, and every ROADMAP item for the phase is ticked.

| Gate | Result |
|---|---|
| `pnpm typecheck` | ✅ 8/8 tasks (now including `@talentflow/extension`) |
| `pnpm lint` | ✅ 0 errors (warnings: types 4, api 551, web 2) |
| `pnpm test` | ✅ api 310/310 (39 suites), extension 11/11, help 7/7 |
| Builds | ✅ api (`nest build`), web (`next build`), extension (`dist/`) |

- **Not yet run:** every database-backed suite written in this phase, because Docker Desktop was not running on this machine and starting it would bring up other projects' containers. That covers the API e2e specs `ai`, `matching`, `ai-writing`, `careers`, `open-api`, `integrations` and `portal`, the Playwright specs, and applying migrations `20261229…` to a database. Run `pnpm infra:up && pnpm db:deploy && pnpm db:rls && pnpm test:e2e` before tagging `v0.6.0`. While writing Module 6, six assertions in the earlier Phase 6 specs were found to expect 400 for validation failures where the API answers 422, and were corrected. Expect a few more such fixes on the first run.
- **`[ext]`:** these need a live account or partner approval:
  - LLM and embedding provider keys;
  - Naukri and Dice API contracts;
  - Google OAuth app verification for the Gmail scopes;
  - a Microsoft Entra app registration;
  - a Chrome Web Store listing (icons, screenshots, privacy form).

  They are code plus runbook (DEPLOYMENT.md, `.env.example`).
