import { HttpStatus } from '@nestjs/common';

import { ERROR_CODES, type ErrorCode, type NextAction } from '@talentflow/types';

/**
 * Base class for every error the API raises deliberately.
 *
 * `AllExceptionsFilter` converts these into the stable error envelope defined
 * in `packages/types`, so clients only ever branch on `code`.
 */
export class AppError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  readonly details?: unknown;
  /** Machine-readable hint telling the client what to do next. */
  readonly nextAction?: NextAction;

  constructor(
    message: string,
    options: {
      status?: number;
      code?: ErrorCode;
      details?: unknown;
      nextAction?: NextAction;
      cause?: unknown;
    } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = new.target.name;
    this.status = options.status ?? HttpStatus.BAD_REQUEST;
    this.code = options.code ?? ERROR_CODES.INTERNAL_ERROR;
    this.details = options.details;
    this.nextAction = options.nextAction;
    Error.captureStackTrace?.(this, new.target);
  }
}

export class ValidationError extends AppError {
  constructor(message = 'The submitted data is invalid', details?: unknown) {
    super(message, { status: HttpStatus.UNPROCESSABLE_ENTITY, code: ERROR_CODES.VALIDATION_FAILED, details });
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = 'You need to sign in to continue', nextAction?: NextAction) {
    super(message, { status: HttpStatus.UNAUTHORIZED, code: ERROR_CODES.UNAUTHENTICATED, nextAction });
  }
}

export class InvalidCredentialsError extends AppError {
  constructor(message = 'Incorrect email or password') {
    super(message, { status: HttpStatus.UNAUTHORIZED, code: ERROR_CODES.INVALID_CREDENTIALS });
  }
}

export class EmailNotVerifiedError extends AppError {
  constructor(message = 'Verify your email address to continue') {
    super(message, {
      status: HttpStatus.FORBIDDEN,
      code: ERROR_CODES.EMAIL_NOT_VERIFIED,
      nextAction: 'VERIFY_EMAIL',
    });
  }
}

export class ForbiddenError extends AppError {
  constructor(message = 'You do not have permission to do that', details?: unknown) {
    super(message, { status: HttpStatus.FORBIDDEN, code: ERROR_CODES.FORBIDDEN, details });
  }
}

export class NotFoundError extends AppError {
  constructor(resource = 'Resource', id?: string) {
    super(id ? `${resource} ${id} was not found` : `${resource} was not found`, {
      status: HttpStatus.NOT_FOUND,
      code: ERROR_CODES.NOT_FOUND,
    });
  }
}

export class ConflictError extends AppError {
  constructor(message = 'That record already exists', details?: unknown) {
    super(message, { status: HttpStatus.CONFLICT, code: ERROR_CODES.CONFLICT, details });
  }
}

export class TenantRequiredError extends AppError {
  constructor(message = 'This request must be scoped to a workspace') {
    super(message, { status: HttpStatus.BAD_REQUEST, code: ERROR_CODES.TENANT_REQUIRED });
  }
}

export class TenantSuspendedError extends AppError {
  constructor(message = 'This workspace is suspended. Contact billing to restore access.') {
    super(message, {
      status: HttpStatus.PAYMENT_REQUIRED,
      code: ERROR_CODES.TENANT_SUSPENDED,
      nextAction: 'CONTACT_SUPPORT',
    });
  }
}

/**
 * Raised by the Prisma tenancy extension when a tenant-scoped query runs with
 * no tenant in context. This is a programming error, never a user error — it is
 * surfaced as a 500 to make it loud in logs and monitoring.
 */
export class TenantIsolationError extends AppError {
  constructor(model: string, operation: string) {
    super(
      `Blocked a ${operation} on ${model} because the request has no tenant context.`,
      {
        status: HttpStatus.INTERNAL_SERVER_ERROR,
        code: ERROR_CODES.TENANT_ISOLATION_VIOLATION,
        details: { model, operation },
      },
    );
  }
}

export class TokenInvalidError extends AppError {
  constructor(message = 'This link is invalid or has already been used') {
    super(message, { status: HttpStatus.BAD_REQUEST, code: ERROR_CODES.TOKEN_INVALID });
  }
}

export class TokenExpiredError extends AppError {
  constructor(message = 'This link has expired. Request a new one.') {
    super(message, { status: HttpStatus.GONE, code: ERROR_CODES.TOKEN_EXPIRED });
  }
}

/** Replaying a rotated refresh token revokes the whole token family. */
export class TokenReuseError extends AppError {
  constructor(message = 'This session was revoked for security reasons. Sign in again.') {
    super(message, { status: HttpStatus.UNAUTHORIZED, code: ERROR_CODES.TOKEN_REUSED });
  }
}

/** A downstream dependency (storage, mail, queue) is not reachable. */
export class ServiceUnavailableError extends AppError {
  constructor(message = 'This service is temporarily unavailable. Please try again.', cause?: unknown) {
    super(message, {
      status: HttpStatus.SERVICE_UNAVAILABLE,
      code: ERROR_CODES.SERVICE_UNAVAILABLE,
      cause,
    });
  }
}

/** Quota exhaustion — surfaced with an actionable upgrade hint. */
export class PlanLimitError extends AppError {
  constructor(message: string, details?: unknown) {
    super(message, {
      status: HttpStatus.PAYMENT_REQUIRED,
      code: ERROR_CODES.FORBIDDEN,
      details,
      nextAction: 'UPGRADE_PLAN',
    });
  }
}

/** 402 — the write would take the workspace past a plan limit (Phase 5). */
export class PlanLimitReachedError extends AppError {
  constructor(message: string, details: unknown) {
    super(message, {
      status: HttpStatus.PAYMENT_REQUIRED,
      code: ERROR_CODES.PLAN_LIMIT_REACHED,
      details,
      nextAction: 'UPGRADE_PLAN',
    });
  }
}

/** 402 — the route needs a feature the workspace's plan does not include. */
export class FeatureNotInPlanError extends AppError {
  constructor(message: string, details: unknown) {
    super(message, {
      status: HttpStatus.PAYMENT_REQUIRED,
      code: ERROR_CODES.FEATURE_NOT_IN_PLAN,
      details,
      nextAction: 'UPGRADE_PLAN',
    });
  }
}

/** 402 — trial ended or payment overdue: reads and exports keep working, writes do not. */
export class WorkspaceReadOnlyError extends AppError {
  constructor(message: string, details?: unknown) {
    super(message, {
      status: HttpStatus.PAYMENT_REQUIRED,
      code: ERROR_CODES.WORKSPACE_READ_ONLY,
      details,
      nextAction: 'UPGRADE_PLAN',
    });
  }
}

// -----------------------------------------------------------------------------
// Account security (Phase 5 / Module 4)
// -----------------------------------------------------------------------------

export class TwoFactorSetupRequiredError extends AppError {
  constructor(message = 'This workspace requires two-factor authentication. Set it up to continue.') {
    super(message, {
      status: HttpStatus.FORBIDDEN,
      code: ERROR_CODES.TWO_FACTOR_SETUP_REQUIRED,
      nextAction: 'SETUP_TWO_FACTOR',
    });
  }
}

export class TwoFactorInvalidError extends AppError {
  constructor(message = 'That code is not valid. Check your authenticator app and try again.') {
    super(message, { status: HttpStatus.UNAUTHORIZED, code: ERROR_CODES.TWO_FACTOR_INVALID });
  }
}

export class IpNotAllowedError extends AppError {
  constructor(message = 'Your workspace only allows sign-ins from approved networks. Contact your administrator.') {
    super(message, { status: HttpStatus.FORBIDDEN, code: ERROR_CODES.IP_NOT_ALLOWED });
  }
}

export class PasswordBreachedError extends AppError {
  constructor(count: number) {
    super(
      `This password has appeared in ${count.toLocaleString('en-US')} data breaches. Choose a different one.`,
      {
        status: HttpStatus.UNPROCESSABLE_ENTITY,
        code: ERROR_CODES.PASSWORD_BREACHED,
        details: [{ path: 'password', message: 'This password appears in known data breaches', code: 'breached' }],
      },
    );
  }
}

export class PasswordExpiredError extends AppError {
  constructor(message = 'Your password has expired under your workspace policy. Change it to continue.') {
    super(message, { status: HttpStatus.FORBIDDEN, code: ERROR_CODES.PASSWORD_EXPIRED, nextAction: 'CHANGE_PASSWORD' });
  }
}


export class PlatformSessionRequiredError extends AppError {
  constructor(message = 'Sign in to the platform console (with two-factor authentication) to do this.') {
    super(message, { status: HttpStatus.FORBIDDEN, code: ERROR_CODES.PLATFORM_SESSION_REQUIRED, nextAction: 'PLATFORM_LOGIN' });
  }
}

export class MaintenanceError extends AppError {
  constructor(message: string, details?: unknown) {
    super(message, { status: HttpStatus.SERVICE_UNAVAILABLE, code: ERROR_CODES.MAINTENANCE, details });
  }
}

/** Cloudflare Turnstile refused (or no token) on a bot-protected form. */
export class HumanCheckFailedError extends AppError {
  constructor(message = 'Please complete the "I am human" check and try again.') {
    super(message, { status: HttpStatus.FORBIDDEN, code: ERROR_CODES.HUMAN_CHECK_FAILED });
  }
}


/** Too many requests for one API key or address (Phase 6 / Module 4). */
export class RateLimitedError extends AppError {
  constructor(message = 'Too many requests. Slow down and try again shortly.', retryAfterSeconds?: number) {
    super(message, {
      status: HttpStatus.TOO_MANY_REQUESTS,
      code: ERROR_CODES.RATE_LIMITED,
      details: retryAfterSeconds === undefined ? undefined : { retryAfterSeconds },
    });
  }
}
