import { z } from 'zod';

import { emailSchema, phoneSchema, urlSchema } from './common';
import type { JobType, RemoteType } from './enums';
import { resumeUploadRequestSchema } from './resume';

/**
 * Careers page and job boards (Phase 6 / Module 3).
 *
 * Every workspace can publish open jobs on a public careers page
 * (`/careers/<workspace>`), list them in XML feeds that job boards fetch
 * (Indeed, LinkedIn, generic RSS), and push them to boards with a posting API
 * (Naukri, Dice) once the platform has partner credentials.
 */

// ---------------------------------------------------------------------------
// Job boards
// ---------------------------------------------------------------------------

export const JOB_BOARDS = ['INDEED', 'LINKEDIN', 'GENERIC', 'NAUKRI', 'DICE'] as const;
export type JobBoard = (typeof JOB_BOARDS)[number];
export const jobBoardSchema = z.enum(JOB_BOARDS);

export const JOB_BOARD_LABELS: Record<JobBoard, string> = {
  INDEED: 'Indeed',
  LINKEDIN: 'LinkedIn',
  GENERIC: 'Other boards (RSS feed)',
  NAUKRI: 'Naukri',
  DICE: 'Dice',
};

/** `feed`: the board fetches our XML. `api`: we push the job to the board. */
export const JOB_BOARD_KINDS: Record<JobBoard, 'feed' | 'api'> = {
  INDEED: 'feed',
  LINKEDIN: 'feed',
  GENERIC: 'feed',
  NAUKRI: 'api',
  DICE: 'api',
};

/** Path segment of each feed under `/public/feeds/<workspace>/`. */
export const JOB_FEED_FILES: Partial<Record<JobBoard, string>> = {
  INDEED: 'indeed.xml',
  LINKEDIN: 'linkedin.xml',
  GENERIC: 'jobs.rss',
};

export const POSTING_STATUSES = ['PENDING', 'LIVE', 'FAILED', 'REMOVED'] as const;
export type PostingStatus = (typeof POSTING_STATUSES)[number];
export const POSTING_STATUS_LABELS: Record<PostingStatus, string> = {
  PENDING: 'Sending',
  LIVE: 'Live',
  FAILED: 'Failed',
  REMOVED: 'Removed',
};

/** `live`: real partner API. `fake`: test double (development and tests). `off`: not configured. */
export type JobBoardMode = 'live' | 'fake' | 'off';

export interface JobBoardOption {
  board: JobBoard;
  kind: 'feed' | 'api';
  mode: JobBoardMode;
}

export interface JobPostingView {
  board: JobBoard;
  status: PostingStatus;
  externalId: string | null;
  externalUrl: string | null;
  error: string | null;
  postedAt: string | null;
  removedAt: string | null;
  updatedAt: string;
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export const updateCareersSettingsSchema = z.object({
  enabled: z.boolean().optional(),
  headline: z.string().trim().max(120).optional(),
  intro: z.string().trim().max(4000).optional(),
  /** Shown above the consent box on every application form. */
  privacyNotice: z.string().trim().max(4000).optional(),
  privacyPolicyUrl: urlSchema.nullable().optional().or(z.literal('')),
  /** Publish pay ranges on the careers page and in feeds. */
  showPay: z.boolean().optional(),
});
export type UpdateCareersSettingsRequest = z.infer<typeof updateCareersSettingsSchema>;

export interface CareersSettingsView {
  enabled: boolean;
  headline: string;
  intro: string;
  privacyNotice: string;
  privacyPolicyUrl: string | null;
  showPay: boolean;
  /** The workspace slug the public URLs use. */
  slug: string;
  /** Relative paths on the web app and the API. */
  careersPath: string;
  feeds: { board: JobBoard; path: string }[];
  boards: JobBoardOption[];
  publishedJobs: number;
}

export const DEFAULT_PRIVACY_NOTICE =
  'We use the details you send to consider you for this role and similar ones, and keep them for as long as our retention policy allows. You can ask us to see, correct or delete them at any time.';

// ---------------------------------------------------------------------------
// Job publishing
// ---------------------------------------------------------------------------

export const jobSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3)
  .max(80)
  .regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/, 'Use lowercase letters, numbers and hyphens');

export const updateJobPublishingSchema = z.object({
  publishOnCareers: z.boolean(),
  /** Leave out to keep the current slug (or derive one from the title). */
  slug: jobSlugSchema.optional(),
});
export type UpdateJobPublishingRequest = z.infer<typeof updateJobPublishingSchema>;

export const postJobSchema = z.object({ board: jobBoardSchema });
export type PostJobRequest = z.infer<typeof postJobSchema>;

export interface JobPublishingView {
  jobId: string;
  jobStatus: string;
  publishOnCareers: boolean;
  slug: string | null;
  /** Relative web path of the public job page, when it is live. */
  careersPath: string | null;
  careersEnabled: boolean;
  postings: JobPostingView[];
  boards: JobBoardOption[];
  /** Why the job cannot be published right now, if it cannot. */
  blockers: string[];
}

// ---------------------------------------------------------------------------
// Public pages
// ---------------------------------------------------------------------------

export interface PublicCareersTenant {
  name: string;
  slug: string;
  logoUrl: string | null;
  brandColor: string;
  website: string | null;
}

export interface PublicJobSummary {
  slug: string;
  title: string;
  referenceCode: string;
  location: string | null;
  jobType: JobType;
  remoteType: RemoteType;
  postedAt: string;
}

export interface PublicCareersSite {
  tenant: PublicCareersTenant;
  headline: string;
  intro: string;
  jobs: PublicJobSummary[];
}

export interface PublicJobDetail extends PublicJobSummary {
  tenant: PublicCareersTenant;
  description: string | null;
  responsibilities: string | null;
  requirements: string | null;
  experience: string | null;
  pay: string | null;
  privacyNotice: string;
  privacyPolicyUrl: string | null;
  /** schema.org `JobPosting`, ready for a `<script type="application/ld+json">`. */
  jsonLd: Record<string, unknown>;
}

const nameSchema = z.string().trim().min(1, 'Required').max(100);

export const publicApplySchema = z.object({
  firstName: nameSchema,
  lastName: nameSchema,
  email: emailSchema,
  phone: phoneSchema.optional().or(z.literal('')),
  linkedinUrl: urlSchema.optional().or(z.literal('')),
  coverNote: z.string().trim().max(4000).optional(),
  consent: z.literal(true, { errorMap: () => ({ message: 'Please agree so we can consider your application.' }) }),
  /** Honeypot: hidden from people. Anything in it marks a bot. */
  website: z.string().max(200).optional(),
  resume: resumeUploadRequestSchema.optional(),
});
export type PublicApplyInput = z.input<typeof publicApplySchema>;
export type PublicApplyRequest = z.output<typeof publicApplySchema>;

export interface PublicApplyResponse {
  received: true;
  /** Where to PUT the résumé, then confirm with the token. Null when no résumé was declared. */
  upload: { url: string; method: 'PUT'; headers: Record<string, string>; token: string } | null;
}

export const publicUploadCompleteSchema = z.object({ token: z.string().min(20).max(500) });
export type PublicUploadCompleteRequest = z.infer<typeof publicUploadCompleteSchema>;
