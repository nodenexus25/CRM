/**
 * Runs before any application module is imported (Jest `setupFiles`).
 *
 * Two things have to happen in this order:
 *
 *  1. `.env` is loaded, because `src/env.ts` and `src/config/validation.ts`
 *     expect the same defaults a normal boot would have.
 *  2. The environment is then *overridden* onto the test database, the test
 *     Redis logical database and a throttler limit high enough that a suite
 *     making dozens of requests never trips a 429.
 *
 * `src/env.ts` calls `dotenv.config()` without `override`, so anything assigned
 * here wins — which is exactly the guarantee the suite relies on.
 */
import { resolve } from 'node:path';

import { config as loadEnv } from 'dotenv';

for (const file of ['../../.env', '.env.local', '.env']) {
  loadEnv({ path: resolve(process.cwd(), file), quiet: true });
}

import { ownerTestUrl, rlsTestUrl, systemTestUrl, testRedisUrl } from './utils/test-env';

// The API runs exactly as production does: the restricted runtime role (no
// BYPASSRLS, owns nothing) for requests and jobs, the system role for
// `asSystem()`. Fixtures and truncation use the owner via `getSystemPrisma()`.
const ownerUrl = ownerTestUrl();
const appUrl = rlsTestUrl();
const systemUrl = systemTestUrl();

process.env.NODE_ENV = 'test';
process.env.DATABASE_MIGRATION_URL = ownerUrl;
process.env.DATABASE_URL = appUrl;
process.env.DATABASE_SYSTEM_URL = systemUrl;
process.env.REDIS_URL = testRedisUrl();

// Integration suites fire many requests from one IP; per-route limits are baked
// into decorators when the controller class is defined, so they must be lifted
// before the module graph is imported.
process.env.THROTTLE_LIMIT = '1000000';
process.env.THROTTLE_AUTH_LIMIT = '1000000';
process.env.THROTTLE_TTL = '60';
process.env.THROTTLE_AUTH_TTL = '60';

// The bounce webhook refuses every call until a shared secret is configured.
process.env.EMAIL_WEBHOOK_SECRET = 'e2e-webhook-secret-value';
// Module 6: the SES/SNS endpoint accepts only configured topics.
process.env.SES_SNS_TOPIC_ARNS = 'arn:aws:sns:ap-south-1:000000000000:talentflow-e2e-ses';
// Turnstile stays off in e2e (unit-tested with a stub fetcher).
process.env.TURNSTILE_SECRET_KEY = '';
// Phase 6 / Module 4: webhook receivers in tests listen on 127.0.0.1 over plain http.
process.env.WEBHOOK_ALLOW_PRIVATE_TARGETS = 'true';

// Billing (Phase 5): the fake provider, and a GST-registered seller in
// Karnataka so CGST/SGST, IGST and export invoices are all exercised.
process.env.BILLING_FAKE_ENABLED = 'true';
// Module 4: no calls to the breach API from tests (the range client is unit-tested with a stub).
process.env.HIBP_ENABLED = 'false';
process.env.WORKSPACE_DELETION_COOLING_DAYS = '14';
process.env.BILLING_FAKE_WEBHOOK_SECRET = 'e2e-fake-billing-secret';
process.env.STRIPE_ENABLED = 'false';
process.env.RAZORPAY_ENABLED = 'false';
process.env.BILLING_SELLER_LEGAL_NAME = 'TalentFlow Technologies Pvt Ltd';
process.env.BILLING_SELLER_ADDRESS = 'Bengaluru, Karnataka 560001';
process.env.BILLING_SELLER_GSTIN = '29ABCDE1234F1Z5';
process.env.BILLING_SELLER_STATE_CODE = '29';
process.env.BILLING_LUT_REFERENCE = 'AD290326000123A';

process.env.LOG_LEVEL = 'silent';
process.env.PRISMA_LOG = 'false';
