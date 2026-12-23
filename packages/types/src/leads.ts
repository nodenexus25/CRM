import { z } from 'zod';

import { emailSchema, paginationQuerySchema } from './common';

/**
 * Marketing site leads (Phase 5 / Module 7): demo requests and sales enquiries
 * from talentflow.app. A platform record, read only by staff in the console.
 */

export const LEAD_KINDS = ['DEMO', 'SALES', 'MIGRATION'] as const;
export type LeadKind = (typeof LEAD_KINDS)[number];

export const LEAD_STATUSES = ['NEW', 'CONTACTED', 'QUALIFIED', 'DISQUALIFIED', 'CONVERTED'] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];

export const LEAD_STATUS_LABELS: Record<LeadStatus, string> = {
  NEW: 'New',
  CONTACTED: 'Contacted',
  QUALIFIED: 'Qualified',
  DISQUALIFIED: 'Disqualified',
  CONVERTED: 'Converted',
};

export const TEAM_SIZES = ['1', '2-5', '6-15', '16-50', '51-200', '200+'] as const;
export type TeamSize = (typeof TEAM_SIZES)[number];

/** Systems people tell us they are moving from (matches the import presets). */
export const CURRENT_SYSTEMS = ['spreadsheets', 'zoho-recruit', 'ceipal', 'manatal', 'jobdiva', 'bullhorn', 'other', 'none'] as const;
export type CurrentSystem = (typeof CURRENT_SYSTEMS)[number];

const utmValue = z.string().trim().max(120).optional();

export const demoRequestSchema = z.object({
  kind: z.enum(LEAD_KINDS).default('DEMO'),
  name: z.string().trim().min(2, 'Tell us your name').max(120),
  email: emailSchema,
  company: z.string().trim().min(2, 'Which agency are you with?').max(160),
  phone: z
    .string()
    .trim()
    .max(32)
    .regex(/^[+()\d\s-]*$/, 'Digits, spaces and + ( ) - only')
    .optional()
    .or(z.literal('')),
  country: z.string().trim().length(2).toUpperCase().optional().or(z.literal('')),
  teamSize: z.enum(TEAM_SIZES),
  currentSystem: z.enum(CURRENT_SYSTEMS).optional(),
  message: z.string().trim().max(2000).optional().or(z.literal('')),
  /** Opt-in to product news. Never pre-ticked; the demo itself needs no consent beyond the request. */
  marketingConsent: z.boolean().default(false),
  /** Honeypot: humans never see this field. Anything in it is treated as a bot. */
  website: z.string().max(200).optional(),
  utm: z
    .object({ source: utmValue, medium: utmValue, campaign: utmValue, term: utmValue, content: utmValue })
    .partial()
    .optional(),
  /** The page the form was sent from (path only). */
  page: z.string().trim().max(200).optional(),
});
export type DemoRequest = z.infer<typeof demoRequestSchema>;

export interface DemoRequestResponse {
  received: true;
}

export interface LeadItem {
  id: string;
  kind: LeadKind;
  status: LeadStatus;
  name: string;
  email: string;
  company: string;
  phone: string | null;
  country: string | null;
  teamSize: string;
  currentSystem: string | null;
  message: string | null;
  marketingConsent: boolean;
  utm: Record<string, string> | null;
  page: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

export const leadQuerySchema = paginationQuerySchema.extend({
  status: z.enum(LEAD_STATUSES).optional(),
  kind: z.enum(LEAD_KINDS).optional(),
  q: z.string().trim().max(120).optional(),
});
export type LeadQuery = z.infer<typeof leadQuerySchema>;

export const updateLeadSchema = z
  .object({
    status: z.enum(LEAD_STATUSES).optional(),
    notes: z.string().trim().max(5000).nullable().optional(),
  })
  .refine((value) => value.status !== undefined || value.notes !== undefined, 'Nothing to change');
export type UpdateLeadRequest = z.infer<typeof updateLeadSchema>;
