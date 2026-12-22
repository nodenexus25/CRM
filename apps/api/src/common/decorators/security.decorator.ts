import { SetMetadata } from '@nestjs/common';

export const ALLOW_DURING_SECURITY_SETUP_KEY = 'tf:allowDuringSecuritySetup';

/**
 * Routes a member can reach before meeting the workspace's security policy:
 * enrolling 2FA when it is required, changing an expired password, reading the
 * session and signing out. Everything else answers 403
 * `TWO_FACTOR_SETUP_REQUIRED` / `PASSWORD_EXPIRED` until they comply.
 */
export const AllowDuringSecuritySetup = () => SetMetadata(ALLOW_DURING_SECURITY_SETUP_KEY, true);
