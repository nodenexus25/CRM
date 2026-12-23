import {
  SENIORITY_LABELS,
  type GeneratedJobDescription,
  type GenerateJobDescriptionRequest,
  type JdTone,
} from '@talentflow/types';
import { z } from 'zod';

import { LlmUnusableAnswerError, parseJsonAnswer } from '@/modules/ai/llm-provider';
import { cleanText, UNTRUSTED_DATA_RULE, untrustedBlock } from '@/modules/ai/prompt-safety';

/**
 * Job-description writer (Phase 6 / Module 2). Pure: prompt, answer
 * validation, the offline template and the inclusive-language check. The
 * service decides which one runs.
 */

export type JdBrief = GenerateJobDescriptionRequest;

const LIST_MAX = 10;
const ITEM_MAX = 300;

/** JSON schema for structured output (Anthropic) and the shape described in the prompt (OpenAI). */
export const JD_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['summary', 'responsibilities', 'requirements', 'niceToHave', 'benefits'],
  properties: {
    summary: { type: 'string', description: 'Two or three short paragraphs about the role, separated by a blank line.' },
    responsibilities: { type: 'array', items: { type: 'string' } },
    requirements: { type: 'array', items: { type: 'string' } },
    niceToHave: { type: 'array', items: { type: 'string' } },
    benefits: { type: 'array', items: { type: 'string' } },
  },
} as const;

const TONE_RULES: Record<JdTone, string> = {
  professional: 'Write in a clear, professional voice.',
  friendly: 'Write in a warm, welcoming voice, addressing the reader as "you".',
  concise: 'Be brief: a one-paragraph summary and no more than six bullets per list.',
};

const JD_SYSTEM_PROMPT = [
  'You write job advertisements for a recruiting team. You draft; a recruiter reviews and edits before anything is published.',
  'Use only facts from the brief. Never invent pay, benefits, perks, company facts, client names, locations or numbers.',
  'List benefits only if the brief states them; otherwise return an empty benefits list.',
  'Use inclusive, gender-neutral language. Never ask for or imply a preference about age, gender, ethnicity, nationality, religion, ' +
    'caste, marital or family status, disability, health or appearance. Do not use phrases such as "young", "digital native", ' +
    '"native speaker", "rockstar" or "ninja". Ask for fluency in a language rather than native speakers.',
  'Requirements describe skills and experience needed to do the job, each as one short bullet without a leading dash.',
  'Write 4–8 responsibilities and 4–8 requirements. Plain text only: no markdown, headings or emoji.',
  UNTRUSTED_DATA_RULE,
].join(' ');

export function jdSystemPrompt(tone: JdTone): string {
  return `${JD_SYSTEM_PROMPT} ${TONE_RULES[tone]}`;
}

/** The brief as prompt text. Structured fields are listed; free text goes in tagged blocks. */
export function jdPrompt(brief: JdBrief): string {
  const facts = [
    `Job title: ${oneLine(brief.title)}`,
    brief.seniority ? `Seniority: ${SENIORITY_LABELS[brief.seniority]}` : null,
    brief.jobType ? `Employment type: ${humanise(brief.jobType)}` : null,
    brief.remoteType ? `Work arrangement: ${humanise(brief.remoteType)}` : null,
    brief.location ? `Location: ${oneLine(brief.location)}` : null,
    experienceLine(brief),
    brief.skills.length ? `Required skills: ${brief.skills.map(oneLine).join(', ')}` : null,
    brief.niceToHave.length ? `Nice-to-have skills: ${brief.niceToHave.map(oneLine).join(', ')}` : null,
    brief.companyName ? `Hiring company: ${oneLine(brief.companyName)}` : 'Hiring company: not named (write "we" / "our client" without inventing a name)',
  ].filter(Boolean);
  const blocks = [
    brief.aboutCompany ? untrustedBlock('about_company', brief.aboutCompany, 2000) : null,
    brief.notes ? untrustedBlock('recruiter_notes', brief.notes, 4000) : null,
  ].filter(Boolean);
  return [
    'Write a job advertisement from this brief.',
    '',
    ...facts,
    ...(blocks.length ? ['', ...blocks] : []),
    '',
    'Reply with JSON only, in this shape:',
    '{"summary": string, "responsibilities": string[], "requirements": string[], "niceToHave": string[], "benefits": string[]}',
  ].join('\n');
}

const answerSchema = z.object({
  summary: z.string().min(20),
  responsibilities: z.array(z.string()).min(1),
  requirements: z.array(z.string()).min(1),
  niceToHave: z.array(z.string()).default([]),
  benefits: z.array(z.string()).default([]),
});

/** Validates and tidies a model answer. Throws `LlmUnusableAnswerError` so the template takes over. */
export function parseJdAnswer(text: string): GeneratedJobDescription {
  const parsed = answerSchema.safeParse(parseJsonAnswer(text));
  if (!parsed.success) throw new LlmUnusableAnswerError('The job description did not match the expected shape.');
  const draft = {
    summary: cleanText(stripMarkdown(parsed.data.summary), 3000),
    responsibilities: tidyList(parsed.data.responsibilities),
    requirements: tidyList(parsed.data.requirements),
    niceToHave: tidyList(parsed.data.niceToHave),
    benefits: tidyList(parsed.data.benefits),
  };
  if (!draft.responsibilities.length || !draft.requirements.length) {
    throw new LlmUnusableAnswerError('The job description had empty lists.');
  }
  return draft;
}

// ---------------------------------------------------------------------------
// Offline template
// ---------------------------------------------------------------------------

const SENIORITY_SCOPE: Record<NonNullable<JdBrief['seniority']>, string> = {
  entry: 'learn quickly alongside experienced colleagues',
  mid: 'own your work from start to finish',
  senior: 'lead work end to end and raise the bar for the team',
  lead: 'set direction, guide others and own outcomes across the team',
  executive: 'set strategy, build the organisation and own results',
};

/**
 * A complete, plain draft without a model. It says nothing the brief does not:
 * no benefits, no invented company facts.
 */
export function templateJd(brief: JdBrief): GeneratedJobDescription {
  const title = oneLine(brief.title);
  const company = brief.companyName ? oneLine(brief.companyName) : null;
  const level = brief.seniority ? `${SENIORITY_LABELS[brief.seniority].toLowerCase()} ` : '';
  const where = placeLine(brief);
  const skills = brief.skills.map(oneLine);
  const nice = brief.niceToHave.map(oneLine);
  const you = brief.tone === 'friendly';

  const opening = company
    ? `${company} is hiring ${article(level || title)} ${level}${title}${where}.`
    : `We are hiring ${article(level || title)} ${level}${title}${where}.`;
  const scope = brief.seniority ? SENIORITY_SCOPE[brief.seniority] : 'own meaningful work and grow with the team';
  const middle = you
    ? `In this role you will ${scope}${skills.length ? `, working day to day with ${listText(skills.slice(0, 4))}` : ''}.`
    : `The person in this role will ${scope}${skills.length ? `, working day to day with ${listText(skills.slice(0, 4))}` : ''}.`;
  const about = brief.aboutCompany ? cleanText(stripMarkdown(brief.aboutCompany), 800) : null;
  const summary = brief.tone === 'concise' ? `${opening} ${middle}` : [opening + ' ' + middle, about].filter(Boolean).join('\n\n');

  const responsibilities = [
    skills.length ? `Deliver ${title.toLowerCase()} work using ${listText(skills.slice(0, 3))}` : `Deliver the day-to-day work of the ${title} role`,
    'Plan and prioritise your work with the team and stakeholders',
    'Keep quality high through reviews, testing and clear documentation',
    brief.seniority === 'lead' || brief.seniority === 'executive' ? 'Guide and develop the people around you' : 'Share knowledge and help colleagues succeed',
    'Spot problems early and propose practical improvements',
  ];

  const requirements = [
    experienceRequirement(brief),
    ...skills.slice(0, 6).map((skill) => `Hands-on experience with ${skill}`),
    'Clear written and spoken communication',
    'Comfortable working with others to solve problems',
  ].filter((line): line is string => Boolean(line));

  const limit = brief.tone === 'concise' ? 6 : LIST_MAX;
  return {
    summary: cleanText(summary, 3000),
    responsibilities: responsibilities.slice(0, limit),
    requirements: requirements.slice(0, limit),
    niceToHave: nice.slice(0, limit).map((skill) => `Experience with ${skill}`),
    benefits: [],
  };
}

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

/** The draft as text for the job form's description, requirements and responsibilities. */
export function jdFields(draft: GeneratedJobDescription): { description: string; requirements: string; responsibilities: string } {
  const bullets = (items: string[]) => items.map((item) => `- ${item}`).join('\n');
  const description = [draft.summary, draft.benefits.length ? `What we offer:\n${bullets(draft.benefits)}` : null].filter(Boolean).join('\n\n');
  const requirements = [bullets(draft.requirements), draft.niceToHave.length ? `Nice to have:\n${bullets(draft.niceToHave)}` : null].filter(Boolean).join('\n\n');
  return { description, requirements, responsibilities: bullets(draft.responsibilities) };
}

// ---------------------------------------------------------------------------
// Inclusive-language check
// ---------------------------------------------------------------------------

const EXCLUSIONARY_TERMS: { pattern: RegExp; term: string; suggestion: string }[] = [
  { pattern: /\brock ?stars?\b/i, term: 'rockstar', suggestion: 'expert' },
  { pattern: /\bninjas?\b/i, term: 'ninja', suggestion: 'skilled' },
  { pattern: /\bgurus?\b/i, term: 'guru', suggestion: 'specialist' },
  { pattern: /\byoung\b/i, term: 'young', suggestion: 'describe the skills you need instead of age' },
  { pattern: /\bdigital natives?\b/i, term: 'digital native', suggestion: 'comfortable with digital tools' },
  { pattern: /\bnative (english|hindi|[a-z]+) speakers?\b/i, term: 'native speaker', suggestion: 'fluent in the language' },
  { pattern: /\b(he|she) (will|must|should|is)\b/i, term: 'he / she', suggestion: 'you or they' },
  { pattern: /\bmanpower\b/i, term: 'manpower', suggestion: 'staffing or workforce' },
  { pattern: /\b(chairman|salesman|salesmen|foreman)\b/i, term: 'gendered job title', suggestion: 'chair, salesperson, supervisor' },
  { pattern: /\b(recent graduates? only|fresh graduates? only)\b/i, term: 'graduates only', suggestion: 'describe the experience level instead' },
  { pattern: /\b(male|female) candidates?\b/i, term: 'gender preference', suggestion: 'remove; hire on skills' },
  { pattern: /\b(age|aged) (limit|below|under|between)\b/i, term: 'age limit', suggestion: 'remove unless the law requires it' },
  { pattern: /\b(unmarried|married) (only|candidates?)\b/i, term: 'marital status', suggestion: 'remove' },
];

/** Phrases a reviewer may want to change, with a suggestion each. Advisory only. */
export function inclusiveLanguageWarnings(text: string): string[] {
  const warnings: string[] = [];
  for (const rule of EXCLUSIONARY_TERMS) {
    const match = rule.pattern.exec(text);
    if (match) warnings.push(`"${match[0]}" (${rule.term}): try ${rule.suggestion}.`);
  }
  return warnings;
}

// ---------------------------------------------------------------------------

function oneLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim().slice(0, 200);
}

function humanise(value: string): string {
  return value.replace(/_/g, ' ').toLowerCase();
}

function stripMarkdown(value: string): string {
  return value
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1');
}

function tidyList(items: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const item = cleanText(stripMarkdown(raw).replace(/^\s*(?:[-*•]|\d+[.)])\s*/, ''), ITEM_MAX).replace(/[.;]\s*$/, '');
    const key = item.toLowerCase();
    if (!item || seen.has(key)) continue;
    seen.add(key);
    out.push(item);
    if (out.length >= LIST_MAX) break;
  }
  return out;
}

function experienceLine(brief: JdBrief): string | null {
  const { minExperienceYears: min, maxExperienceYears: max } = brief;
  if (min === undefined && max === undefined) return null;
  if (min !== undefined && max !== undefined) return `Experience: ${min}–${max} years`;
  return min !== undefined ? `Experience: at least ${min} years` : `Experience: up to ${max} years`;
}

function experienceRequirement(brief: JdBrief): string | null {
  const { minExperienceYears: min, maxExperienceYears: max } = brief;
  if (min !== undefined && min > 0) return `${min}+ years of relevant experience`;
  if (max !== undefined && (min === undefined || min === 0)) return 'Some relevant experience, through work, study or projects';
  return null;
}

function placeLine(brief: JdBrief): string {
  if (brief.remoteType === 'REMOTE') return brief.location ? ` (remote, ${oneLine(brief.location)})` : ' (remote)';
  if (brief.remoteType === 'HYBRID') return brief.location ? ` in ${oneLine(brief.location)} (hybrid)` : ' (hybrid)';
  return brief.location ? ` in ${oneLine(brief.location)}` : '';
}

function article(next: string): string {
  return /^[aeiou]/i.test(next.trim()) ? 'an' : 'a';
}

function listText(items: string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}
