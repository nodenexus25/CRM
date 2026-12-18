import { AVAILABILITY_LABELS, type Availability } from '@talentflow/types';

import { escapeHtml } from '@/infra/pdf/pdf-renderer.service';

/**
 * The branded candidate profile a client receives on submission (Phase 4,
 * Module 0 #6). Pure: data in, HTML out, so the hide-contact guarantees can be
 * unit-tested without a browser.
 *
 * The document is built from the candidate's *structured* record, not from
 * the uploaded résumé file. Contact details cannot be reliably removed from
 * free-form résumé text, and the hide-contact promise is the reason this
 * document exists — so when it is on, contact fields are never emitted and
 * every free-text field is additionally scrubbed of anything that looks like
 * an email address, phone number or profile link.
 */

export interface SubmissionDocumentData {
  workspace: { name: string; brandColor: string };
  job: { title: string; referenceCode: string };
  clientName: string | null;
  submittedBy: string | null;
  /** Already formatted in the workspace timezone. */
  submittedOn: string;
  note: string | null;
  hideContact: boolean;
  candidate: {
    fullName: string;
    headline: string | null;
    currentTitle: string | null;
    currentCompany: string | null;
    location: string | null;
    totalExperienceMonths: number | null;
    availability: Availability | null;
    noticePeriodDays: number | null;
    summary: string | null;
    emails: string[];
    phones: string[];
    links: string[];
  };
  experiences: {
    title: string;
    company: string;
    location: string | null;
    period: string;
    description: string | null;
  }[];
  educations: { institution: string; qualification: string | null; period: string }[];
  skills: string[];
  certifications: { name: string; issuer: string | null }[];
  languages: string[];
}

const REDACTED = '[contact details removed]';
const EMAIL_PATTERN = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const URL_PATTERN = /\b(?:https?:\/\/|www\.)\S+|\b(?:linkedin\.com|github\.com|wa\.me|t\.me)\/\S*/gi;
/** A run of digits and phone punctuation; kept only when it has < 9 digits (dates, years). */
const PHONE_CANDIDATE = /\+?\(?\d[\d\s().-]{6,}\d/g;

/** Removes contact details from free text, including the candidate's own known ones. */
export function scrubContactDetails(text: string, known: { emails: string[]; phones: string[] }): string {
  let result = text;
  for (const value of [...known.emails, ...known.phones]) {
    const trimmed = value.trim();
    if (trimmed.length >= 5) result = result.split(trimmed).join(REDACTED);
  }
  return result
    .replace(EMAIL_PATTERN, REDACTED)
    .replace(URL_PATTERN, REDACTED)
    .replace(PHONE_CANDIDATE, (match) => (match.replace(/\D/g, '').length >= 9 ? REDACTED : match));
}

export function renderSubmissionDocumentHtml(data: SubmissionDocumentData): string {
  const { candidate } = data;
  const known = { emails: candidate.emails, phones: candidate.phones };
  /** Every candidate-authored string passes through here. */
  const text = (value: string | null | undefined): string => {
    if (!value) return '';
    return escapeHtml(data.hideContact ? scrubContactDetails(value, known) : value);
  };
  const paragraphs = (value: string | null | undefined): string =>
    text(value)
      .split(/\n{2,}/)
      .map((block) => `<p>${block.replace(/\n/g, '<br/>')}</p>`)
      .join('');

  const brand = /^#[0-9a-fA-F]{6}$/.test(data.workspace.brandColor) ? data.workspace.brandColor : '#4F46E5';

  const facts: [string, string][] = [];
  if (candidate.currentTitle || candidate.currentCompany) {
    facts.push(['Current role', [candidate.currentTitle, candidate.currentCompany].filter(Boolean).join(' at ')]);
  }
  if (candidate.location) facts.push(['Location', candidate.location]);
  if (candidate.totalExperienceMonths) facts.push(['Experience', formatExperience(candidate.totalExperienceMonths)]);
  if (candidate.availability) facts.push(['Availability', AVAILABILITY_LABELS[candidate.availability]]);
  if (candidate.noticePeriodDays !== null) facts.push(['Notice period', `${candidate.noticePeriodDays} days`]);
  if (!data.hideContact) {
    if (candidate.emails.length) facts.push(['Email', candidate.emails.join(', ')]);
    if (candidate.phones.length) facts.push(['Phone', candidate.phones.join(', ')]);
    if (candidate.links.length) facts.push(['Links', candidate.links.join(' · ')]);
  }

  const section = (title: string, body: string): string =>
    body ? `<section><h2>${escapeHtml(title)}</h2>${body}</section>` : '';

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"/><title>${escapeHtml(candidate.fullName)}</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; font-family: -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #111827; font-size: 10.5pt; line-height: 1.5; }
  header { border-bottom: 3px solid ${brand}; padding-bottom: 10px; margin-bottom: 18px; display: flex; justify-content: space-between; align-items: flex-end; }
  .wordmark { font-size: 15pt; font-weight: 700; color: ${brand}; }
  .meta { text-align: right; font-size: 8.5pt; color: #6b7280; }
  h1 { font-size: 20pt; margin: 0 0 2px; }
  .headline { color: #4b5563; margin: 0 0 14px; font-size: 11pt; }
  .facts { display: grid; grid-template-columns: 120px 1fr; gap: 3px 12px; margin: 0 0 16px; font-size: 9.5pt; }
  .facts dt { color: #6b7280; } .facts dd { margin: 0; }
  section { margin-top: 16px; page-break-inside: auto; }
  h2 { font-size: 10pt; text-transform: uppercase; letter-spacing: 0.06em; color: ${brand}; border-bottom: 1px solid #e5e7eb; padding-bottom: 3px; margin: 0 0 8px; }
  .item { margin-bottom: 10px; page-break-inside: avoid; }
  .item-head { display: flex; justify-content: space-between; gap: 12px; }
  .item-title { font-weight: 600; } .item-sub { color: #4b5563; } .period { color: #6b7280; font-size: 9pt; white-space: nowrap; }
  .chips span { display: inline-block; border: 1px solid #d1d5db; border-radius: 10px; padding: 1px 8px; margin: 0 4px 4px 0; font-size: 9pt; }
  .note { background: #f9fafb; border-left: 3px solid ${brand}; padding: 8px 12px; margin-bottom: 16px; }
  .confidential { margin-top: 24px; font-size: 8pt; color: #9ca3af; }
  p { margin: 0 0 6px; }
</style></head>
<body>
  <header>
    <div class="wordmark">${escapeHtml(data.workspace.name)}</div>
    <div class="meta">
      Candidate profile for ${escapeHtml(data.job.title)} (${escapeHtml(data.job.referenceCode)})<br/>
      ${data.clientName ? `Prepared for ${escapeHtml(data.clientName)} · ` : ''}${escapeHtml(data.submittedOn)}
    </div>
  </header>

  <h1>${escapeHtml(candidate.fullName)}</h1>
  ${candidate.headline ? `<p class="headline">${text(candidate.headline)}</p>` : ''}

  ${data.note ? `<div class="note"><strong>Recruiter note</strong>${paragraphs(data.note)}</div>` : ''}

  ${facts.length ? `<dl class="facts">${facts.map(([k, v]) => `<dt>${escapeHtml(k)}</dt><dd>${text(v)}</dd>`).join('')}</dl>` : ''}

  ${section('Summary', paragraphs(candidate.summary))}

  ${section(
    'Experience',
    data.experiences
      .map(
        (e) => `<div class="item"><div class="item-head"><div><span class="item-title">${text(e.title)}</span>
          <span class="item-sub"> · ${text(e.company)}${e.location ? `, ${text(e.location)}` : ''}</span></div>
          <span class="period">${escapeHtml(e.period)}</span></div>${paragraphs(e.description)}</div>`,
      )
      .join(''),
  )}

  ${section(
    'Education',
    data.educations
      .map(
        (e) => `<div class="item"><div class="item-head"><div><span class="item-title">${text(e.institution)}</span>
          ${e.qualification ? `<span class="item-sub"> · ${text(e.qualification)}</span>` : ''}</div>
          <span class="period">${escapeHtml(e.period)}</span></div></div>`,
      )
      .join(''),
  )}

  ${section('Skills', data.skills.length ? `<div class="chips">${data.skills.map((s) => `<span>${text(s)}</span>`).join('')}</div>` : '')}
  ${section(
    'Certifications',
    data.certifications.map((c) => `<p>${text(c.name)}${c.issuer ? ` — ${text(c.issuer)}` : ''}</p>`).join(''),
  )}
  ${section('Languages', data.languages.length ? `<p>${data.languages.map(text).join(' · ')}</p>` : '')}

  <p class="confidential">
    Presented by ${escapeHtml(data.workspace.name)}${data.submittedBy ? ` (${escapeHtml(data.submittedBy)})` : ''}.
    Confidential — shared for the purpose of this vacancy only.${
      data.hideContact ? ` Please arrange all contact with the candidate through ${escapeHtml(data.workspace.name)}.` : ''
    }
  </p>
</body></html>`;
}

function formatExperience(months: number): string {
  const years = Math.floor(months / 12);
  const rest = months % 12;
  if (years === 0) return `${rest} month${rest === 1 ? '' : 's'}`;
  return rest ? `${years} yr ${rest} mo` : `${years} year${years === 1 ? '' : 's'}`;
}
