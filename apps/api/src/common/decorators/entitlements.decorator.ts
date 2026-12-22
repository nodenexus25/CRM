import { SetMetadata } from '@nestjs/common';
import type { FeatureKey } from '@talentflow/types';

export const REQUIRES_FEATURE_KEY = 'entitlements:feature';
export const ALLOW_WHEN_READ_ONLY_KEY = 'entitlements:allowReadOnly';

/**
 * The route needs a plan feature. Without it, `EntitlementsGuard` answers
 * 402 `FEATURE_NOT_IN_PLAN` with the cheapest plan that has it.
 *
 * Put it on writes and on the screens that only exist for the feature. Never
 * put it on reads of data the workspace already has (exports, lists, details):
 * a downgrade must never take data away.
 */
export const RequiresFeature = (feature: FeatureKey) => SetMetadata(REQUIRES_FEATURE_KEY, feature);

/**
 * A non-GET route that keeps working while the workspace is read-only (trial
 * ended, payment overdue): auth, the user's own profile, notifications,
 * exports, report runs and billing itself. This is the complete list of
 * exceptions, greppable in one place.
 */
export const AllowWhenReadOnly = () => SetMetadata(ALLOW_WHEN_READ_ONLY_KEY, true);

export const ALLOW_WHEN_SUSPENDED_KEY = 'entitlements:allowSuspended';

/**
 * A route that keeps working while the workspace is suspended for
 * non-payment, so its admins can still sign in, see what is owed, pay and
 * export: auth, billing, the entitlements view and the user's own profile.
 * Every other route, reads included, answers 402 `TENANT_SUSPENDED`.
 */
export const AllowWhenSuspended = () => SetMetadata(ALLOW_WHEN_SUSPENDED_KEY, true);
