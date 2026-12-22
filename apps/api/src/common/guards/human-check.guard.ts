import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import type { Request } from 'express';

import { HumanCheckFailedError } from '../errors/domain-errors';
import { TurnstileService } from '@/modules/security/turnstile.service';

/** Header the web forms send the Turnstile token in (kept out of the zod bodies). */
export const TURNSTILE_HEADER = 'x-turnstile-token';

/** `@UseGuards(HumanCheckGuard)`: the route needs a valid Turnstile token when Turnstile is on. */
@Injectable()
export class HumanCheckGuard implements CanActivate {
  constructor(private readonly turnstile: TurnstileService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (!this.turnstile.enabled) return true;
    const request = context.switchToHttp().getRequest<Request>();
    const header = request.headers[TURNSTILE_HEADER];
    const token = Array.isArray(header) ? header[0] : header;
    if (!(await this.turnstile.verify(token, request.ip))) throw new HumanCheckFailedError();
    return true;
  }
}
