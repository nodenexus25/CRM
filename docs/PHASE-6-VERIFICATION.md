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
