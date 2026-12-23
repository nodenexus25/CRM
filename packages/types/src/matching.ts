import { z } from 'zod';

import type { AiProvenance } from './ai';

/**
 * AI matching and semantic search (Phase 6 / Module 1).
 *
 * A match score is 0–100, built from named factors that each carry a weight,
 * a 0–1 score and a sentence a recruiter can check. The semantic factor comes
 * from embeddings; the rest are rules over structured fields, so every score
 * can be explained.
 */

export const MATCH_FACTOR_KEYS = ['semantic', 'skills', 'experience', 'location', 'authorization'] as const;
export type MatchFactorKey = (typeof MATCH_FACTOR_KEYS)[number];

export const MATCH_FACTOR_LABELS: Record<MatchFactorKey, string> = {
  semantic: 'Profile fit',
  skills: 'Skills',
  experience: 'Experience',
  location: 'Location',
  authorization: 'Work authorisation',
};

export interface MatchFactor {
  key: MatchFactorKey;
  /** 0–1. */
  score: number;
  /** Share of the total, 0–1; weights of the factors used add up to 1. */
  weight: number;
  detail: string;
}

export interface MatchCandidateSummary {
  id: string;
  name: string;
  currentTitle: string | null;
  currentCompany: string | null;
  location: string | null;
  experienceYears: number | null;
}

export interface MatchJobSummary {
  id: string;
  title: string;
  referenceCode: string;
  clientName: string | null;
  location: string | null;
  status: string;
}

export interface MatchResultItem {
  candidate: MatchCandidateSummary | null;
  job: MatchJobSummary | null;
  /** 0–100. */
  score: number;
  factors: MatchFactor[];
  matchedSkills: string[];
  missingSkills: string[];
  /** Hard gaps a recruiter should know about (e.g. work authorisation not accepted). */
  flags: string[];
  applicationId: string | null;
}

export type MatchEntityType = 'JOB' | 'CANDIDATE';

export interface MatchRunView {
  id: string;
  entityType: MatchEntityType;
  entityId: string;
  createdAt: string;
  createdBy: { id: string; name: string } | null;
  provenance: AiProvenance;
  /** Whether embeddings contributed (false when only the rules ran). */
  usedVectors: boolean;
  /** Records scored before the top results were kept. */
  considered: number;
  items: MatchResultItem[];
}

export const runMatchSchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(25),
  /** Include candidates already in this job's pipeline (job → candidates only). */
  includeInPipeline: z.boolean().default(false),
});
export type RunMatchRequest = z.input<typeof runMatchSchema>;
export type RunMatchInput = z.infer<typeof runMatchSchema>;

export const semanticSearchQuerySchema = z.object({
  q: z.string().trim().min(2, 'Describe who you are looking for').max(300),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type SemanticSearchQuery = z.infer<typeof semanticSearchQuerySchema>;

export interface SemanticSearchHit {
  candidate: MatchCandidateSummary;
  /** 0–100, relative to the best possible match for this query. */
  score: number;
  /** Query terms the profile contains (skills, titles, words). */
  matchedTerms: string[];
}

export interface SemanticSearchResponse {
  query: string;
  items: SemanticSearchHit[];
  provenance: AiProvenance;
  usedVectors: boolean;
}

export interface EmbeddingCoverage {
  candidates: { total: number; embedded: number };
  jobs: { total: number; embedded: number };
  model: string;
}
