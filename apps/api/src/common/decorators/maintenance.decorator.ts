import { SetMetadata } from '@nestjs/common';

export const ALLOW_DURING_MAINTENANCE_KEY = 'platform:allowDuringMaintenance';

/**
 * A route that keeps answering while the platform is in maintenance (any
 * mode): health checks, signing in and out, the public status, announcements,
 * payment-provider webhooks and email tracking pixels. This is the complete
 * list of exceptions, greppable in one place. Platform staff sessions are
 * never blocked.
 */
export const AllowDuringMaintenance = () => SetMetadata(ALLOW_DURING_MAINTENANCE_KEY, true);
