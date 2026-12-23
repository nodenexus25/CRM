import { createHash, createHmac } from 'node:crypto';

import type { Env } from './validation';

/**
 * Nested, typed view of the environment. `ConfigService<AppConfig, true>` uses
 * this shape so reads are checked at compile time.
 */
export interface AppConfig {
  nodeEnv: Env['NODE_ENV'];
  isProduction: boolean;
  isDevelopment: boolean;
  isTest: boolean;
  appName: string;
  appUrl: string;
  apiUrl: string;
  apiPrefix: string;
  webOrigin: string;
  rootDomain: string;
  port: number;

  database: { url: string; systemUrl: string };

  /** Phase 5 / Module 6: process role, logs, error reporting, bot protection, SES. */
  runtime: {
    processRole: 'all' | 'api' | 'worker';
    workerHealthPort: number | null;
    trustProxyHops: number;
    logLevel: string;
    logFormat: 'json' | 'text';
    version: string;
  };
  turnstile: { secretKey: string | null };
  ses: { configurationSet: string | null; snsTopicArns: string[] };

  /** Phase 5 billing: providers, seller tax details, lifecycle windows. */
  billing: {
    fake: { enabled: boolean; webhookSecret: string };
    stripe: { enabled: boolean; secretKey: string; webhookSecret: string; apiBase: string };
    razorpay: { enabled: boolean; keyId: string; keySecret: string; webhookSecret: string; apiBase: string };
    seller: {
      legalName: string;
      address: string;
      gstin: string | null;
      stateCode: string;
      sacCode: string;
      lutReference: string | null;
      gstRate: number;
      invoicePrefix: string;
    };
    trialReminderDays: number[];
    pastDueGraceDays: number;
    suspendAfterDays: number;
    deleteAfterDays: number;
  };
  redis: { url: string };

  /** Chromium used for PDF rendering; empty = the browser Playwright installed. */
  pdf: { chromiumExecutablePath: string | null; timeoutMs: number };

  storage: {
    endpoint: string;
    region: string;
    accessKey: string;
    secretKey: string;
    bucket: string;
    forcePathStyle: boolean;
    publicUrl: string;
    signedUrlTtl: number;
  };

  jwt: {
    accessSecret: string;
    refreshSecret: string;
    accessTtl: string;
    refreshTtl: string;
  };

  argon2: { memoryCost: number; timeCost: number; parallelism: number };

  cookie: {
    domain: string;
    secure: boolean;
    accessName: string;
    refreshName: string;
    csrfName: string;
    csrfHeader: string;
  };

  mail: {
    host: string;
    port: number;
    secure: boolean;
    user?: string;
    password?: string;
    from: string;
    /** Postal address in every email footer (anti-spam laws expect one on commercial mail). */
    companyAddress: string | null;
    mailpitUiUrl: string;
    trackingSecret: string;
    webhookSecret: string | null;
  };

  metrics: { liveRowThreshold: number; cacheTtlSeconds: number };

  throttle: { ttl: number; limit: number; authTtl: number; authLimit: number };


  ai: {
    provider: 'openai' | 'anthropic' | 'regex' | 'none';
    apiKey?: string;
    model: string;
    baseUrl: string;
    timeoutMs: number;
    embeddings: {
      provider: 'openai' | 'local';
      apiKey?: string;
      model: string;
      baseUrl: string;
    };
  };

  /** Phase 6 integrations. `fakeEnabled`: test doubles for partner APIs (never in production). */
  integrations: {
    fakeEnabled: boolean;
    jobBoards: Record<'NAUKRI' | 'DICE', { apiUrl: string; apiKey: string } | null>;
    /** Phase 6 / Module 5: OAuth apps for mailbox and calendar sync; null = not configured. */
    oauth: {
      GOOGLE: { clientId: string; clientSecret: string } | null;
      MICROSOFT: { clientId: string; clientSecret: string; tenant: string } | null;
    };
  };

  /** Phase 6 / Module 4: public API keys and outgoing webhooks. */
  openApi: {
    /** Requests per minute per API key. */
    rateLimitPerMinute: number;
    /** Allow webhook URLs on private, loopback and link-local addresses, and plain http (development and tests only). */
    allowPrivateTargets: boolean;
    webhookTimeoutMs: number;
  };

  seed: { demoEmail: string; demoPassword: string };

  /** Phase 5 / Module 4: second factor, password policy, data rights. */
  security: {
    /** Raw 32-byte AES-256-GCM key. */
    encryptionKey: Buffer;
    hibpEnabled: boolean;
    hibpTimeoutMs: number;
    trustedDeviceDays: number;
    deletionCoolingDays: number;
    invoiceRetentionYears: number;
  };

  /** Phase 5 / Module 5: the super admin console. */
  platform: {
    /** CIDR blocks allowed to use the platform sign-in and console; empty = any. */
    adminIpAllowlist: string[];
    /** Platform sessions end this many hours after sign-in, however active. */
    sessionHours: number;
    /** USD per unit of a billing currency, for MRR in one currency. */
    fxRates: Record<string, number>;
    aiCreditCostUsd: number;
    aiParseCostUsd: number;
  };

  /** Phase 5 / Module 3: signup checks and the support inbox. */
  onboarding: {
    /** Extra domains refused at signup, on top of the built-in disposable list. */
    blockedSignupDomains: string[];
    /** Turns the disposable-address check off (local testing with throw-away inboxes). */
    allowDisposableEmail: boolean;
    /** Where new support tickets and migration requests are sent. */
    supportEmail: string;
    salesEmail: string;
  };
}

/** Cookie names are fixed constants shared with the web app's BFF routes. */
export const COOKIE_NAMES = {
  access: 'tf_at',
  refresh: 'tf_rt',
  csrf: 'tf_csrf',
} as const;

export const CSRF_HEADER = 'x-csrf-token';

export function configuration(): AppConfig {
  // `ConfigModule` validated and stored the parsed env before this factory runs.
  const env = process.env as unknown as Record<string, string | undefined>;
  const nodeEnv = (env.NODE_ENV ?? 'development') as AppConfig['nodeEnv'];

  return {
    nodeEnv,
    isProduction: nodeEnv === 'production',
    isDevelopment: nodeEnv === 'development',
    isTest: nodeEnv === 'test',
    appName: env.APP_NAME ?? 'TalentFlow',
    appUrl: env.APP_URL ?? 'http://localhost:3000',
    apiUrl: env.API_URL ?? 'http://localhost:4000',
    apiPrefix: env.API_PREFIX ?? 'api/v1',
    webOrigin: env.WEB_ORIGIN ?? 'http://localhost:3000',
    rootDomain: env.ROOT_DOMAIN ?? 'talentflow.app',
    port: Number(env.PORT ?? 4000),

    database: { url: env.DATABASE_URL ?? '', systemUrl: env.DATABASE_SYSTEM_URL || env.DATABASE_URL || '' },

    runtime: {
      processRole: (env.PROCESS_ROLE ?? 'all') as AppConfig['runtime']['processRole'],
      workerHealthPort: env.WORKER_HEALTH_PORT ? Number(env.WORKER_HEALTH_PORT) : null,
      trustProxyHops: env.TRUST_PROXY_HOPS === undefined || env.TRUST_PROXY_HOPS === '' ? 1 : Number(env.TRUST_PROXY_HOPS),
      logLevel: env.LOG_LEVEL ?? 'info',
      logFormat: (env.LOG_FORMAT ?? (nodeEnv === 'production' ? 'json' : 'text')) as 'json' | 'text',
      version: env.APP_VERSION || '0.1.0',
    },
    turnstile: { secretKey: env.TURNSTILE_SECRET_KEY || null },
    ses: {
      configurationSet: env.SES_CONFIGURATION_SET || null,
      snsTopicArns: (env.SES_SNS_TOPIC_ARNS ?? '')
        .split(',')
        .map((arn) => arn.trim())
        .filter(Boolean),
    },

    billing: {
      // The fake provider backs local development and the test suites; it can
      // never be on in production (validation refuses it).
      fake: {
        enabled: (env.BILLING_FAKE_ENABLED ?? (nodeEnv === 'production' ? 'false' : 'true')) === 'true',
        webhookSecret: env.BILLING_FAKE_WEBHOOK_SECRET ?? 'fake-billing-webhook-secret-dev-only',
      },
      stripe: {
        enabled: env.STRIPE_ENABLED === 'true',
        secretKey: env.STRIPE_SECRET_KEY ?? '',
        webhookSecret: env.STRIPE_WEBHOOK_SECRET ?? '',
        apiBase: env.STRIPE_API_BASE ?? 'https://api.stripe.com',
      },
      razorpay: {
        enabled: env.RAZORPAY_ENABLED === 'true',
        keyId: env.RAZORPAY_KEY_ID ?? '',
        keySecret: env.RAZORPAY_KEY_SECRET ?? '',
        webhookSecret: env.RAZORPAY_WEBHOOK_SECRET ?? '',
        apiBase: env.RAZORPAY_API_BASE ?? 'https://api.razorpay.com',
      },
      seller: {
        legalName: env.BILLING_SELLER_LEGAL_NAME ?? 'TalentFlow (set BILLING_SELLER_LEGAL_NAME)',
        address: env.BILLING_SELLER_ADDRESS ?? '',
        gstin: env.BILLING_SELLER_GSTIN?.trim() || null,
        stateCode: env.BILLING_SELLER_STATE_CODE ?? '29',
        sacCode: env.BILLING_SAC_CODE ?? '998314',
        lutReference: env.BILLING_LUT_REFERENCE?.trim() || null,
        gstRate: Number(env.BILLING_GST_RATE ?? 18),
        invoicePrefix: env.BILLING_INVOICE_PREFIX ?? 'TF',
      },
      trialReminderDays: (env.BILLING_TRIAL_REMINDER_DAYS ?? '7,11,13')
        .split(',')
        .map((value) => Number(value.trim()))
        .filter((value) => Number.isFinite(value) && value > 0),
      pastDueGraceDays: Number(env.BILLING_PAST_DUE_GRACE_DAYS ?? 7),
      suspendAfterDays: Number(env.BILLING_SUSPEND_AFTER_DAYS ?? 30),
      deleteAfterDays: Number(env.BILLING_DELETE_AFTER_DAYS ?? 90),
    },
    redis: { url: env.REDIS_URL ?? 'redis://localhost:6380' },

    pdf: {
      chromiumExecutablePath: env.CHROMIUM_EXECUTABLE_PATH?.trim() || null,
      timeoutMs: Number(env.PDF_RENDER_TIMEOUT_MS ?? 20_000),
    },

    storage: {
      endpoint: env.S3_ENDPOINT ?? 'http://localhost:9020',
      region: env.S3_REGION ?? 'us-east-1',
      accessKey: env.S3_ACCESS_KEY ?? 'talentflow',
      secretKey: env.S3_SECRET_KEY ?? 'talentflow123',
      bucket: env.S3_BUCKET ?? 'talentflow-files',
      forcePathStyle: env.S3_FORCE_PATH_STYLE !== 'false',
      publicUrl: env.S3_PUBLIC_URL ?? env.S3_ENDPOINT ?? 'http://localhost:9020',
      signedUrlTtl: Number(env.S3_SIGNED_URL_TTL ?? 900),
    },

    jwt: {
      accessSecret: env.JWT_ACCESS_SECRET ?? '',
      refreshSecret: env.JWT_REFRESH_SECRET ?? '',
      accessTtl: env.JWT_ACCESS_TTL ?? '15m',
      refreshTtl: env.JWT_REFRESH_TTL ?? '30d',
    },

    argon2: {
      memoryCost: Number(env.ARGON2_MEMORY_COST ?? 19456),
      timeCost: Number(env.ARGON2_TIME_COST ?? 2),
      parallelism: Number(env.ARGON2_PARALLELISM ?? 1),
    },

    cookie: {
      domain: env.COOKIE_DOMAIN ?? 'localhost',
      secure: env.COOKIE_SECURE === 'true',
      accessName: COOKIE_NAMES.access,
      refreshName: COOKIE_NAMES.refresh,
      csrfName: COOKIE_NAMES.csrf,
      csrfHeader: CSRF_HEADER,
    },

    mail: {
      host: env.SMTP_HOST ?? 'localhost',
      port: Number(env.SMTP_PORT ?? 1035),
      secure: env.SMTP_SECURE === 'true',
      user: env.SMTP_USER || undefined,
      password: env.SMTP_PASSWORD || undefined,
      from: env.MAIL_FROM ?? 'TalentFlow <no-reply@talentflow.local>',
      companyAddress: env.MAIL_COMPANY_ADDRESS?.trim() || null,
      mailpitUiUrl: env.MAILPIT_UI_URL ?? 'http://localhost:8035',
      trackingSecret:
        env.EMAIL_TRACKING_SECRET ||
        createHmac('sha256', env.JWT_ACCESS_SECRET ?? '').update('talentflow:email-tracking').digest('base64url'),
      webhookSecret: env.EMAIL_WEBHOOK_SECRET || null,
    },

    metrics: {
      liveRowThreshold: Number(env.METRICS_LIVE_ROW_THRESHOLD ?? 20_000),
      cacheTtlSeconds: Number(env.METRICS_CACHE_TTL ?? 300),
    },

    throttle: {
      ttl: Number(env.THROTTLE_TTL ?? 60),
      limit: Number(env.THROTTLE_LIMIT ?? 120),
      authTtl: Number(env.THROTTLE_AUTH_TTL ?? 60),
      authLimit: Number(env.THROTTLE_AUTH_LIMIT ?? 10),
    },

    ai: resolveAiConfig(env),

    integrations: {
      fakeEnabled: nodeEnv !== 'production' && (env.INTEGRATIONS_FAKE_ENABLED === undefined ? true : env.INTEGRATIONS_FAKE_ENABLED !== 'false'),
      jobBoards: {
        NAUKRI: env.NAUKRI_API_URL && env.NAUKRI_API_KEY ? { apiUrl: env.NAUKRI_API_URL, apiKey: env.NAUKRI_API_KEY } : null,
        DICE: env.DICE_API_URL && env.DICE_API_KEY ? { apiUrl: env.DICE_API_URL, apiKey: env.DICE_API_KEY } : null,
      },
      oauth: {
        GOOGLE:
          env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
            ? { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET }
            : null,
        MICROSOFT:
          env.MICROSOFT_CLIENT_ID && env.MICROSOFT_CLIENT_SECRET
            ? { clientId: env.MICROSOFT_CLIENT_ID, clientSecret: env.MICROSOFT_CLIENT_SECRET, tenant: env.MICROSOFT_TENANT || 'common' }
            : null,
      },
    },

    openApi: {
      rateLimitPerMinute: Number(env.API_RATE_LIMIT_PER_MINUTE ?? 300),
      allowPrivateTargets: nodeEnv !== 'production' && env.WEBHOOK_ALLOW_PRIVATE_TARGETS === 'true',
      webhookTimeoutMs: Number(env.WEBHOOK_TIMEOUT_MS ?? 10_000),
    },

    seed: {
      demoEmail: env.SEED_DEMO_EMAIL ?? 'admin@acme-demo.test',
      demoPassword: env.SEED_DEMO_PASSWORD ?? 'Passw0rd!23',
    },
    security: {
      encryptionKey: resolveEncryptionKey(env.SECURITY_ENCRYPTION_KEY, env.JWT_ACCESS_SECRET ?? ''),
      hibpEnabled: env.HIBP_ENABLED !== 'false',
      hibpTimeoutMs: Number(env.HIBP_TIMEOUT_MS ?? 2000),
      trustedDeviceDays: Number(env.TRUSTED_DEVICE_DAYS ?? 30),
      deletionCoolingDays: Number(env.WORKSPACE_DELETION_COOLING_DAYS ?? 7),
      invoiceRetentionYears: Number(env.INVOICE_RETENTION_YEARS ?? 8),
    },
    platform: {
      adminIpAllowlist: (env.PLATFORM_ADMIN_IP_ALLOWLIST ?? '')
        .split(',')
        .map((entry) => entry.trim())
        .filter(Boolean),
      sessionHours: Number(env.PLATFORM_SESSION_HOURS ?? 8),
      fxRates: parseFxRates(env.PLATFORM_FX_RATES ?? 'INR:0.012'),
      aiCreditCostUsd: Number(env.AI_CREDIT_COST_USD ?? 0.002),
      aiParseCostUsd: Number(env.AI_PARSE_COST_USD ?? 0.01),
    },
    onboarding: {
      blockedSignupDomains: (env.BLOCKED_SIGNUP_DOMAINS ?? '')
        .split(',')
        .map((domain) => domain.trim().toLowerCase())
        .filter(Boolean),
      allowDisposableEmail: env.ALLOW_DISPOSABLE_EMAIL === 'true',
      supportEmail: env.SUPPORT_EMAIL ?? 'support@talentflow.app',
      salesEmail: env.SALES_EMAIL || env.SUPPORT_EMAIL || 'support@talentflow.app',
    },
  };
}

/**
 * `SECURITY_ENCRYPTION_KEY` as 32 raw bytes (hex or base64). Outside
 * production an unset key is derived from the JWT secret so local setups
 * keep working; production refuses to boot without one (validation.ts).
 */
function resolveEncryptionKey(value: string | undefined, fallbackSecret: string): Buffer {
  if (value) {
    const hex = /^[0-9a-f]{64}$/i.test(value) ? Buffer.from(value, 'hex') : null;
    const key = hex ?? Buffer.from(value, 'base64');
    if (key.length !== 32) throw new Error('SECURITY_ENCRYPTION_KEY must be 32 bytes (64 hex characters or 44 base64 characters)');
    return key;
  }
  return createHash('sha256').update(`talentflow:security:${fallbackSecret}`).digest();
}

/** `INR:0.012,EUR:1.08` → `{ USD: 1, INR: 0.012, EUR: 1.08 }`; malformed entries are skipped. */
export function parseFxRates(value: string): Record<string, number> {
  const rates: Record<string, number> = { USD: 1 };
  for (const entry of value.split(',')) {
    const [currency, rate] = entry.split(':').map((part) => part.trim());
    const parsed = Number(rate);
    if (currency && /^[A-Z]{3}$/.test(currency.toUpperCase()) && Number.isFinite(parsed) && parsed > 0) {
      rates[currency.toUpperCase()] = parsed;
    }
  }
  return rates;
}

/**
 * AI provider settings. Model and base URL default per provider, so switching
 * `LLM_PROVIDER` to `anthropic` does not inherit an OpenAI model name.
 * Embeddings fall back to the LLM key when the LLM provider is OpenAI.
 */
export function resolveAiConfig(env: Record<string, string | undefined>): AppConfig['ai'] {
  const provider = (env.LLM_PROVIDER as AppConfig['ai']['provider'] | undefined) ?? 'regex';
  const anthropic = provider === 'anthropic';
  const embeddingProvider = env.EMBEDDING_PROVIDER === 'openai' ? 'openai' : 'local';
  return {
    provider,
    apiKey: env.LLM_API_KEY || undefined,
    model: env.LLM_MODEL || (anthropic ? 'claude-opus-5-5' : 'gpt-4o-mini'),
    baseUrl: env.LLM_BASE_URL || (anthropic ? 'https://api.anthropic.com' : 'https://api.openai.com/v1'),
    timeoutMs: Number(env.LLM_TIMEOUT_MS ?? 60_000),
    embeddings: {
      provider: embeddingProvider,
      apiKey: env.EMBEDDING_API_KEY || (provider === 'openai' ? env.LLM_API_KEY || undefined : undefined),
      model: env.EMBEDDING_MODEL || (embeddingProvider === 'openai' ? 'text-embedding-3-small' : 'local-hash-v1'),
      baseUrl: env.EMBEDDING_BASE_URL || 'https://api.openai.com/v1',
    },
  };
}
