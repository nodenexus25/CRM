import { z } from 'zod';

import { idSchema } from './common';
import { commissionRoleSchema, type CommissionRole } from './enums';

/**
 * Commission splits: how credit for one placement is shared. The set is
 * replaced as a whole; percentages must be positive and sum to at most 100,
 * and a user may hold each role on a placement only once.
 */
export const commissionSplitInputSchema = z.object({
  userId: idSchema,
  role: commissionRoleSchema,
  percentage: z.coerce.number().gt(0).max(100),
});
export type CommissionSplitInput = z.infer<typeof commissionSplitInputSchema>;

export const replaceCommissionSplitsSchema = z.object({
  splits: z.array(commissionSplitInputSchema).max(20),
});
export type ReplaceCommissionSplitsRequest = z.infer<typeof replaceCommissionSplitsSchema>;

export interface CommissionSplitItem {
  id: string;
  placementId: string;
  user: { id: string; fullName: string };
  role: CommissionRole;
  percentage: number;
}

export interface CommissionSplitSet {
  placementId: string;
  splits: CommissionSplitItem[];
  totalPercentage: number;
}
