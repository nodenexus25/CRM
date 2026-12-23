import { z } from 'zod';

import { paginationQuerySchema } from './common';

/**
 * AI (Phase 6).
 *
 * Every AI feature runs through one service on the API: it checks that the
 * workspace has AI on, charges credits (`aiCreditsPerMonth`) only when a real
 * model did the work, and writes one `ai_requests` row per call. With no model
 * configured the same features answer from deterministic heuristics, marked
 * `mode: 'heuristic'`, and cost nothing.
 */

export const AI_FEATURES = [
  'resume_parse',
  'candidate_summary',
  'job_description',
  'job_matching',
  'candidate_matching',
  'semantic_search',
] as const;
export type AiFeature = (typeof AI_FEATURES)[number];
export const aiFeatureSchema = z.enum(AI_FEATURES);

export const AI_FEATURE_LABELS: Record<AiFeature, string> = {
  resume_parse: 'Résumé parsing',
  candidate_summary: 'Candidate summary',
  job_description: 'Job description',
  job_matching: 'Candidates for a job',
  candidate_matching: 'Jobs for a candidate',
  semantic_search: 'Semantic search',
};

/**
 * Credits per call when a model does the work. Résumé parsing has its own
 * limit (`aiParsesPerMonth`) and so costs no credits here.
 */
export const AI_CREDIT_COSTS: Record<AiFeature, number> = {
  resume_parse: 0,
  candidate_summary: 2,
  job_description: 5,
  job_matching: 1,
  candidate_matching: 1,
  semantic_search: 1,
};

/** `ai`: a model answered. `heuristic`: the offline fallback answered (no model, or the model failed). */
export const AI_MODES = ['ai', 'heuristic'] as const;
export type AiMode = (typeof AI_MODES)[number];

export type AiProviderName = 'anthropic' | 'openai' | 'heuristic';
export type EmbeddingProviderName = 'openai' | 'local';

export interface AiStatusView {
  /** AI can run for this workspace: switched on, and the caller may use it. */
  enabled: boolean;
  /** The workspace switch (Settings → AI). */
  workspaceEnabled: boolean;
  provider: AiProviderName;
  model: string | null;
  embeddings: { provider: EmbeddingProviderName; model: string };
  credits: { used: number; limit: number | null };
  costs: Record<AiFeature, number>;
}

export interface AiRequestItem {
  id: string;
  feature: AiFeature;
  mode: AiMode;
  provider: string;
  model: string | null;
  status: 'ok' | 'error';
  credits: number;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  error: string | null;
  entityType: string | null;
  entityId: string | null;
  user: { id: string; name: string } | null;
  createdAt: string;
}

export const aiRequestQuerySchema = paginationQuerySchema.extend({
  feature: aiFeatureSchema.optional(),
});
export type AiRequestQuery = z.infer<typeof aiRequestQuerySchema>;

/** Carried by every AI answer so the UI can say where it came from. */
export interface AiProvenance {
  mode: AiMode;
  provider: AiProviderName;
  model: string | null;
  credits: number;
  requestId: string;
  /** Why a model did not answer when one is configured. */
  notice: 'credits_exhausted' | 'model_failed' | null;
}
