import { z } from 'zod';

import { resumeUploadRequestSchema } from './resume';

/**
 * Candidate and client portals (Phase 6 / Module 6).
 *
 * Access is by magic link: a recruiter sends one from TalentFlow (or a
 * candidate asks for one on the careers page). The link carries an opaque
 * token, stored only as a SHA-256 digest, that expires and can be revoked.
 * The portal sends it back as the `X-Portal-Token` header; there is no
 * password and no session cookie.
 *
 * - **Candidates** see their applications (in plain words, never internal
 *   stage names), upcoming interviews, and can update contact details, send a
 *   new résumé or withdraw.
 * - **Client contacts** (plans with `clientPortal`) see the candidates
 *   submitted to their company's jobs, open the submission résumé, and leave
 *   feedback or ask for an interview.
 */

export const PORTAL_TOKEN_PREFIX = 'tfp_';
export const PORTAL_TOKEN_HEADER = 'X-Portal-Token';

export const PORTAL_KINDS = ['CANDIDATE', 'CLIENT'] as const;
export type PortalKind = (typeof PORTAL_KINDS)[number];

export const PORTAL_LINK_DAYS = [7, 30, 90] as const;
export const PORTAL_DEFAULT_DAYS: Record<PortalKind, (typeof PORTAL_LINK_DAYS)[number]> = { CANDIDATE: 30, CLIENT: 30 };
/** Self-service links a candidate asks for on the careers page. */
export const PORTAL_SELF_SERVE_HOURS = 24;

export const createPortalAccessSchema = z.object({
  expiresInDays: z.union([z.literal(7), z.literal(30), z.literal(90)]).optional(),
  /** Email the link to the person (default). When false the link is only returned, to share another way. */
  send: z.boolean().default(true),
});
export type CreatePortalAccessRequest = z.infer<typeof createPortalAccessSchema>;

export interface PortalAccessView {
  id: string;
  kind: PortalKind;
  email: string;
  candidateId: string | null;
  clientContactId: string | null;
  /** The candidate's or contact's name. */
  name: string;
  /** `SELF_SERVE` when the candidate asked for it on the careers page. */
  origin: 'INVITE' | 'SELF_SERVE';
  expiresAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  createdBy: { id: string; fullName: string } | null;
}

export interface CreatedPortalAccess {
  access: PortalAccessView;
  /** The link itself: shown once, never stored. */
  url: string;
  emailed: boolean;
}

export const requestPortalLinkSchema = z.object({ email: z.string().trim().email().max(254) });
export type RequestPortalLinkRequest = z.infer<typeof requestPortalLinkSchema>;

// ---------------------------------------------------------------------------
// What the portal sees
// ---------------------------------------------------------------------------

export interface PortalSession {
  kind: PortalKind;
  name: string;
  email: string;
  expiresAt: string;
  workspace: { name: string; logoUrl: string | null; brandColor: string | null };
}

/** Plain-language state of an application, as the candidate sees it. */
export const PORTAL_APPLICATION_STATES = ['RECEIVED', 'IN_REVIEW', 'INTERVIEWING', 'OFFER', 'HIRED', 'NOT_SELECTED', 'WITHDRAWN', 'ON_HOLD'] as const;
export type PortalApplicationState = (typeof PORTAL_APPLICATION_STATES)[number];
export const PORTAL_APPLICATION_STATE_LABELS: Record<PortalApplicationState, string> = {
  RECEIVED: 'Received',
  IN_REVIEW: 'In review',
  INTERVIEWING: 'Interviewing',
  OFFER: 'Offer',
  HIRED: 'Hired',
  NOT_SELECTED: 'Not selected',
  WITHDRAWN: 'Withdrawn',
  ON_HOLD: 'On hold',
};

export interface PortalInterview {
  id: string;
  applicationId: string;
  jobTitle: string;
  type: string;
  round: number;
  title: string | null;
  start: string;
  end: string;
  timezone: string;
  location: string | null;
  meetingUrl: string | null;
}

export interface PortalApplication {
  id: string;
  jobTitle: string;
  jobLocation: string | null;
  appliedAt: string;
  state: PortalApplicationState;
  updatedAt: string;
  canWithdraw: boolean;
}

export interface PortalCandidateProfile {
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
  headline: string | null;
  currentTitle: string | null;
  currentCompany: string | null;
  locationCity: string | null;
  locationCountry: string | null;
  linkedinUrl: string | null;
  noticePeriodDays: number | null;
  resume: { fileName: string; uploadedAt: string } | null;
}

export interface PortalCandidateOverview {
  profile: PortalCandidateProfile;
  applications: PortalApplication[];
  interviews: PortalInterview[];
}

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((value) => (value === '' ? null : value));

export const updatePortalProfileSchema = z.object({
  phone: optionalText(40),
  headline: optionalText(200),
  currentTitle: optionalText(150),
  currentCompany: optionalText(150),
  locationCity: optionalText(120),
  locationCountry: optionalText(120),
  linkedinUrl: z
    .string()
    .trim()
    .max(300)
    .refine((value) => value === '' || /^https:\/\/([a-z]{2,3}\.)?linkedin\.com\//i.test(value), 'Use your LinkedIn profile URL (https://linkedin.com/in/…).')
    .nullable()
    .optional()
    .transform((value) => (value === '' ? null : value)),
  noticePeriodDays: z.number().int().min(0).max(365).nullable().optional(),
});
export type UpdatePortalProfileRequest = z.infer<typeof updatePortalProfileSchema>;

export const portalResumeUploadSchema = resumeUploadRequestSchema;
export type PortalResumeUploadRequest = z.infer<typeof portalResumeUploadSchema>;
export interface PortalResumeUpload {
  url: string;
  method: 'PUT';
  headers: Record<string, string>;
  token: string;
}

export const portalWithdrawSchema = z.object({ reason: z.string().trim().max(500).optional() });
export type PortalWithdrawRequest = z.infer<typeof portalWithdrawSchema>;

// ---------------------------------------------------------------------------
// Client portal
// ---------------------------------------------------------------------------

export const CLIENT_FEEDBACK_DECISIONS = ['INTERESTED', 'INTERVIEW_REQUESTED', 'NOT_INTERESTED', 'QUESTION'] as const;
export type ClientFeedbackDecision = (typeof CLIENT_FEEDBACK_DECISIONS)[number];
export const CLIENT_FEEDBACK_DECISION_LABELS: Record<ClientFeedbackDecision, string> = {
  INTERESTED: 'Interested',
  INTERVIEW_REQUESTED: 'Interview requested',
  NOT_INTERESTED: 'Not a fit',
  QUESTION: 'Question',
};

export const clientFeedbackSchema = z
  .object({
    decision: z.enum(CLIENT_FEEDBACK_DECISIONS),
    comment: z.string().trim().max(4000).optional(),
    /** For an interview request: when the client could meet. */
    availability: z.string().trim().max(1000).optional(),
  })
  .superRefine((value, ctx) => {
    if ((value.decision === 'NOT_INTERESTED' || value.decision === 'QUESTION') && !value.comment) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['comment'], message: value.decision === 'QUESTION' ? 'Write your question.' : 'Tell the recruiter briefly why.' });
    }
  });
export type ClientFeedbackRequest = z.infer<typeof clientFeedbackSchema>;

export interface ClientFeedbackView {
  id: string;
  applicationId: string;
  decision: ClientFeedbackDecision;
  comment: string | null;
  availability: string | null;
  contactName: string | null;
  createdAt: string;
}

export interface PortalSubmission {
  applicationId: string;
  job: { id: string; title: string };
  candidate: {
    name: string;
    currentTitle: string | null;
    location: string | null;
    experienceYears: number | null;
  };
  submittedAt: string;
  status: string;
  hasDocument: boolean;
  feedback: ClientFeedbackView[];
}

export interface PortalClientOverview {
  client: { name: string };
  jobs: { id: string; title: string; status: string; submissions: number }[];
  submissions: PortalSubmission[];
}
