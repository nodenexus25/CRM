import { z } from 'zod';

import { currencySchema, idSchema, moneyCentsSchema, paginationQuerySchema, sortDirSchema } from './common';
import { dealStageSchema, type DealStage } from './enums';

/**
 * Business-development deals: a prospective piece of client work moving from
 * lead to won or lost. Value is in the smallest currency unit; probability is
 * a 0–100 percentage that, when null, falls back to the stage default
 * (`DEAL_STAGE_PROBABILITY`).
 */

export const createDealSchema = z.object({
  name: z.string().trim().min(1).max(160),
  clientId: idSchema.nullable().optional(),
  contactId: idSchema.nullable().optional(),
  ownerId: idSchema.nullable().optional(),
  stage: dealStageSchema.default('LEAD'),
  valueCents: moneyCentsSchema.default(0),
  currency: currencySchema.optional(),
  probability: z.coerce.number().int().min(0).max(100).nullable().optional(),
  expectedCloseDate: z.coerce.date().nullable().optional(),
  source: z.string().trim().max(80).nullable().optional(),
  notes: z.string().trim().max(4000).nullable().optional(),
  lostReason: z.string().trim().max(400).nullable().optional(),
});
export type CreateDealRequest = z.input<typeof createDealSchema>;
export type CreateDealInput = z.infer<typeof createDealSchema>;

export const updateDealSchema = createDealSchema
  .omit({ stage: true, valueCents: true })
  .partial()
  .extend({
    stage: dealStageSchema.optional(),
    valueCents: moneyCentsSchema.optional(),
  });
export type UpdateDealRequest = z.infer<typeof updateDealSchema>;

export const dealQuerySchema = paginationQuerySchema.extend({
  stage: z.union([dealStageSchema, z.array(dealStageSchema)]).optional(),
  ownerId: idSchema.optional(),
  clientId: idSchema.optional(),
  /** `open` = any stage before won/lost. */
  state: z.enum(['open', 'won', 'lost', 'all']).default('all'),
  sortBy: z.enum(['createdAt', 'updatedAt', 'expectedCloseDate', 'valueCents', 'name']).default('updatedAt'),
  sortDir: sortDirSchema.default('desc'),
});
export type DealQuery = z.infer<typeof dealQuerySchema>;

export interface DealListItem {
  id: string;
  name: string;
  stage: DealStage;
  valueCents: number;
  currency: string;
  /** Explicit probability, or null when the stage default applies. */
  probability: number | null;
  /** The probability actually used for weighting. */
  effectiveProbability: number;
  weightedValueCents: number;
  expectedCloseDate: string | null;
  closedAt: string | null;
  lostReason: string | null;
  source: string | null;
  notes: string | null;
  client: { id: string; name: string } | null;
  contact: { id: string; fullName: string } | null;
  owner: { id: string; fullName: string } | null;
  createdAt: string;
  updatedAt: string;
}

export interface DealPipelineSummary {
  currency: string;
  stages: { stage: DealStage; count: number; valueCents: number; weightedValueCents: number }[];
  openCount: number;
  openValueCents: number;
  weightedOpenValueCents: number;
  /** Won ÷ (won + lost) among deals closed in the filter, or null when none closed. */
  winRate: number | null;
}
