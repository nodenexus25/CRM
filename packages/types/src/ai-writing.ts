import { z } from 'zod';

import type { AiProvenance } from './ai';
import { idSchema } from './common';
import { jobTypeSchema, remoteTypeSchema } from './enums';

/**
 * AI writing (Phase 6 / Module 2): a job description drafted from a brief,
 * and a short candidate summary. Both are drafts a person reviews; nothing is
 * saved to a job or a profile until someone saves it.
 */

// ---------------------------------------------------------------------------
// Job description
// ---------------------------------------------------------------------------

export const JD_TONES = ['professional', 'friendly', 'concise'] as const;
export type JdTone = (typeof JD_TONES)[number];
export const JD_TONE_LABELS: Record<JdTone, string> = {
  professional: 'Professional',
  friendly: 'Warm and friendly',
  concise: 'Short and direct',
};

export const SENIORITY_LEVELS = ['entry', 'mid', 'senior', 'lead', 'executive'] as const;
export type SeniorityLevel = (typeof SENIORITY_LEVELS)[number];
export const SENIORITY_LABELS: Record<SeniorityLevel, string> = {
  entry: 'Entry level',
  mid: 'Mid level',
  senior: 'Senior',
  lead: 'Lead / principal',
  executive: 'Executive',
};

const shortText = (max: number) => z.string().trim().max(max);
const skillList = z.array(z.string().trim().min(1).max(80)).max(30).default([]);

export const generateJobDescriptionSchema = z
  .object({
    title: z.string().trim().min(2).max(200),
    /** Regenerate for an existing job: its title, skills and location fill any gaps. */
    jobId: idSchema.optional(),
    seniority: z.enum(SENIORITY_LEVELS).optional(),
    jobType: jobTypeSchema.optional(),
    remoteType: remoteTypeSchema.optional(),
    location: shortText(200).optional(),
    skills: skillList,
    niceToHave: skillList,
    minExperienceYears: z.number().int().min(0).max(60).optional(),
    maxExperienceYears: z.number().int().min(0).max(60).optional(),
    companyName: shortText(200).optional(),
    aboutCompany: shortText(2000).optional(),
    /** Anything else the writer should know: team, projects, benefits that are real. */
    notes: shortText(4000).optional(),
    tone: z.enum(JD_TONES).default('professional'),
  })
  .refine((value) => value.minExperienceYears === undefined || value.maxExperienceYears === undefined || value.minExperienceYears <= value.maxExperienceYears, {
    message: 'Minimum experience must not exceed the maximum.',
    path: ['maxExperienceYears'],
  });
export type GenerateJobDescriptionInput = z.input<typeof generateJobDescriptionSchema>;
export type GenerateJobDescriptionRequest = z.output<typeof generateJobDescriptionSchema>;

export interface GeneratedJobDescription {
  /** Two or three paragraphs about the role. */
  summary: string;
  responsibilities: string[];
  requirements: string[];
  niceToHave: string[];
  /** Only benefits the brief stated; never invented. */
  benefits: string[];
}

export interface JobDescriptionDraft {
  draft: GeneratedJobDescription;
  /** The draft as text for the job form's three fields. */
  fields: { description: string; requirements: string; responsibilities: string };
  /** Wording the inclusive-language check suggests changing. */
  warnings: string[];
  provenance: AiProvenance;
}

// ---------------------------------------------------------------------------
// Candidate summary
// ---------------------------------------------------------------------------

export interface CandidateSummaryContent {
  /** One line, e.g. "Senior backend engineer, 8 years, Node.js and AWS". */
  headline: string;
  /** A short paragraph for a recruiter skimming the profile. */
  summary: string;
  strengths: string[];
  /** Gaps or things to confirm on a call; never protected characteristics. */
  considerations: string[];
}

export interface CandidateSummaryView {
  candidateId: string;
  content: CandidateSummaryContent;
  provenance: AiProvenance;
  /** The profile changed after this summary was written. */
  stale: boolean;
  createdAt: string;
  createdBy: { id: string; name: string } | null;
}
