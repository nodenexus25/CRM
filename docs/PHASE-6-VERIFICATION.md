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
