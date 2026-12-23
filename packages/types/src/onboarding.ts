import { z } from 'zod';

import { importEntityTypeSchema } from './enums';
import { currencySchema, dateFormatSchema, paginationQuerySchema, timezoneSchema } from './common';

// ---------------------------------------------------------------------------
// Workspace URLs
// ---------------------------------------------------------------------------

/**
 * Sub-domains the platform keeps for itself. A workspace may never take one:
 * `{slug}.talentflow.app` would shadow the marketing site, the API or a
 * support surface.
 */
export const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  'www', 'app', 'api', 'admin', 'platform', 'status', 'help', 'docs', 'support', 'billing',
  'blog', 'mail', 'email', 'smtp', 'ftp', 'cdn', 'static', 'assets', 'files', 'img', 'media',
  'auth', 'login', 'signup', 'sso', 'oauth', 'account', 'accounts', 'dashboard', 'console',
  'staging', 'dev', 'test', 'demo', 'sandbox', 'internal', 'security', 'legal', 'privacy',
  'terms', 'careers', 'jobs', 'pricing', 'talentflow', 'w', 'webhooks', 'ws', 'socket',
]);

export function isReservedSlug(slug: string): boolean {
  return RESERVED_SLUGS.has(slug.trim().toLowerCase());
}

// ---------------------------------------------------------------------------
// Country presets
// ---------------------------------------------------------------------------

export interface CountryPreset {
  code: string;
  name: string;
  timezone: string;
  currency: string;
  dateFormat: z.infer<typeof dateFormatSchema>;
  /** E.164 country calling code, shown as the phone placeholder. */
  callingCode: string;
  /** The currency the subscription is billed in (INR in India, USD elsewhere). */
  billingCurrency: 'INR' | 'USD';
  /** What the indirect tax on the invoice is called, for the billing form. */
  taxIdLabel: string | null;
}

/**
 * Locale defaults applied when the workspace picks its country in the wizard.
 * Everything here is only a starting point; Settings → Workspace changes it.
 */
export const COUNTRY_PRESETS: readonly CountryPreset[] = [
  { code: 'IN', name: 'India', timezone: 'Asia/Kolkata', currency: 'INR', dateFormat: 'DD/MM/YYYY', callingCode: '+91', billingCurrency: 'INR', taxIdLabel: 'GSTIN' },
  { code: 'US', name: 'United States', timezone: 'America/New_York', currency: 'USD', dateFormat: 'MM/DD/YYYY', callingCode: '+1', billingCurrency: 'USD', taxIdLabel: null },
  { code: 'CA', name: 'Canada', timezone: 'America/Toronto', currency: 'CAD', dateFormat: 'YYYY-MM-DD', callingCode: '+1', billingCurrency: 'USD', taxIdLabel: 'GST/HST number' },
  { code: 'GB', name: 'United Kingdom', timezone: 'Europe/London', currency: 'GBP', dateFormat: 'DD/MM/YYYY', callingCode: '+44', billingCurrency: 'USD', taxIdLabel: 'VAT number' },
  { code: 'IE', name: 'Ireland', timezone: 'Europe/Dublin', currency: 'EUR', dateFormat: 'DD/MM/YYYY', callingCode: '+353', billingCurrency: 'USD', taxIdLabel: 'VAT number' },
  { code: 'DE', name: 'Germany', timezone: 'Europe/Berlin', currency: 'EUR', dateFormat: 'DD/MM/YYYY', callingCode: '+49', billingCurrency: 'USD', taxIdLabel: 'VAT number' },
  { code: 'NL', name: 'Netherlands', timezone: 'Europe/Amsterdam', currency: 'EUR', dateFormat: 'DD/MM/YYYY', callingCode: '+31', billingCurrency: 'USD', taxIdLabel: 'VAT number' },
  { code: 'AE', name: 'United Arab Emirates', timezone: 'Asia/Dubai', currency: 'AED', dateFormat: 'DD/MM/YYYY', callingCode: '+971', billingCurrency: 'USD', taxIdLabel: 'TRN' },
  { code: 'SA', name: 'Saudi Arabia', timezone: 'Asia/Riyadh', currency: 'SAR', dateFormat: 'DD/MM/YYYY', callingCode: '+966', billingCurrency: 'USD', taxIdLabel: 'VAT number' },
  { code: 'SG', name: 'Singapore', timezone: 'Asia/Singapore', currency: 'SGD', dateFormat: 'DD/MM/YYYY', callingCode: '+65', billingCurrency: 'USD', taxIdLabel: 'GST registration number' },
  { code: 'MY', name: 'Malaysia', timezone: 'Asia/Kuala_Lumpur', currency: 'MYR', dateFormat: 'DD/MM/YYYY', callingCode: '+60', billingCurrency: 'USD', taxIdLabel: 'SST number' },
  { code: 'PH', name: 'Philippines', timezone: 'Asia/Manila', currency: 'PHP', dateFormat: 'MM/DD/YYYY', callingCode: '+63', billingCurrency: 'USD', taxIdLabel: 'TIN' },
  { code: 'AU', name: 'Australia', timezone: 'Australia/Sydney', currency: 'AUD', dateFormat: 'DD/MM/YYYY', callingCode: '+61', billingCurrency: 'USD', taxIdLabel: 'ABN' },
  { code: 'NZ', name: 'New Zealand', timezone: 'Pacific/Auckland', currency: 'NZD', dateFormat: 'DD/MM/YYYY', callingCode: '+64', billingCurrency: 'USD', taxIdLabel: 'GST number' },
  { code: 'ZA', name: 'South Africa', timezone: 'Africa/Johannesburg', currency: 'ZAR', dateFormat: 'YYYY-MM-DD', callingCode: '+27', billingCurrency: 'USD', taxIdLabel: 'VAT number' },
];

export function countryPreset(code: string | null | undefined): CountryPreset | null {
  if (!code) return null;
  const upper = code.trim().toUpperCase();
  return COUNTRY_PRESETS.find((preset) => preset.code === upper || preset.name.toUpperCase() === upper) ?? null;
}

// ---------------------------------------------------------------------------
// Onboarding wizard
// ---------------------------------------------------------------------------

export const ONBOARDING_STEPS = ['profile', 'team', 'data', 'done'] as const;
export const onboardingStepSchema = z.enum(ONBOARDING_STEPS);
export type OnboardingStep = z.infer<typeof onboardingStepSchema>;

export const companySizeSchema = z.enum(['1', '2-5', '6-20', '21-50', '51-200', '200+']);
export type CompanySize = z.infer<typeof companySizeSchema>;

export const hiringModelSchema = z.enum(['AGENCY', 'RPO', 'IN_HOUSE', 'STAFFING']);
export type HiringModel = z.infer<typeof hiringModelSchema>;
export const HIRING_MODEL_LABELS: Record<HiringModel, string> = {
  AGENCY: 'Recruitment agency (permanent placements)',
  STAFFING: 'Staffing / contract',
  RPO: 'RPO',
  IN_HOUSE: 'In-house talent team',
};

/** Step 1 — who the workspace is; also applies the country's locale preset. */
export const onboardingProfileSchema = z.object({
  country: z.string().trim().length(2).toUpperCase(),
  companySize: companySizeSchema,
  hiringModel: hiringModelSchema,
  timezone: timezoneSchema,
  currency: currencySchema,
  dateFormat: dateFormatSchema,
});
export type OnboardingProfileRequest = z.infer<typeof onboardingProfileSchema>;

export const onboardingStepUpdateSchema = z.object({
  step: onboardingStepSchema,
});

/** The JSON stored on `Tenant.onboarding`. Unknown keys are dropped. */
export const tenantOnboardingSchema = z.object({
  wizard: z
    .object({
      step: onboardingStepSchema.default('profile'),
      completedAt: z.string().datetime().nullable().default(null),
      skippedAt: z.string().datetime().nullable().default(null),
    })
    .default({}),
  profile: z
    .object({
      country: z.string().nullable().default(null),
      companySize: companySizeSchema.nullable().default(null),
      hiringModel: hiringModelSchema.nullable().default(null),
    })
    .default({}),
  checklist: z
    .object({ dismissedAt: z.string().datetime().nullable().default(null) })
    .default({}),
});
export type TenantOnboarding = z.infer<typeof tenantOnboardingSchema>;

export const CHECKLIST_ITEM_KEYS = [
  'profile',
  'invite',
  'client',
  'job',
  'candidate',
  'submission',
  'email',
  'billing',
] as const;
export type ChecklistItemKey = (typeof CHECKLIST_ITEM_KEYS)[number];

export interface ChecklistItem {
  key: ChecklistItemKey;
  label: string;
  description: string;
  href: string;
  done: boolean;
}

export interface SampleDataCounts {
  clients: number;
  jobs: number;
  candidates: number;
  applications: number;
  tasks: number;
  notes: number;
}

export interface OnboardingState {
  wizard: TenantOnboarding['wizard'];
  profile: TenantOnboarding['profile'];
  /** True while the wizard should open on sign-in (not completed, not skipped). */
  showWizard: boolean;
  checklist: {
    items: ChecklistItem[];
    completed: number;
    total: number;
    dismissedAt: string | null;
  };
  sampleData: { loadedAt: string | null; counts: SampleDataCounts | null };
}

// ---------------------------------------------------------------------------
// Product tours
// ---------------------------------------------------------------------------

export const TOUR_KEYS = ['dashboard', 'candidates', 'jobs', 'pipeline'] as const;
export const tourKeySchema = z.enum(TOUR_KEYS);
export type TourKey = z.infer<typeof tourKeySchema>;

export const tourParamSchema = z.object({ tour: tourKeySchema });

export interface UiState {
  tours: Partial<Record<TourKey, string>>;
  dismissedAnnouncements?: string[];
}

export const uiStateSchema = z.object({
  tours: z.record(z.string().datetime()).default({}),
  /** Announcement ids this user closed (Phase 5 / Module 5); newest 200 kept. */
  dismissedAnnouncements: z.array(z.string().max(64)).max(200).default([]),
});

// ---------------------------------------------------------------------------
// Migration presets
// ---------------------------------------------------------------------------

export const MIGRATION_SOURCES = ['ZOHO_RECRUIT', 'CEIPAL', 'MANATAL', 'JOBDIVA', 'BULLHORN', 'EXCEL'] as const;
export const migrationSourceSchema = z.enum(MIGRATION_SOURCES);
export type MigrationSource = z.infer<typeof migrationSourceSchema>;

export const MIGRATION_SOURCE_LABELS: Record<MigrationSource, string> = {
  ZOHO_RECRUIT: 'Zoho Recruit',
  CEIPAL: 'Ceipal',
  MANATAL: 'Manatal',
  JOBDIVA: 'JobDiva',
  BULLHORN: 'Bullhorn',
  EXCEL: 'Excel / Google Sheets',
};

type ImportEntity = z.infer<typeof importEntityTypeSchema>;

export interface MigrationPreset {
  source: MigrationSource;
  /** Where in the other product the export lives, step by step. */
  exportSteps: string[];
  /**
   * Column header (as that product writes it) → TalentFlow field key, per
   * entity. Matched case- and punctuation-insensitively, before the generic
   * synonyms, so a header the preset does not know still gets the usual guess.
   */
  columns: Partial<Record<ImportEntity, Record<string, string>>>;
}

/**
 * Column maps for the standard CSV/XLSX exports of the systems agencies most
 * often move from. The header spellings follow each vendor's default export
 * view; a customised view simply falls through to the generic matcher.
 */
export const MIGRATION_PRESETS: Record<MigrationSource, MigrationPreset> = {
  ZOHO_RECRUIT: {
    source: 'ZOHO_RECRUIT',
    exportSteps: [
      'In Zoho Recruit open Setup → Data Administration → Export.',
      'Choose the module (Candidates, Clients or Job Openings) and "All fields".',
      'Download the CSV and upload it here, one module per import.',
    ],
    columns: {
      CANDIDATE: {
        'First Name': 'firstName', 'Last Name': 'lastName', Email: 'email', Mobile: 'phone', Phone: 'phone',
        'Current Job Title': 'currentTitle', 'Current Employer': 'currentCompany', City: 'locationCity',
        State: 'locationState', Country: 'locationCountry', 'LinkedIn': 'linkedinUrl', 'Skill Set': 'skills',
        Source: 'source', 'Candidate Status': '__skip__',
      },
      CLIENT: {
        'Client Name': 'name', Industry: 'industry', Website: 'website', 'Contact Number': 'phone',
        'Billing City': 'city', 'Billing Country': 'country',
      },
      JOB: {
        'Posting Title': 'title', 'Client Name': 'clientName', 'Job Description': 'description',
        City: 'locationCity', 'Job Opening Status': 'status', 'Number of Positions': 'openings',
        'Target Date': 'targetFillAt',
      },
      CONTACT: {
        'First Name': 'firstName', 'Last Name': 'lastName', Email: 'email', Mobile: 'phone',
        'Client Name': 'clientName', 'Job Title': 'title',
      },
    },
  },
  CEIPAL: {
    source: 'CEIPAL',
    exportSteps: [
      'In Ceipal ATS open Applicants (or Clients / Job Postings).',
      'Select all rows, then More → Export → Excel with every column.',
      'Upload the file here, one list per import.',
    ],
    columns: {
      CANDIDATE: {
        'First Name': 'firstName', 'Last Name': 'lastName', 'Email Address': 'email', 'Mobile Number': 'phone',
        'Job Title': 'currentTitle', Employer: 'currentCompany', City: 'locationCity', State: 'locationState',
        Country: 'locationCountry', 'LinkedIn Profile URL': 'linkedinUrl', Skills: 'skills', Source: 'source',
      },
      CLIENT: { 'Client Name': 'name', Industry: 'industry', Website: 'website', 'Phone Number': 'phone', City: 'city', Country: 'country' },
      JOB: {
        'Job Title': 'title', Client: 'clientName', 'Job Description': 'description', City: 'locationCity',
        'Job Status': 'status', 'Number of Positions': 'openings',
      },
      CONTACT: { 'First Name': 'firstName', 'Last Name': 'lastName', 'Email Address': 'email', 'Mobile Number': 'phone', Client: 'clientName', Designation: 'title' },
    },
  },
  MANATAL: {
    source: 'MANATAL',
    exportSteps: [
      'In Manatal open Candidates (or Organizations / Jobs).',
      'Use Export → CSV from the list view.',
      'Upload the file here, one list per import.',
    ],
    columns: {
      CANDIDATE: {
        'First name': 'firstName', 'Last name': 'lastName', Email: 'email', 'Phone number': 'phone',
        'Current position': 'currentTitle', 'Current company': 'currentCompany', Location: 'locationCity',
        Nationality: '__skip__', 'LinkedIn URL': 'linkedinUrl', Tags: 'tags', Source: 'source',
      },
      CLIENT: { 'Organization name': 'name', Industry: 'industry', Website: 'website', Phone: 'phone', Location: 'city' },
      JOB: { 'Position name': 'title', Organization: 'clientName', Description: 'description', Location: 'locationCity', Status: 'status', Headcount: 'openings' },
      CONTACT: { 'First name': 'firstName', 'Last name': 'lastName', Email: 'email', Phone: 'phone', Organization: 'clientName', Position: 'title' },
    },
  },
  JOBDIVA: {
    source: 'JOBDIVA',
    exportSteps: [
      'In JobDiva run a Candidate (or Company / Job) search returning everything.',
      'Choose Export Results → CSV.',
      'Upload the file here, one list per import.',
    ],
    columns: {
      CANDIDATE: {
        FIRSTNAME: 'firstName', LASTNAME: 'lastName', EMAIL: 'email', CELLPHONE: 'phone', HOMEPHONE: 'phone',
        TITLE: 'currentTitle', 'CURRENT COMPANY': 'currentCompany', CITY: 'locationCity', STATE: 'locationState',
        COUNTRY: 'locationCountry', SKILLS: 'skills', SOURCE: 'source',
      },
      CLIENT: { 'COMPANY NAME': 'name', INDUSTRY: 'industry', URL: 'website', PHONE: 'phone', CITY: 'city', COUNTRY: 'country' },
      JOB: { 'JOB TITLE': 'title', COMPANY: 'clientName', 'JOB DESCRIPTION': 'description', CITY: 'locationCity', STATUS: 'status', OPENINGS: 'openings' },
      CONTACT: { FIRSTNAME: 'firstName', LASTNAME: 'lastName', EMAIL: 'email', PHONE: 'phone', COMPANY: 'clientName', TITLE: 'title' },
    },
  },
  BULLHORN: {
    source: 'BULLHORN',
    exportSteps: [
      'In Bullhorn open the Candidates (or Companies / Jobs) list.',
      'Select the records, then Actions → Export to CSV with the columns you need.',
      'Upload the file here, one list per import.',
    ],
    columns: {
      CANDIDATE: {
        'First Name': 'firstName', 'Last Name': 'lastName', Email: 'email', 'Mobile Phone': 'phone', 'Home Phone': 'phone',
        'Current Title': 'currentTitle', 'Current Company': 'currentCompany', City: 'locationCity', State: 'locationState',
        Country: 'locationCountry', Skills: 'skills', Source: 'source', 'Date Available': 'availabilityDate',
      },
      CLIENT: { 'Company Name': 'name', Industry: 'industry', 'Company URL': 'website', 'Main Phone': 'phone', City: 'city', Country: 'country' },
      JOB: { 'Job Title': 'title', Company: 'clientName', 'Public Description': 'description', City: 'locationCity', Status: 'status', '# of Openings': 'openings', 'Start Date': 'targetFillAt' },
      CONTACT: { 'First Name': 'firstName', 'Last Name': 'lastName', Email: 'email', 'Mobile Phone': 'phone', Company: 'clientName', Title: 'title' },
    },
  },
  EXCEL: {
    source: 'EXCEL',
    exportSteps: [
      'Put one record per row and a header row on top (first name, last name, email…).',
      'Save as .xlsx or .csv. Google Sheets: File → Download → CSV.',
      'Upload it here; columns are matched by name and you can change any match.',
    ],
    columns: {},
  },
};

// ---------------------------------------------------------------------------
// Support tickets
// ---------------------------------------------------------------------------

export const supportTicketCategorySchema = z.enum(['MIGRATION', 'QUESTION', 'PROBLEM', 'BILLING', 'FEATURE_REQUEST']);
export type SupportTicketCategory = z.infer<typeof supportTicketCategorySchema>;
export const supportTicketStatusSchema = z.enum(['OPEN', 'IN_PROGRESS', 'WAITING_ON_CUSTOMER', 'RESOLVED', 'CLOSED']);
export type SupportTicketStatus = z.infer<typeof supportTicketStatusSchema>;

export const SUPPORT_TICKET_CATEGORY_LABELS: Record<SupportTicketCategory, string> = {
  MIGRATION: 'Assisted migration',
  QUESTION: 'Question',
  PROBLEM: 'Something is broken',
  BILLING: 'Billing',
  FEATURE_REQUEST: 'Feature request',
};

export const SUPPORT_TICKET_STATUS_LABELS: Record<SupportTicketStatus, string> = {
  OPEN: 'Open',
  IN_PROGRESS: 'In progress',
  WAITING_ON_CUSTOMER: 'Waiting on you',
  RESOLVED: 'Resolved',
  CLOSED: 'Closed',
};

export const migrationDetailsSchema = z.object({
  source: migrationSourceSchema.or(z.literal('OTHER')),
  otherSource: z.string().trim().max(80).optional(),
  approxCandidates: z.coerce.number().int().min(0).max(10_000_000).default(0),
  approxClients: z.coerce.number().int().min(0).max(1_000_000).default(0),
  approxJobs: z.coerce.number().int().min(0).max(1_000_000).default(0),
  includesResumes: z.boolean().default(false),
  preferredStart: z.string().trim().max(40).optional(),
});
export type MigrationDetails = z.infer<typeof migrationDetailsSchema>;

/** Diagnostics the "Report a problem" form attaches automatically. */
export const problemDetailsSchema = z.object({
  pageUrl: z.string().trim().max(500).optional(),
  userAgent: z.string().trim().max(400).optional(),
  appVersion: z.string().trim().max(40).optional(),
  requestId: z.string().trim().max(80).optional(),
  /** `"500 INTERNAL_ERROR on /jobs"`: what the last failed call was. */
  lastError: z.string().trim().max(200).optional(),
  /** The Next.js error boundary's digest, when reported from an error screen. */
  errorDigest: z.string().trim().max(80).optional(),
  screenshotKey: z.string().trim().max(300).optional(),
});

export const createSupportTicketSchema = z.discriminatedUnion('category', [
  z.object({
    category: z.literal('MIGRATION'),
    subject: z.string().trim().min(3).max(160).default('Assisted migration request'),
    body: z.string().trim().max(5000).default(''),
    details: migrationDetailsSchema,
  }),
  z.object({
    category: z.enum(['QUESTION', 'PROBLEM', 'BILLING', 'FEATURE_REQUEST']),
    subject: z.string().trim().min(3, 'Add a short summary').max(160),
    body: z.string().trim().min(10, 'Tell us a little more (10+ characters)').max(5000),
    details: problemDetailsSchema.default({}),
  }),
]);
export type CreateSupportTicketRequest = z.infer<typeof createSupportTicketSchema>;
export type CreateSupportTicketInput = z.input<typeof createSupportTicketSchema>;

export interface SupportTicketItem {
  id: string;
  reference: string;
  category: SupportTicketCategory;
  status: SupportTicketStatus;
  subject: string;
  body: string;
  details: Record<string, unknown>;
  contactEmail: string;
  createdBy: { id: string; name: string } | null;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
  lastCustomerMessageAt: string | null;
  lastStaffMessageAt: string | null;
}

// ---------------------------------------------------------------------------
// Support threads (Phase 5 / Module 8)
// ---------------------------------------------------------------------------

export const supportMessageAuthorTypeSchema = z.enum(['CUSTOMER', 'STAFF']);
export type SupportMessageAuthorType = z.infer<typeof supportMessageAuthorTypeSchema>;

export interface SupportTicketMessageItem {
  id: string;
  authorType: SupportMessageAuthorType;
  authorName: string;
  body: string;
  /** Staff-only note. Never present in what the workspace receives. */
  internal: boolean;
  createdAt: string;
}

/** A ticket with its conversation: the original request is `body`, replies follow. */
export interface SupportTicketDetail extends SupportTicketItem {
  messages: SupportTicketMessageItem[];
}

/** A customer's reply from the app. Reopens a ticket that was waiting on them or resolved. */
export const replySupportTicketSchema = z.object({
  body: z.string().trim().min(2, 'Write a reply').max(5000),
});
export type ReplySupportTicketRequest = z.infer<typeof replySupportTicketSchema>;

/** Console → Support: every workspace's tickets. */
export const adminSupportTicketQuerySchema = paginationQuerySchema.extend({
  status: supportTicketStatusSchema.optional(),
  /** `active` = open, in progress or waiting on the customer. */
  state: z.enum(['active', 'closed']).optional(),
  category: supportTicketCategorySchema.optional(),
  tenantId: z.string().trim().min(1).max(64).optional(),
  q: z.string().trim().max(120).optional(),
});
export type AdminSupportTicketQuery = z.infer<typeof adminSupportTicketQuerySchema>;

export interface AdminSupportTicketItem extends SupportTicketItem {
  tenant: { id: string; name: string; slug: string };
  messageCount: number;
  /** True when the customer wrote last (or nobody has answered yet). */
  awaitingStaff: boolean;
}

export interface AdminSupportTicketDetail extends AdminSupportTicketItem {
  messages: SupportTicketMessageItem[];
}

/** A staff reply (emailed to the requester) or an internal note (never shown to them). */
export const adminSupportReplySchema = z.object({
  body: z.string().trim().min(2, 'Write a reply').max(10_000),
  internal: z.boolean().default(false),
  /** Status after this message. Default for a reply: waiting on the customer. */
  status: supportTicketStatusSchema.optional(),
});
export type AdminSupportReplyRequest = z.infer<typeof adminSupportReplySchema>;
export type AdminSupportReplyInput = z.input<typeof adminSupportReplySchema>;

export const updateSupportTicketSchema = z.object({ status: supportTicketStatusSchema });
export type UpdateSupportTicketRequest = z.infer<typeof updateSupportTicketSchema>;

/** Statuses that count as "still being worked". */
export const ACTIVE_SUPPORT_TICKET_STATUSES: readonly SupportTicketStatus[] = ['OPEN', 'IN_PROGRESS', 'WAITING_ON_CUSTOMER'];

/** `42` → `TF-000042`. */
export function supportTicketReference(number: number): string {
  return `TF-${String(number).padStart(6, '0')}`;
}

// ---------------------------------------------------------------------------
// Workspace lookup (sub-domain / `/w/{slug}` sign-in)
// ---------------------------------------------------------------------------

export const workspaceSlugParamSchema = z.object({ slug: z.string().trim().toLowerCase().min(2).max(48) });

export interface PublicWorkspace {
  slug: string;
  name: string;
  logoUrl: string | null;
  brandColor: string;
}
