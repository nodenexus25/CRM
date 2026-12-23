import { z } from 'zod';

/**
 * A `true` / `false` flag. Exactly those strings, the way `configuration.ts`
 * reads them: `z.coerce.boolean()` would turn "false" into true, which once let
 * `COOKIE_SECURE=false` slip past the production check below.
 */
const envFlag = (fallback: boolean) =>
  z
    .enum(['true', 'false', ''])
    .optional()
    .transform((value) => (value === 'true' ? true : value === 'false' ? false : fallback));

/**
 * Boot-time environment contract.
 *
 * The process refuses to start when this fails, so a misconfigured deployment
 * fails fast at deploy time instead of at the first request.
 */
export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),

    APP_NAME: z.string().trim().min(1).default('TalentFlow'),
    APP_URL: z.string().trim().url().default('http://localhost:3000'),
    API_URL: z.string().trim().url().default('http://localhost:4000'),
    API_PREFIX: z.string().trim().min(1).default('api/v1'),
    WEB_ORIGIN: z.string().trim().default('http://localhost:3000'),
    ROOT_DOMAIN: z.string().trim().default('talentflow.app'),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),

    /** Runtime role (`talentflow_app`): DML only, bound by RLS. */
    DATABASE_URL: z.string().trim().min(1, 'DATABASE_URL is required'),
    /** System role (`talentflow_system`) for audited `asSystem()` paths; falls back to DATABASE_URL outside production. */
    DATABASE_SYSTEM_URL: z.string().trim().optional(),
    REDIS_URL: z.string().trim().min(1).default('redis://localhost:6380'),

    CHROMIUM_EXECUTABLE_PATH: z.string().trim().optional(),
    PDF_RENDER_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(120_000).default(20_000),
    S3_ENDPOINT: z.string().trim().url().default('http://localhost:9020'),
    S3_REGION: z.string().trim().default('us-east-1'),
    /** Empty (both keys) = the AWS default credential chain: the ECS task role or EC2 instance profile. */
    S3_ACCESS_KEY: z.string().trim().default('talentflow'),
    S3_SECRET_KEY: z.string().trim().default('talentflow123'),
    S3_BUCKET: z.string().trim().min(1).default('talentflow-files'),
    S3_FORCE_PATH_STYLE: envFlag(true),
    S3_PUBLIC_URL: z.string().trim().default('http://localhost:9020'),
    S3_SIGNED_URL_TTL: z.coerce.number().int().min(60).max(86400).default(900),

    JWT_ACCESS_SECRET: z.string().trim().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
    JWT_REFRESH_SECRET: z.string().trim().min(32, 'JWT_REFRESH_SECRET must be at least 32 characters'),
    JWT_ACCESS_TTL: z.string().trim().default('15m'),
    JWT_REFRESH_TTL: z.string().trim().default('30d'),

    ARGON2_MEMORY_COST: z.coerce.number().int().min(8192).default(19456),
    ARGON2_TIME_COST: z.coerce.number().int().min(1).max(10).default(2),
    ARGON2_PARALLELISM: z.coerce.number().int().min(1).max(8).default(1),

    COOKIE_DOMAIN: z.string().trim().default('localhost'),
    COOKIE_SECURE: envFlag(false),

    SMTP_HOST: z.string().trim().default('localhost'),
    SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(1035),
    SMTP_SECURE: envFlag(false),
    SMTP_USER: z.string().trim().optional(),
    SMTP_PASSWORD: z.string().trim().optional(),
    MAIL_FROM: z.string().trim().default('TalentFlow <no-reply@talentflow.local>'),
    MAIL_COMPANY_ADDRESS: z.string().trim().max(300).optional(),
    MAILPIT_UI_URL: z.string().trim().default('http://localhost:8035'),
    /** HMAC key for open/click/unsubscribe links; derived from JWT_ACCESS_SECRET when unset. */
    EMAIL_TRACKING_SECRET: z.string().trim().min(32).optional(),
    /** Shared secret a mail provider sends in `x-webhook-secret`; the bounce webhook is off when unset. */
    EMAIL_WEBHOOK_SECRET: z.string().trim().min(16).optional(),

    /** Tenants with fewer applications than this read every metric live, skipping rollups. */
    METRICS_LIVE_ROW_THRESHOLD: z.coerce.number().int().min(0).default(20_000),
    /** Seconds a metrics response stays in the Redis cache. */
    METRICS_CACHE_TTL: z.coerce.number().int().min(0).max(3600).default(300),

    THROTTLE_TTL: z.coerce.number().int().min(1).default(60),
    THROTTLE_LIMIT: z.coerce.number().int().min(1).default(120),
    THROTTLE_AUTH_TTL: z.coerce.number().int().min(1).default(60),
    THROTTLE_AUTH_LIMIT: z.coerce.number().int().min(1).default(10),

    // Billing (Phase 5 / Module 2).
    BILLING_FAKE_ENABLED: z.enum(['true', 'false']).optional(),
    STRIPE_ENABLED: z.enum(['true', 'false']).optional(),
    STRIPE_SECRET_KEY: z.string().trim().optional(),
    STRIPE_WEBHOOK_SECRET: z.string().trim().optional(),
    RAZORPAY_ENABLED: z.enum(['true', 'false']).optional(),
    RAZORPAY_KEY_ID: z.string().trim().optional(),
    RAZORPAY_KEY_SECRET: z.string().trim().optional(),
    RAZORPAY_WEBHOOK_SECRET: z.string().trim().optional(),
    BILLING_SELLER_GSTIN: z
      .string()
      .trim()
      .regex(/^([0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z])?$/, 'BILLING_SELLER_GSTIN must be a 15-character GSTIN')
      .optional(),
    BILLING_INVOICE_PREFIX: z.string().trim().regex(/^[A-Z0-9]{1,6}$/, 'BILLING_INVOICE_PREFIX: 1–6 capitals/digits').optional(),
    BILLING_SELLER_STATE_CODE: z.string().trim().regex(/^\d{2}$/, 'BILLING_SELLER_STATE_CODE: two-digit GST state code').optional(),

    // Account security & compliance (Phase 5 / Module 4)
    /** 32-byte key (hex or base64) for TOTP secrets and SSO secrets at rest; derived from JWT_ACCESS_SECRET when unset (not in production). */
    SECURITY_ENCRYPTION_KEY: z.string().trim().optional(),
    HIBP_ENABLED: z.enum(['true', 'false']).default('true'),
    HIBP_TIMEOUT_MS: z.coerce.number().int().min(100).max(10_000).default(2000),
    TRUSTED_DEVICE_DAYS: z.coerce.number().int().min(1).max(90).default(30),
    WORKSPACE_DELETION_COOLING_DAYS: z.coerce.number().int().min(0).max(90).default(7),
    INVOICE_RETENTION_YEARS: z.coerce.number().int().min(1).max(20).default(8),
    /** Phase 5 / Module 5: platform console. Comma-separated CIDRs; empty = any network. */
    PLATFORM_ADMIN_IP_ALLOWLIST: z.string().trim().optional(),
    PLATFORM_SESSION_HOURS: z.coerce.number().int().min(1).max(72).default(8),
    /** USD per unit of each billing currency, `INR:0.012,EUR:1.08`. */
    PLATFORM_FX_RATES: z.string().trim().default('INR:0.012'),
    /** What one AI credit / one resume parse costs us, in USD (for AI cost vs revenue). */
    AI_CREDIT_COST_USD: z.coerce.number().min(0).max(10).default(0.002),
    AI_PARSE_COST_USD: z.coerce.number().min(0).max(10).default(0.01),

    // Production runtime (Phase 5 / Module 6)
    /** `all` (default): HTTP + workers in one process; `api`: HTTP only; `worker`: queues only (+ /health). */
    PROCESS_ROLE: z.enum(['all', 'api', 'worker']).default('all'),
    /** Port the `worker` role answers health checks on (the API port is not exposed for workers). */
    WORKER_HEALTH_PORT: z.coerce.number().int().min(1).max(65535).optional(),
    /** Proxies in front of the API that append to X-Forwarded-For (Caddy or the ALB = 1; a CDN in front of them = 2). */
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(1),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    /** `json` (one object per line, for CloudWatch / Loki) or `text` (Nest's console format). Defaults to json in production. */
    LOG_FORMAT: z.enum(['json', 'text']).optional(),
    APP_VERSION: z.string().trim().max(64).optional(),
    SENTRY_DSN: z.string().trim().url().optional().or(z.literal('')),
    SENTRY_ENVIRONMENT: z.string().trim().max(64).optional(),
    SENTRY_TRACES_SAMPLE_RATE: z.coerce.number().min(0).max(1).default(0),
    /** Cloudflare Turnstile on signup, forgot-password and the demo form; empty = off. */
    TURNSTILE_SECRET_KEY: z.string().trim().optional(),
    /** Amazon SES: configuration set that publishes bounces/complaints to SNS (header on every send). */
    SES_CONFIGURATION_SET: z.string().trim().max(64).optional(),
    /** SNS topic ARNs whose SES notifications we accept (comma-separated); empty = the SNS endpoint is off. */
    SES_SNS_TOPIC_ARNS: z.string().trim().optional(),

    // Onboarding & support (Phase 5 / Module 3)
    BLOCKED_SIGNUP_DOMAINS: z.string().trim().default(''),
    ALLOW_DISPOSABLE_EMAIL: z.enum(['true', 'false']).default('false'),
    SUPPORT_EMAIL: z.string().trim().email().default('support@talentflow.app'),
    /** Demo and sales requests from the marketing site go here (defaults to SUPPORT_EMAIL). */
    SALES_EMAIL: z.string().trim().email().optional().or(z.literal('')),

    LLM_PROVIDER: z.enum(['openai', 'anthropic', 'regex', 'none']).default('regex'),
    LLM_API_KEY: z.string().trim().optional(),
    // Defaults depend on the provider (see `configuration.ts`).
    LLM_MODEL: z.string().trim().optional(),
    LLM_BASE_URL: z.string().trim().optional(),
    LLM_TIMEOUT_MS: z.coerce.number().int().min(1000).max(600_000).default(60_000),
    EMBEDDING_PROVIDER: z.enum(['openai', 'local']).default('local'),
    EMBEDDING_API_KEY: z.string().trim().optional(),
    EMBEDDING_MODEL: z.string().trim().optional(),
    EMBEDDING_BASE_URL: z.string().trim().optional(),

    // Integrations (Phase 6). Test doubles stand in for partner APIs outside production.
    INTEGRATIONS_FAKE_ENABLED: envFlag(true),
    /** Job-board posting APIs (Module 3); empty = that board is off. */
    NAUKRI_API_URL: z.string().trim().url().optional().or(z.literal('')),
    NAUKRI_API_KEY: z.string().trim().optional(),
    DICE_API_URL: z.string().trim().url().optional().or(z.literal('')),
    DICE_API_KEY: z.string().trim().optional(),
    // Phase 6 / Module 5: mailbox and calendar sync (OAuth apps).
    GOOGLE_CLIENT_ID: z.string().trim().optional(),
    GOOGLE_CLIENT_SECRET: z.string().trim().optional(),
    MICROSOFT_CLIENT_ID: z.string().trim().optional(),
    MICROSOFT_CLIENT_SECRET: z.string().trim().optional(),
    MICROSOFT_TENANT: z.string().trim().default('common'),
    // Phase 6 / Module 4: public API and webhooks.
    API_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).max(100_000).default(300),
    WEBHOOK_ALLOW_PRIVATE_TARGETS: envFlag(false),
    WEBHOOK_TIMEOUT_MS: z.coerce.number().int().min(1000).max(30_000).default(10_000),

    SEED_DEMO_EMAIL: z.string().trim().default('admin@acme-demo.test'),
    SEED_DEMO_PASSWORD: z.string().trim().default('Passw0rd!23'),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV !== 'production') return;

    const forbidden = ['JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET'] as const;
    for (const key of forbidden) {
      if (env[key].includes('dev-only') || env[key].includes('change-me')) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [key],
          message: `${key} still contains the development placeholder — set a real secret in production`,
        });
      }
    }
    if (!env.SECURITY_ENCRYPTION_KEY) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['SECURITY_ENCRYPTION_KEY'], message: 'SECURITY_ENCRYPTION_KEY is required in production (32 random bytes, hex or base64)' });
    }
    if (env.BILLING_FAKE_ENABLED === 'true') {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['BILLING_FAKE_ENABLED'], message: 'The fake payment provider cannot run in production' });
    }
    for (const [flag, keys] of [
      ['STRIPE_ENABLED', ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET']],
      ['RAZORPAY_ENABLED', ['RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET']],
    ] as const) {
      if (env[flag] !== 'true') continue;
      for (const key of keys) {
        if (!env[key]) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [key], message: `${key} is required when ${flag}=true` });
      }
    }
    if (!env.DATABASE_SYSTEM_URL) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['DATABASE_SYSTEM_URL'],
        message: 'DATABASE_SYSTEM_URL is required in production (the talentflow_system role)',
      });
    }
    if (!env.COOKIE_SECURE) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['COOKIE_SECURE'],
        message: 'COOKIE_SECURE must be true in production',
      });
    }
  });

export type Env = z.infer<typeof envSchema>;

/** Used by `ConfigModule.forRoot({ validate })`. */
export function validateEnv(raw: Record<string, unknown>): Env {
  const result = envSchema.safeParse(raw);
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `  • ${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  return result.data;
}
