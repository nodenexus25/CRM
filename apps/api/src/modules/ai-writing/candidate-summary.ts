import type { CandidateSummaryContent } from '@talentflow/types';
import { z } from 'zod';

import { LlmUnusableAnswerError, parseJsonAnswer } from '@/modules/ai/llm-provider';
import { cleanText, UNTRUSTED_DATA_RULE, untrustedBlock } from '@/modules/ai/prompt-safety';
import { candidateDocument, contentHash, type CandidateDocumentInput } from '@/modules/matching/match-scoring';

/**
 * Candidate summary (Phase 6 / Module 2). Pure: what the model reads, the
 * answer check and the offline summary.
 *
 * The model reads the same contact-free profile text matching embeds
 * (`candidateDocument`): no name, email, phone or links. The summary is for
 * a recruiter skimming the profile; it describes work, never the person.
 */

export const SUMMARY_VERSION = 'summary-v1';

export interface SummaryExperience {
  title: string;
  company: string;
  startDate: Date | null;
  endDate: Date | null;
  isCurrent: boolean;
  description: string | null;
}

export interface CandidateSummaryInput extends Omit<CandidateDocumentInput, 'experiences'> {
  experiences: SummaryExperience[];
  certifications: string[];
}

export function summaryDocument(input: CandidateSummaryInput): string {
  const document = candidateDocument({
    ...input,
    experiences: input.experiences.map((experience) => ({
      title: experience.title,
      company: `${experience.company}${tenureText(experience)}`,
      description: experience.description,
    })),
  });
  return input.certifications.length ? `${document}\nCertifications: ${input.certifications.slice(0, 10).join(', ')}` : document;
}

/** Hash of what the summary is written from: a change to the profile marks the summary stale. */
export function summaryHash(input: CandidateSummaryInput): string {
  return contentHash(summaryDocument(input), SUMMARY_VERSION);
}

export const SUMMARY_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['headline', 'summary', 'strengths', 'considerations'],
  properties: {
    headline: { type: 'string', description: 'One line, at most 120 characters.' },
    summary: { type: 'string', description: 'Two to four sentences.' },
    strengths: { type: 'array', items: { type: 'string' } },
    considerations: { type: 'array', items: { type: 'string' } },
  },
} as const;

export const SUMMARY_SYSTEM_PROMPT = [
  'You summarise candidate profiles for recruiters. A recruiter reads your summary before deciding whom to call.',
  'Use only what the profile says. Do not guess or embellish; if something is unclear, say so as a consideration.',
  'Describe the work, never the person: do not mention or infer age, gender, ethnicity, nationality, religion, caste, ' +
    'marital or family status, disability, health or appearance, even if the profile hints at them.',
  'Headline: current or most recent role, years of experience and two or three core skills, at most 120 characters.',
  'Summary: two to four plain sentences. Strengths: two to five short bullets backed by the profile. ' +
    'Considerations: up to four things to confirm on a call, such as gaps between roles, short tenures, ' +
    'skills listed without supporting experience, or missing dates. Plain text, no markdown.',
  UNTRUSTED_DATA_RULE,
].join(' ');

export function summaryPrompt(input: CandidateSummaryInput): string {
  return [
    'Summarise this candidate profile.',
    '',
    untrustedBlock('profile', summaryDocument(input), 14_000),
    '',
    'Reply with JSON only, in this shape:',
    '{"headline": string, "summary": string, "strengths": string[], "considerations": string[]}',
  ].join('\n');
}

const answerSchema = z.object({
  headline: z.string().min(3),
  summary: z.string().min(10),
  strengths: z.array(z.string()).default([]),
  considerations: z.array(z.string()).default([]),
});

export function parseSummaryAnswer(text: string): CandidateSummaryContent {
  const parsed = answerSchema.safeParse(parseJsonAnswer(text));
  if (!parsed.success) throw new LlmUnusableAnswerError('The summary did not match the expected shape.');
  return {
    headline: cleanText(parsed.data.headline.replace(/\s+/g, ' '), 160),
    summary: cleanText(parsed.data.summary, 1200),
    strengths: tidy(parsed.data.strengths, 5),
    considerations: tidy(parsed.data.considerations, 4),
  };
}

// ---------------------------------------------------------------------------
// Offline summary
// ---------------------------------------------------------------------------

const SHORT_TENURE_MONTHS = 12;
const GAP_MONTHS = 6;

/** A factual summary from the structured profile, without a model. */
export function heuristicSummary(input: CandidateSummaryInput, now = new Date()): CandidateSummaryContent {
  const experiences = [...input.experiences].sort((a, b) => (b.startDate?.getTime() ?? 0) - (a.startDate?.getTime() ?? 0));
  const latest = experiences[0] ?? null;
  const title = input.currentTitle ?? latest?.title ?? null;
  const company = input.currentCompany ?? latest?.company ?? null;
  const years = input.totalExperienceMonths ? Math.round(input.totalExperienceMonths / 12) : null;
  const skills = [...input.skills].sort((a, b) => (b.years ?? 0) - (a.years ?? 0) || a.name.localeCompare(b.name));
  const core = skills.slice(0, 3).map((skill) => skill.name);
  const location = [input.locationCity, input.locationState, input.locationCountry].filter(Boolean).join(', ');

  const headline =
    [title ?? 'Candidate', years ? `${years} ${years === 1 ? 'year' : 'years'}` : null, core.length ? core.join(', ') : null]
      .filter(Boolean)
      .join(', ')
      .slice(0, 120) || 'Candidate profile';

  const sentences = [
    title ? `${title}${company ? ` at ${company}` : ''}${location ? `, based in ${location}` : ''}.` : location ? `Based in ${location}.` : null,
    years ? `${years} ${years === 1 ? 'year' : 'years'} of experience${experiences.length > 1 ? ` across ${experiences.length} roles` : ''}.` : null,
    skills.length ? `Skills on the profile include ${listText(skills.slice(0, 6).map((skill) => skill.name))}.` : null,
    input.headline && input.headline !== title ? cleanText(input.headline, 200).replace(/[.]?$/, '.') : null,
  ].filter((line): line is string => Boolean(line));

  const strengths: string[] = [];
  for (const skill of skills.filter((entry) => (entry.years ?? 0) >= 2).slice(0, 3)) strengths.push(`${skill.name}: ${skill.years} years`);
  const longest = experiences.map((experience) => ({ experience, months: monthsIn(experience, now) })).sort((a, b) => b.months - a.months)[0];
  if (longest && longest.months >= 36) {
    strengths.push(`${Math.floor(longest.months / 12)} years as ${longest.experience.title} at ${longest.experience.company}`);
  }
  const degree = input.educations.find((education) => education.degree);
  if (degree?.degree) strengths.push([degree.degree, degree.fieldOfStudy].filter(Boolean).join(', '));
  if (input.certifications.length) strengths.push(`Certified: ${input.certifications.slice(0, 3).join(', ')}`);

  const considerations: string[] = [];
  if (!experiences.length) considerations.push('No work history on the profile; confirm experience on a call');
  if (!skills.length) considerations.push('No skills recorded yet');
  const undated = experiences.filter((experience) => !experience.startDate).length;
  if (undated) considerations.push(`${undated} ${undated === 1 ? 'role has' : 'roles have'} no dates`);
  const short = experiences.filter((experience) => experience.startDate && !experience.isCurrent && monthsIn(experience, now) < SHORT_TENURE_MONTHS);
  if (short.length >= 2) considerations.push(`${short.length} roles lasted under a year; worth asking why`);
  const gap = largestGap(experiences);
  if (gap && gap.months >= GAP_MONTHS) considerations.push(`About ${gap.months} months between ${gap.before} and ${gap.after}`);
  if (!input.resumeText) considerations.push('No parsed résumé on file');

  return {
    headline,
    summary: sentences.join(' ') || 'The profile has too little detail to summarise yet.',
    strengths: strengths.slice(0, 5),
    considerations: considerations.slice(0, 4),
  };
}

// ---------------------------------------------------------------------------

function monthsIn(experience: SummaryExperience, now: Date): number {
  if (!experience.startDate) return 0;
  const end = experience.isCurrent || !experience.endDate ? now : experience.endDate;
  return Math.max(0, Math.round((end.getTime() - experience.startDate.getTime()) / (30.44 * 86_400_000)));
}

function largestGap(experiences: SummaryExperience[]): { months: number; before: string; after: string } | null {
  const dated = experiences.filter((experience) => experience.startDate).sort((a, b) => a.startDate!.getTime() - b.startDate!.getTime());
  let best: { months: number; before: string; after: string } | null = null;
  for (let index = 1; index < dated.length; index += 1) {
    const previous = dated[index - 1]!;
    const next = dated[index]!;
    if (!previous.endDate || previous.isCurrent) continue;
    const months = Math.round((next.startDate!.getTime() - previous.endDate.getTime()) / (30.44 * 86_400_000));
    if (months > (best?.months ?? 0)) best = { months, before: previous.company, after: next.company };
  }
  return best;
}

function tenureText(experience: SummaryExperience): string {
  if (!experience.startDate) return '';
  const from = experience.startDate.toISOString().slice(0, 7);
  const to = experience.isCurrent ? 'present' : (experience.endDate?.toISOString().slice(0, 7) ?? 'unknown');
  return ` (${from} to ${to})`;
}

function tidy(items: string[], max: number): string[] {
  return items
    .map((item) => cleanText(item.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, ''), 240))
    .filter(Boolean)
    .slice(0, max);
}

function listText(items: string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}
