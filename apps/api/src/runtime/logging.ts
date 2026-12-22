import type { IncomingMessage, ServerResponse } from 'node:http';

import type { Params } from 'nestjs-pino';

import type { AppConfig } from '@/config/configuration';
import type { RequestContext } from '@/common/request-context';

import { LOG_REDACT_PATHS } from './scrub';

type Req = IncomingMessage & { requestContext?: RequestContext; originalUrl?: string };

/**
 * `nestjs-pino` options. In `json` format every log line (application and one
 * per request) is a JSON object with the request id, workspace and user, so a
 * support ticket's request id finds every line it produced. Probes are not
 * logged; query strings are dropped (tracking and reset tokens live there).
 * In `text` format (local development, tests) pino is off and Nest's console
 * logger is kept.
 */
export function pinoOptions(runtime: AppConfig['runtime']): Params {
  const json = runtime.logFormat === 'json';
  return {
    pinoHttp: {
      enabled: json,
      level: runtime.logLevel,
      base: { service: 'talentflow-api', role: runtime.processRole, version: runtime.version },
      messageKey: 'message',
      timestamp: () => `,"time":"${new Date().toISOString()}"`,
      formatters: { level: (label: string) => ({ level: label }) },
      redact: { paths: LOG_REDACT_PATHS, censor: '[redacted]' },
      autoLogging: { ignore: (req: IncomingMessage) => (req.url ?? '').startsWith('/health') },
      genReqId: (req: Req) => req.requestContext?.requestId ?? (req.headers['x-request-id'] as string | undefined) ?? '',
      customProps: (req: Req) => ({
        requestId: req.requestContext?.requestId,
        tenantId: req.requestContext?.tenantId,
        userId: req.requestContext?.userId,
      }),
      customLogLevel: (_req: IncomingMessage, res: ServerResponse, error?: Error) =>
        error || res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info',
      serializers: {
        req: (req: { method: string; url: string; headers: Record<string, unknown>; remoteAddress?: string }) => ({
          method: req.method,
          url: req.url.split('?')[0],
          userAgent: req.headers['user-agent'],
          ip: req.remoteAddress,
        }),
        res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
      },
    },
  };
}
