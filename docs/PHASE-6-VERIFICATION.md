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
