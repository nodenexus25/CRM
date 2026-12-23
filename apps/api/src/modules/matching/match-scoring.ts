import { createHash } from 'node:crypto';

import type { MatchFactor, MatchFactorKey } from '@talentflow/types';

import { embeddingTokens, tokenLabel } from '@/modules/ai/embedding-provider';

/**
 * Pure parts of matching (Phase 6 / Module 1): the text each record is
 * embedded from, and the explainable score. No I/O, so every rule is unit
 * tested.
 */

// ---------------------------------------------------------------------------
// Embedding documents
// ---------------------------------------------------------------------------

export interface CandidateDocumentInput {
  headline: string | null;
  summary: string | null;
  currentTitle: string | null;
  currentCompany: string | null;
  locationCity: string | null;
  locationState: string | null;
  locationCountry: string | null;
  totalExperienceMonths: number | null;
  skills: { name: string; years: number | null }[];
  experiences: { title: string; company: string; description: string | null }[];
  educations: { degree: string | null; fieldOfStudy: string | null; institution: string }[];
  resumeText: string | null;
}

export interface JobDocumentInput {
  title: string;
  description: string | null;
  requirements: string | null;
  responsibilities: string | null;
  jobType: string;
  remoteType: string;
  locationCity: string | null;
  locationState: string | null;
  locationCountry: string | null;
  minExperienceYears: number | null;
  maxExperienceYears: number | null;
  skills: { name: string; required: boolean }[];
}

const join = (...parts: (string | null | undefined)[]) => parts.filter((part) => part && part.trim()).join(', ');

/**
 * Profile text for embedding. Leaves out names, email addresses, phone numbers
 * and links: they carry no signal for fit and should not leave the platform.
 */
export function candidateDocument(input: CandidateDocumentInput): string {
  const lines = [
    join(input.currentTitle, input.currentCompany ? `at ${input.currentCompany}` : null),
    input.headline,
    input.totalExperienceMonths ? `${Math.round(input.totalExperienceMonths / 12)} years of experience` : null,
    join(input.locationCity, input.locationState, input.locationCountry),
    input.skills.length ? `Skills: ${input.skills.map((skill) => (skill.years ? `${skill.name} (${skill.years}y)` : skill.name)).join(', ')}` : null,
    input.summary,
    ...input.experiences.slice(0, 6).map((experience) => join(`${experience.title} at ${experience.company}`, experience.description?.slice(0, 600))),
    ...input.educations.slice(0, 3).map((education) => join(education.degree, education.fieldOfStudy, education.institution)),
    input.resumeText ? scrubContactDetails(input.resumeText).slice(0, 6000) : null,
  ];
  return lines.filter((line): line is string => Boolean(line && line.trim())).join('\n').slice(0, 12_000);
}

export function jobDocument(input: JobDocumentInput): string {
  const required = input.skills.filter((skill) => skill.required).map((skill) => skill.name);
  const nice = input.skills.filter((skill) => !skill.required).map((skill) => skill.name);
  const experience =
    input.minExperienceYears !== null || input.maxExperienceYears !== null
      ? `${input.minExperienceYears ?? 0}${input.maxExperienceYears !== null ? `–${input.maxExperienceYears}` : '+'} years of experience`
      : null;
  const lines = [
    input.title,
    join(input.jobType.replace(/_/g, ' ').toLowerCase(), input.remoteType.toLowerCase(), join(input.locationCity, input.locationState, input.locationCountry)),
    experience,
    required.length ? `Required skills: ${required.join(', ')}` : null,
    nice.length ? `Nice to have: ${nice.join(', ')}` : null,
    input.description,
    input.responsibilities,
    input.requirements,
  ];
  return lines.filter((line): line is string => Boolean(line && line.trim())).join('\n').slice(0, 12_000);
}

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const PHONE_RE = /\+?\d[\d ().-]{7,}\d/g;
const URL_RE = /https?:\/\/\S+/gi;

export function scrubContactDetails(text: string): string {
  return text.replace(EMAIL_RE, ' ').replace(URL_RE, ' ').replace(PHONE_RE, ' ').replace(/[ \t]{2,}/g, ' ');
}

export function contentHash(document: string, model: string): string {
  return createHash('sha256').update(`${model}\n${document}`).digest('hex');
}

// ---------------------------------------------------------------------------
// Scoring
// ---------------------------------------------------------------------------

export interface ScoreJob {
  remoteType: string;
  locationCity: string | null;
  locationState: string | null;
  locationCountry: string | null;
  minExperienceYears: number | null;
  maxExperienceYears: number | null;
  workAuthorizations: string[];
  skills: { name: string; required: boolean; minYears: number | null }[];
}

export interface ScoreCandidate {
  locationCity: string | null;
  locationState: string | null;
  locationCountry: string | null;
  willingToRelocate: boolean;
  totalExperienceMonths: number | null;
  workAuthorization: string | null;
  skills: { name: string; years: number | null }[];
}

export interface ScoreResult {
  score: number;
  factors: MatchFactor[];
  matchedSkills: string[];
  missingSkills: string[];
  flags: string[];
}

/** Base weights; factors that cannot be judged (no data) drop out and the rest are rescaled. */
export const FACTOR_WEIGHTS: Record<MatchFactorKey, number> = {
  semantic: 0.35,
  skills: 0.35,
  experience: 0.15,
  location: 0.1,
  authorization: 0.05,
};

const WORK_AUTH_LABELS: Record<string, string> = {
  CITIZEN: 'citizen',
  PERMANENT_RESIDENT: 'permanent resident',
  WORK_VISA: 'work visa',
  STUDENT_VISA: 'student visa',
  REQUIRES_SPONSORSHIP: 'requires sponsorship',
  OTHER: 'other',
};

function same(a: string | null, b: string | null): boolean {
  return Boolean(a && b && a.trim().toLowerCase() === b.trim().toLowerCase());
}

const clamp = (value: number) => Math.max(0, Math.min(1, value));

/**
 * Maps a cosine similarity to 0–1. Local hashing vectors and model embeddings
 * live on different scales, so each has its own floor and ceiling.
 */
export function semanticScore(similarity: number, provider: 'openai' | 'local'): number {
  const [floor, ceiling] = provider === 'openai' ? [0.2, 0.65] : [0.02, 0.45];
  return clamp((similarity - floor) / (ceiling - floor));
}

export function scoreMatch(job: ScoreJob, candidate: ScoreCandidate, semantic: { similarity: number; provider: 'openai' | 'local' } | null): ScoreResult {
  const factors: MatchFactor[] = [];
  const flags: string[] = [];

  // Semantic fit.
  if (semantic) {
    const value = semanticScore(semantic.similarity, semantic.provider);
    factors.push({
      key: 'semantic',
      score: value,
      weight: FACTOR_WEIGHTS.semantic,
      detail: value >= 0.7 ? 'Profile reads close to the job' : value >= 0.4 ? 'Profile partly overlaps the job' : 'Profile reads differently from the job',
    });
  }

  // Skills: required skills count double, minimum years count when known.
  const candidateSkills = new Map(candidate.skills.map((skill) => [skill.name.toLowerCase(), skill]));
  const matchedSkills: string[] = [];
  const missingSkills: string[] = [];
  if (job.skills.length) {
    let earned = 0;
    let possible = 0;
    let requiredMissing = 0;
    for (const skill of job.skills) {
      const weight = skill.required ? 2 : 1;
      possible += weight;
      const held = candidateSkills.get(skill.name.toLowerCase());
      if (!held) {
        missingSkills.push(skill.name);
        if (skill.required) requiredMissing += 1;
        continue;
      }
      matchedSkills.push(skill.name);
      const yearsFactor = skill.minYears && held.years !== null ? clamp(held.years / skill.minYears) : 1;
      earned += weight * (0.5 + 0.5 * yearsFactor);
    }
    const required = job.skills.filter((skill) => skill.required).length;
    factors.push({
      key: 'skills',
      score: clamp(earned / possible),
      weight: FACTOR_WEIGHTS.skills,
      detail: `Has ${matchedSkills.length} of ${job.skills.length} skills${required ? ` (${required - requiredMissing} of ${required} required)` : ''}`,
    });
  }

  // Experience.
  if ((job.minExperienceYears !== null || job.maxExperienceYears !== null) && candidate.totalExperienceMonths !== null) {
    const years = Math.round((candidate.totalExperienceMonths / 12) * 10) / 10;
    const min = job.minExperienceYears ?? 0;
    const max = job.maxExperienceYears;
    let value = 1;
    if (years < min) value = clamp(1 - (min - years) / Math.max(2, min));
    else if (max !== null && years > max) value = clamp(1 - (years - max) / Math.max(4, max)) * 0.4 + 0.5;
    const range = max !== null ? `${min}–${max}` : `${min}+`;
    factors.push({ key: 'experience', score: value, weight: FACTOR_WEIGHTS.experience, detail: `${years} years (job asks ${range})` });
  }

  // Location.
  if (job.remoteType === 'REMOTE') {
    factors.push({ key: 'location', score: 1, weight: FACTOR_WEIGHTS.location, detail: 'Remote role' });
  } else if (job.locationCity || job.locationCountry) {
    const place = [candidate.locationCity, candidate.locationCountry].filter(Boolean).join(', ');
    let value: number;
    let detail: string;
    if (same(job.locationCity, candidate.locationCity)) [value, detail] = [1, `Same city (${candidate.locationCity})`];
    else if (same(job.locationState, candidate.locationState)) [value, detail] = [0.75, `Same state (${candidate.locationState})`];
    else if (candidate.willingToRelocate) [value, detail] = [0.65, `Willing to relocate${place ? ` from ${place}` : ''}`];
    else if (same(job.locationCountry, candidate.locationCountry)) [value, detail] = [0.5, `Same country (${candidate.locationCountry})`];
    else if (!candidate.locationCity && !candidate.locationCountry) [value, detail] = [0.5, 'Location unknown'];
    else [value, detail] = [job.remoteType === 'HYBRID' ? 0.25 : 0.15, `Based in ${place}`];
    factors.push({ key: 'location', score: value, weight: FACTOR_WEIGHTS.location, detail });
  }

  // Work authorisation: a stated list the candidate is not on is a hard gap.
  if (job.workAuthorizations.length) {
    const auth = candidate.workAuthorization;
    if (!auth || auth === 'UNKNOWN') {
      factors.push({ key: 'authorization', score: 0.5, weight: FACTOR_WEIGHTS.authorization, detail: 'Work authorisation unknown' });
    } else if (job.workAuthorizations.includes(auth)) {
      factors.push({ key: 'authorization', score: 1, weight: FACTOR_WEIGHTS.authorization, detail: `Accepted (${WORK_AUTH_LABELS[auth] ?? auth})` });
    } else {
      factors.push({ key: 'authorization', score: 0, weight: FACTOR_WEIGHTS.authorization, detail: `Not accepted (${WORK_AUTH_LABELS[auth] ?? auth})` });
      flags.push(`Work authorisation not accepted: ${WORK_AUTH_LABELS[auth] ?? auth}`);
    }
  }

  const totalWeight = factors.reduce((sum, factor) => sum + factor.weight, 0);
  const rescaled = factors.map((factor) => ({
    ...factor,
    score: Math.round(factor.score * 100) / 100,
    weight: totalWeight > 0 ? Math.round((factor.weight / totalWeight) * 100) / 100 : 0,
  }));
  let score = totalWeight > 0 ? (factors.reduce((sum, factor) => sum + factor.score * factor.weight, 0) / totalWeight) * 100 : 0;
  if (flags.length) score = Math.min(score, 49);
  const required = job.skills.filter((skill) => skill.required).map((skill) => skill.name);
  if (required.length && required.every((name) => missingSkills.includes(name))) score = Math.min(score, 39);

  return { score: Math.round(score), factors: rescaled, matchedSkills, missingSkills, flags };
}

/**
 * Query terms a profile contains, for "why this result" in semantic search:
 * skills under their proper name, other words as the user typed them.
 */
export function matchedTerms(query: string, profileTokens: Set<string>): string[] {
  const out: string[] = [];
  const add = (label: string) => {
    if (label && !out.includes(label)) out.push(label);
  };
  for (const token of embeddingTokens(query)) {
    if (token.startsWith('skill:') && profileTokens.has(token)) add(tokenLabel(token));
  }
  for (const word of query.split(/[\s,;/]+/)) {
    const tokens = embeddingTokens(word);
    if (!tokens.length || tokens.some((token) => token.startsWith('skill:'))) continue;
    if (tokens.some((token) => profileTokens.has(token))) add(word.toLowerCase().replace(/[^\p{L}\p{N}+#.-]/gu, ''));
  }
  return out.slice(0, 8);
}
