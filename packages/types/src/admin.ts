import { z } from 'zod';

/**
 * Platform admin (super admin only). Phase 4 close-out ships one view: the
 * background jobs that failed permanently, across every workspace.
 */

export const deadLetterQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  /** `open` (default) hides rows already marked resolved. */
  status: z.enum(['open', 'resolved', 'all']).default('open'),
  queue: z.string().trim().min(1).max(64).optional(),
});
export type DeadLetterQuery = z.infer<typeof deadLetterQuerySchema>;

export interface DeadLetterItem {
  id: string;
  queue: string;
  jobId: string;
  jobName: string;
  tenant: { id: string; name: string } | null;
  attemptsMade: number;
  maxAttempts: number;
  errorName: string;
  /** Redacted before storage: no emails, phone numbers or credentials. */
  errorMessage: string;
  failedAt: string;
  resolvedAt: string | null;
}
