import { applyDecorators, SetMetadata } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';

export const API_KEY_ROUTE_KEY = 'apiKeyRoute';

/**
 * Marks a controller as part of the public REST API (Phase 6 / Module 4).
 *
 * `JwtAuthGuard` accepts only API keys on these routes, and refuses API keys
 * everywhere else, so a leaked key can never drive the web app's own surface.
 * The IP throttler is skipped: `ApiQuotaGuard` limits each key instead.
 */
export const ApiKeyRoute = (): MethodDecorator & ClassDecorator =>
  applyDecorators(SetMetadata(API_KEY_ROUTE_KEY, true), SkipThrottle());
