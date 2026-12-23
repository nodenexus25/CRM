import type { JobType, PublicCareersTenant, RemoteType } from '@talentflow/types';

/**
 * Pure formatting for the careers page and job feeds (Phase 6 / Module 3):
 * slugs, display text, schema.org `JobPosting` and the three feed formats.
 */

export interface PublicJobSource {
  id: string;
  slug: string;
  title: string;
  referenceCode: string;
  description: string | null;
  requirements: string | null;
  responsibilities: string | null;
  jobType: JobType;
  remoteType: RemoteType;
  locationCity: string | null;
  locationState: string | null;
  locationCountry: string | null;
  minExperienceYears: number | null;
  maxExperienceYears: number | null;
  currency: string;
  payRateMinCents: number | null;
  payRateMaxCents: number | null;
  rateType: string | null;
  publishedAt: Date | null;
  openedAt: Date | null;
  createdAt: Date;
  targetFillAt: Date | null;
}

export interface FeedContext {
  tenant: PublicCareersTenant;
  /** Absolute careers URL, e.g. https://app.example.com/careers/acme */
  careersUrl: string;
  showPay: boolean;
  now: Date;
}

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

/** "Senior Frontend Engineer" → "senior-frontend-engineer" (3–80 chars). */
export function slugify(value: string): string {
  const slug = value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 70)
    .replace(/-+$/g, '');
  return slug.length >= 3 ? slug : `job-${slug || 'opening'}`;
}

export function locationText(job: Pick<PublicJobSource, 'locationCity' | 'locationState' | 'locationCountry' | 'remoteType'>): string | null {
  const place = [job.locationCity, job.locationState, job.locationCountry].filter(Boolean).join(', ');
  if (job.remoteType === 'REMOTE') return place ? `Remote (${place})` : 'Remote';
  if (job.remoteType === 'HYBRID') return place ? `${place} (hybrid)` : 'Hybrid';
  return place || null;
}

export function experienceText(job: Pick<PublicJobSource, 'minExperienceYears' | 'maxExperienceYears'>): string | null {
  const { minExperienceYears: min, maxExperienceYears: max } = job;
  if (min === null && max === null) return null;
  if (min !== null && max !== null) return min === max ? `${min} years` : `${min}–${max} years`;
  return min !== null ? `${min}+ years` : `Up to ${max} years`;
}

const RATE_UNITS: Record<string, string> = { HOURLY: 'hour', DAILY: 'day', WEEKLY: 'week', MONTHLY: 'month', ANNUAL: 'year', YEARLY: 'year' };

export function payText(job: Pick<PublicJobSource, 'currency' | 'payRateMinCents' | 'payRateMaxCents' | 'rateType'>): string | null {
  const { payRateMinCents: min, payRateMaxCents: max } = job;
  if (min === null && max === null) return null;
  const format = (cents: number) => new Intl.NumberFormat('en', { style: 'currency', currency: job.currency, maximumFractionDigits: 0 }).format(cents / 100);
  const unit = job.rateType ? RATE_UNITS[job.rateType] : null;
  const range = min !== null && max !== null && min !== max ? `${format(min)} – ${format(max)}` : format((min ?? max) as number);
  return unit ? `${range} per ${unit}` : range;
}

export function postedAt(job: Pick<PublicJobSource, 'publishedAt' | 'openedAt' | 'createdAt'>): Date {
  return job.publishedAt ?? job.openedAt ?? job.createdAt;
}

/**
 * Plain job text → minimal HTML for feeds and JSON-LD: paragraphs, and lines
 * starting with "-", "*" or "•" as lists. Everything is escaped.
 */
export function textToHtml(text: string | null | undefined): string {
  if (!text?.trim()) return '';
  const blocks = text.replace(/\r\n/g, '\n').split(/\n{2,}/);
  return blocks
    .map((block) => {
      const lines = block.split('\n').map((line) => line.trim()).filter(Boolean);
      const bullets = lines.filter((line) => /^[-*•]\s+/.test(line));
      if (bullets.length && bullets.length === lines.length) {
        return `<ul>${bullets.map((line) => `<li>${escapeXml(line.replace(/^[-*•]\s+/, ''))}</li>`).join('')}</ul>`;
      }
      if (bullets.length && lines.length > 1 && !/^[-*•]\s+/.test(lines[0]!)) {
        const [heading, ...rest] = lines;
        if (rest.every((line) => /^[-*•]\s+/.test(line))) {
          return `<p><strong>${escapeXml(heading!)}</strong></p><ul>${rest.map((line) => `<li>${escapeXml(line.replace(/^[-*•]\s+/, ''))}</li>`).join('')}</ul>`;
        }
      }
      return `<p>${lines.map(escapeXml).join('<br>')}</p>`;
    })
    .join('');
}

export function jobHtml(job: Pick<PublicJobSource, 'description' | 'responsibilities' | 'requirements'>): string {
  return [
    textToHtml(job.description),
    job.responsibilities?.trim() ? `<h3>Responsibilities</h3>${textToHtml(job.responsibilities)}` : '',
    job.requirements?.trim() ? `<h3>Requirements</h3>${textToHtml(job.requirements)}` : '',
  ].join('');
}

export function jobUrl(context: Pick<FeedContext, 'careersUrl'>, job: Pick<PublicJobSource, 'slug'>): string {
  return `${context.careersUrl}/${encodeURIComponent(job.slug)}`;
}

// ---------------------------------------------------------------------------
// schema.org JobPosting
// ---------------------------------------------------------------------------

const EMPLOYMENT_TYPES: Record<JobType, string> = {
  FULL_TIME: 'FULL_TIME',
  PART_TIME: 'PART_TIME',
  CONTRACT: 'CONTRACTOR',
  CONTRACT_TO_HIRE: 'CONTRACTOR',
  C2C: 'CONTRACTOR',
  W2: 'CONTRACTOR',
  INTERNSHIP: 'INTERN',
};

const SALARY_UNITS: Record<string, string> = { HOURLY: 'HOUR', DAILY: 'DAY', WEEKLY: 'WEEK', MONTHLY: 'MONTH', ANNUAL: 'YEAR', YEARLY: 'YEAR' };

/** Google for Jobs structured data. Never includes pay unless the workspace publishes it. */
export function jobPostingJsonLd(job: PublicJobSource, context: FeedContext): Record<string, unknown> {
  const address = {
    '@type': 'PostalAddress',
    ...(job.locationCity ? { addressLocality: job.locationCity } : {}),
    ...(job.locationState ? { addressRegion: job.locationState } : {}),
    ...(job.locationCountry ? { addressCountry: job.locationCountry } : {}),
  };
  const hasAddress = Object.keys(address).length > 1;
  const data: Record<string, unknown> = {
    '@context': 'https://schema.org/',
    '@type': 'JobPosting',
    title: job.title,
    description: jobHtml(job) || `<p>${escapeXml(job.title)}</p>`,
    identifier: { '@type': 'PropertyValue', name: context.tenant.name, value: job.referenceCode },
    datePosted: postedAt(job).toISOString().slice(0, 10),
    employmentType: EMPLOYMENT_TYPES[job.jobType],
    hiringOrganization: {
      '@type': 'Organization',
      name: context.tenant.name,
      ...(context.tenant.website ? { sameAs: context.tenant.website } : {}),
      ...(context.tenant.logoUrl ? { logo: context.tenant.logoUrl } : {}),
    },
    url: jobUrl(context, job),
    directApply: true,
  };
  if (job.targetFillAt && job.targetFillAt > context.now) data.validThrough = job.targetFillAt.toISOString();
  if (job.remoteType === 'REMOTE') {
    data.jobLocationType = 'TELECOMMUTE';
    if (job.locationCountry) data.applicantLocationRequirements = { '@type': 'Country', name: job.locationCountry };
  }
  if (hasAddress) data.jobLocation = { '@type': 'Place', address };
  if (job.minExperienceYears) {
    data.experienceRequirements = { '@type': 'OccupationalExperienceRequirements', monthsOfExperience: job.minExperienceYears * 12 };
  }
  if (context.showPay && (job.payRateMinCents !== null || job.payRateMaxCents !== null)) {
    data.baseSalary = {
      '@type': 'MonetaryAmount',
      currency: job.currency,
      value: {
        '@type': 'QuantitativeValue',
        ...(job.payRateMinCents !== null ? { minValue: job.payRateMinCents / 100 } : {}),
        ...(job.payRateMaxCents !== null ? { maxValue: job.payRateMaxCents / 100 } : {}),
        unitText: (job.rateType && SALARY_UNITS[job.rateType]) || 'YEAR',
      },
    };
  }
  return data;
}

// ---------------------------------------------------------------------------
// Feeds
// ---------------------------------------------------------------------------

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
}

/** CDATA that cannot be closed early by the content. */
export function cdata(value: string | null | undefined): string {
  // eslint-disable-next-line no-control-regex
  const clean = (value ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
  return `<![CDATA[${clean.replace(/]]>/g, ']]]]><![CDATA[>')}]]>`;
}

const tag = (name: string, value: string | null | undefined) => `<${name}>${cdata(value)}</${name}>`;

const INDEED_JOB_TYPES: Record<JobType, string> = {
  FULL_TIME: 'fulltime',
  PART_TIME: 'parttime',
  CONTRACT: 'contract',
  CONTRACT_TO_HIRE: 'contract',
  C2C: 'contract',
  W2: 'contract',
  INTERNSHIP: 'internship',
};

/** Indeed XML job feed (`<source><job>…`). */
export function indeedFeed(jobs: PublicJobSource[], context: FeedContext): string {
  const items = jobs.map((job) =>
    [
      '<job>',
      tag('title', job.title),
      tag('date', postedAt(job).toUTCString()),
      tag('referencenumber', job.referenceCode),
      tag('requisitionid', job.referenceCode),
      tag('url', jobUrl(context, job)),
      tag('company', context.tenant.name),
      tag('sourcename', context.tenant.name),
      tag('city', job.locationCity),
      tag('state', job.locationState),
      tag('country', job.locationCountry),
      tag('description', jobHtml(job)),
      context.showPay ? tag('salary', payText(job)) : '',
      tag('jobtype', INDEED_JOB_TYPES[job.jobType]),
      tag('experience', experienceText(job)),
      job.remoteType === 'REMOTE' ? tag('remotetype', 'Fully remote') : job.remoteType === 'HYBRID' ? tag('remotetype', 'Hybrid remote') : '',
      '</job>',
    ].join(''),
  );
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<source>',
    tag('publisher', context.tenant.name),
    tag('publisherurl', context.careersUrl),
    tag('lastBuildDate', context.now.toUTCString()),
    ...items,
    '</source>',
  ].join('\n');
}

const LINKEDIN_JOB_TYPES: Record<JobType, string> = {
  FULL_TIME: 'FULL_TIME',
  PART_TIME: 'PART_TIME',
  CONTRACT: 'CONTRACT',
  CONTRACT_TO_HIRE: 'CONTRACT',
  C2C: 'CONTRACT',
  W2: 'CONTRACT',
  INTERNSHIP: 'INTERNSHIP',
};

const LINKEDIN_WORKPLACE: Record<RemoteType, string> = { ONSITE: 'On-site', REMOTE: 'Remote', HYBRID: 'Hybrid' };

/** LinkedIn Limited Listings XML feed. */
export function linkedinFeed(jobs: PublicJobSource[], context: FeedContext): string {
  const items = jobs.map((job) =>
    [
      '<job>',
      tag('partnerJobId', job.id),
      tag('company', context.tenant.name),
      tag('title', job.title),
      tag('description', jobHtml(job)),
      tag('applyUrl', jobUrl(context, job)),
      tag('location', [job.locationCity, job.locationState, job.locationCountry].filter(Boolean).join(', ')),
      tag('city', job.locationCity),
      tag('state', job.locationState),
      tag('country', job.locationCountry),
      tag('jobtype', LINKEDIN_JOB_TYPES[job.jobType]),
      tag('workplaceTypes', LINKEDIN_WORKPLACE[job.remoteType]),
      tag('listDate', postedAt(job).toISOString()),
      '</job>',
    ].join(''),
  );
  return ['<?xml version="1.0" encoding="UTF-8"?>', '<source>', tag('lastBuildDate', context.now.toUTCString()), tag('publisherUrl', context.careersUrl), tag('publisher', context.tenant.name), ...items, '</source>'].join('\n');
}

/** RSS 2.0, for aggregators that take a plain feed. */
export function rssFeed(jobs: PublicJobSource[], context: FeedContext): string {
  const items = jobs.map((job) =>
    [
      '<item>',
      tag('title', [job.title, locationText(job)].filter(Boolean).join(' — ')),
      `<link>${escapeXml(jobUrl(context, job))}</link>`,
      `<guid isPermaLink="false">${escapeXml(`${context.tenant.slug}:${job.referenceCode}`)}</guid>`,
      `<pubDate>${postedAt(job).toUTCString()}</pubDate>`,
      tag('description', jobHtml(job)),
      '</item>',
    ].join(''),
  );
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0">',
    '<channel>',
    tag('title', `Jobs at ${context.tenant.name}`),
    `<link>${escapeXml(context.careersUrl)}</link>`,
    tag('description', `Open roles at ${context.tenant.name}`),
    `<lastBuildDate>${context.now.toUTCString()}</lastBuildDate>`,
    ...items,
    '</channel>',
    '</rss>',
  ].join('\n');
}
