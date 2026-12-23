import { z } from 'zod';

import { idSchema, paginationQuerySchema, urlSchema } from './common';
import { candidateStatusSchema, createCandidateSchema, updateCandidateSchema } from './candidate';
import { jobStatusSchema } from './enums';
import type { PermissionKey } from './permissions';

/**
 * Public REST API and webhooks (Phase 6 / Module 4).
 *
 * Integrations authenticate with a personal API key (`tf_live_…`). A key acts
 * as the user who created it, narrowed to the scopes picked at creation: its
 * effective permissions are the user's *current* permissions intersected with
 * what the scopes allow, so a demoted user's keys lose access at once.
 *
 * Webhooks push thin events (ids plus a few non-sensitive fields) to an HTTPS
 * endpoint, signed with a per-endpoint secret; receivers fetch the full record
 * through the API when they need it.
 */

// ---------------------------------------------------------------------------
// API keys
// ---------------------------------------------------------------------------

export const API_KEY_PREFIX = 'tf_live_';

export const API_SCOPES = [
  'candidates:read',
  'candidates:write',
  'jobs:read',
  'applications:read',
  'applications:write',
  'clients:read',
] as const;
export type ApiScope = (typeof API_SCOPES)[number];
export const apiScopeSchema = z.enum(API_SCOPES);

export const API_SCOPE_LABELS: Record<ApiScope, { label: string; description: string }> = {
  'candidates:read': { label: 'Read candidates', description: 'List and read candidate profiles (contact details only if you can see them).' },
  'candidates:write': { label: 'Write candidates', description: 'Create candidates and edit their profiles.' },
  'jobs:read': { label: 'Read jobs', description: 'List and read jobs and their pipeline stages.' },
  'applications:read': { label: 'Read applications', description: 'List and read applications.' },
  'applications:write': { label: 'Write applications', description: 'Add candidates to jobs and move them between stages.' },
  'clients:read': { label: 'Read clients', description: 'List and read client companies.' },
};

/** The most each scope can grant. The key never gets more than its owner holds. */
export const API_SCOPE_PERMISSIONS: Record<ApiScope, readonly PermissionKey[]> = {
  'candidates:read': ['candidate:read_all', 'candidate:read_own', 'candidate:view_pii'],
  'candidates:write': ['candidate:create', 'candidate:update'],
  'jobs:read': ['job:read_all', 'job:read_own', 'pipeline:read'],
  'applications:read': ['application:read_all', 'application:read_own'],
  'applications:write': ['application:create', 'application:update', 'application:move_stage'],
  'clients:read': ['client:read_all', 'client:read_own'],
};

/** Effective permissions of a key: the owner's permissions within the key's scopes. */
export function apiKeyPermissions(ownerPermissions: readonly string[], scopes: readonly string[]): string[] {
  const allowed = new Set<string>();
  for (const scope of scopes) {
    for (const key of API_SCOPE_PERMISSIONS[scope as ApiScope] ?? []) allowed.add(key);
  }
  return ownerPermissions.filter((key) => allowed.has(key));
}

export const API_KEY_EXPIRY_DAYS = [30, 90, 365] as const;

export const createApiKeySchema = z.object({
  name: z.string().trim().min(1, 'Name the key').max(80),
  scopes: z.array(apiScopeSchema).min(1, 'Pick at least one scope').max(API_SCOPES.length),
  /** Days until the key stops working; null = never. */
  expiresInDays: z
    .union([z.literal(30), z.literal(90), z.literal(365)])
    .nullable()
    .default(90),
});
export type CreateApiKeyRequest = z.infer<typeof createApiKeySchema>;

export const apiKeyQuerySchema = z.object({
  /** Admins only: every key in the workspace, not just their own. */
  all: z.coerce.boolean().default(false),
});
export type ApiKeyQuery = z.infer<typeof apiKeyQuerySchema>;

export type ApiKeyStatus = 'active' | 'expired' | 'revoked';

export interface ApiKeyView {
  id: string;
  name: string;
  /** First characters of the key, for recognising it (`tf_live_ab12cd34…`). */
  prefix: string;
  scopes: ApiScope[];
  owner: { id: string; fullName: string };
  status: ApiKeyStatus;
  lastUsedAt: string | null;
  lastUsedIp: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

/** Returned once, at creation: the full key is never shown again. */
export interface CreatedApiKey {
  key: ApiKeyView;
  secret: string;
}

// ---------------------------------------------------------------------------
// Webhooks
// ---------------------------------------------------------------------------

export const WEBHOOK_EVENTS = [
  'candidate.created',
  'candidate.updated',
  'job.created',
  'job.updated',
  'job.status_changed',
  'application.created',
  'application.stage_changed',
  'placement.created',
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];
/** `ping` is sent by "Send test" and is not subscribable. */
export type WebhookEventOrPing = WebhookEvent | 'ping';
export const webhookEventSchema = z.enum(WEBHOOK_EVENTS);

export const WEBHOOK_EVENT_LABELS: Record<WebhookEvent, string> = {
  'candidate.created': 'Candidate created',
  'candidate.updated': 'Candidate updated',
  'job.created': 'Job created',
  'job.updated': 'Job updated',
  'job.status_changed': 'Job status changed',
  'application.created': 'Candidate added to a job',
  'application.stage_changed': 'Application moved stage',
  'placement.created': 'Placement created',
};

export const WEBHOOK_SIGNATURE_HEADER = 'X-TalentFlow-Signature';
export const WEBHOOK_EVENT_HEADER = 'X-TalentFlow-Event';
export const WEBHOOK_DELIVERY_HEADER = 'X-TalentFlow-Delivery';
/** A receiver should reject signatures older than this. */
export const WEBHOOK_TOLERANCE_SECONDS = 300;

export const createWebhookSchema = z.object({
  url: urlSchema,
  description: z.string().trim().max(200).nullable().optional(),
  events: z.array(webhookEventSchema).min(1, 'Pick at least one event').max(WEBHOOK_EVENTS.length),
  enabled: z.boolean().default(true),
});
export type CreateWebhookRequest = z.infer<typeof createWebhookSchema>;

export const updateWebhookSchema = z.object({
  url: urlSchema.optional(),
  description: z.string().trim().max(200).nullable().optional(),
  events: z.array(webhookEventSchema).min(1, 'Pick at least one event').max(WEBHOOK_EVENTS.length).optional(),
  enabled: z.boolean().optional(),
});
export type UpdateWebhookRequest = z.infer<typeof updateWebhookSchema>;

export interface WebhookEndpointView {
  id: string;
  url: string;
  description: string | null;
  events: WebhookEvent[];
  enabled: boolean;
  /** Deliveries in a row that failed every attempt. */
  failureCount: number;
  disabledAt: string | null;
  disabledReason: string | null;
  lastDeliveryAt: string | null;
  createdBy: { id: string; fullName: string } | null;
  createdAt: string;
}

/** Returned at creation and on rotation: the signing secret is shown once. */
export interface WebhookWithSecret {
  endpoint: WebhookEndpointView;
  secret: string;
}

export const WEBHOOK_DELIVERY_STATUSES = ['PENDING', 'SUCCEEDED', 'FAILED'] as const;
export type WebhookDeliveryStatus = (typeof WEBHOOK_DELIVERY_STATUSES)[number];

export const webhookDeliveryQuerySchema = paginationQuerySchema.pick({ page: true, pageSize: true }).extend({
  status: z.enum(WEBHOOK_DELIVERY_STATUSES).optional(),
});
export type WebhookDeliveryQuery = z.infer<typeof webhookDeliveryQuerySchema>;

export interface WebhookDeliveryView {
  id: string;
  endpointId: string;
  event: WebhookEventOrPing;
  status: WebhookDeliveryStatus;
  attempts: number;
  responseStatus: number | null;
  error: string | null;
  durationMs: number | null;
  nextAttemptAt: string | null;
  deliveredAt: string | null;
  createdAt: string;
}

export interface WebhookDeliveryDetail extends WebhookDeliveryView {
  payload: WebhookPayload;
  /** First 2 KB of the receiver's answer. */
  responseBody: string | null;
}

/** The JSON body of every delivery. */
export interface WebhookPayload {
  id: string;
  event: WebhookEventOrPing;
  createdAt: string;
  workspace: { id: string };
  data: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Public resources (`/api/v1/open/*`)
// ---------------------------------------------------------------------------

/** Every list answers `{ data: [...], meta: { page, pageSize, total, pageCount } }`, newest first. */
export const openListQuerySchema = paginationQuerySchema.pick({ page: true, pageSize: true, q: true });

export const openCandidateQuerySchema = openListQuerySchema.extend({
  status: candidateStatusSchema.optional(),
  jobId: idSchema.optional(),
});
export type OpenCandidateQuery = z.infer<typeof openCandidateQuerySchema>;

export const openJobQuerySchema = openListQuerySchema.extend({
  status: jobStatusSchema.optional(),
  clientId: idSchema.optional(),
});
export type OpenJobQuery = z.infer<typeof openJobQuerySchema>;

export const openApplicationQuerySchema = paginationQuerySchema.pick({ page: true, pageSize: true }).extend({
  jobId: idSchema.optional(),
  candidateId: idSchema.optional(),
  stageId: idSchema.optional(),
});
export type OpenApplicationQuery = z.infer<typeof openApplicationQuerySchema>;

export const openClientQuerySchema = openListQuerySchema;
export type OpenClientQuery = z.infer<typeof openClientQuerySchema>;

const OPEN_CANDIDATE_FIELDS = {
  firstName: true,
  lastName: true,
  email: true,
  phone: true,
  headline: true,
  summary: true,
  currentTitle: true,
  currentCompany: true,
  locationCity: true,
  locationState: true,
  locationCountry: true,
  totalExperienceMonths: true,
  linkedinUrl: true,
  githubUrl: true,
  portfolioUrl: true,
  websiteUrl: true,
  sourceDetail: true,
  tags: true,
} as const;

/** Duplicate check before saving (the browser extension): exact email / phone / LinkedIn, fuzzy name + company. */
export const openDuplicateCheckSchema = z.object({
  email: z.string().trim().email().max(254).nullable().optional(),
  phone: z.string().trim().max(40).nullable().optional(),
  linkedinUrl: z.string().trim().url().max(500).nullable().optional(),
  firstName: z.string().trim().max(80).optional(),
  lastName: z.string().trim().max(80).optional(),
  currentCompany: z.string().trim().max(160).optional(),
});
export type OpenDuplicateCheckRequest = z.infer<typeof openDuplicateCheckSchema>;

/** A likely duplicate: enough to recognise the person, never their contact details. */
export interface OpenDuplicateMatch {
  id: string;
  name: string;
  currentCompany: string | null;
  matchType: 'EMAIL' | 'PHONE' | 'LINKEDIN' | 'FUZZY';
  score: number;
}

export const openCreateCandidateSchema = createCandidateSchema.pick({ ...OPEN_CANDIDATE_FIELDS, source: true, allowDuplicate: true });
export type OpenCreateCandidateRequest = z.infer<typeof openCreateCandidateSchema>;

export const openUpdateCandidateSchema = updateCandidateSchema.pick({ ...OPEN_CANDIDATE_FIELDS, status: true });
export type OpenUpdateCandidateRequest = z.infer<typeof openUpdateCandidateSchema>;

export const openCreateApplicationSchema = z.object({
  jobId: idSchema,
  candidateId: idSchema,
  /** Defaults to the job's first stage. */
  stageId: idSchema.optional(),
  note: z.string().trim().max(600).nullable().optional(),
});
export type OpenCreateApplicationRequest = z.infer<typeof openCreateApplicationSchema>;

export const openMoveApplicationSchema = z.object({
  stageId: idSchema,
  note: z.string().trim().max(600).nullable().optional(),
  /** Required when the stage is a rejection stage. */
  rejectionReasonId: idSchema.nullable().optional(),
});
export type OpenMoveApplicationRequest = z.infer<typeof openMoveApplicationSchema>;

export interface OpenCandidate {
  id: string;
  firstName: string;
  lastName: string;
  /** Null unless the key's owner may see contact details. */
  email: string | null;
  phone: string | null;
  currentTitle: string | null;
  currentCompany: string | null;
  location: string | null;
  totalExperienceMonths: number | null;
  status: string;
  source: string;
  tags: string[];
  skills: string[];
  owner: { id: string; name: string } | null;
  createdAt: string;
  updatedAt: string;
}

export interface OpenCandidateDetail extends OpenCandidate {
  headline: string | null;
  summary: string | null;
  locationCity: string | null;
  locationState: string | null;
  locationCountry: string | null;
  sourceDetail: string | null;
  links: { linkedin: string | null; github: string | null; portfolio: string | null; website: string | null };
}

export interface OpenStage {
  id: string;
  name: string;
  category: string;
  order: number;
}

export interface OpenJob {
  id: string;
  referenceCode: string;
  title: string;
  status: string;
  priority: string;
  jobType: string;
  remoteType: string;
  client: { id: string; name: string } | null;
  location: string | null;
  openings: number;
  filled: number;
  skills: { name: string; required: boolean }[];
  owner: { id: string; name: string } | null;
  openedAt: string | null;
  closedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OpenJobDetail extends OpenJob {
  description: string | null;
  requirements: string | null;
  responsibilities: string | null;
  locationCity: string | null;
  locationState: string | null;
  locationCountry: string | null;
  stages: OpenStage[];
}

export interface OpenApplication {
  id: string;
  job: { id: string; title: string };
  candidate: { id: string; name: string };
  stage: { id: string; name: string; category: string };
  status: string;
  appliedAt: string;
  stageEnteredAt: string;
}

export interface OpenClient {
  id: string;
  name: string;
  status: string;
  industry: string | null;
  website: string | null;
  city: string | null;
  country: string | null;
  openJobs: number;
  createdAt: string;
  updatedAt: string;
}

export interface OpenUser {
  id: string;
  name: string;
  email: string;
  workspace: { id: string };
  scopes: ApiScope[];
  /** The web app, for links to records (`<appUrl>/candidates/<id>`). */
  appUrl: string;
}
