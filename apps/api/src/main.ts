// Must be first: loads `.env` before any module reads `process.env` at import
// time (per-route rate limits are baked into decorators when controllers are
// defined).
import './env';
// Second: error reporting must load before the modules it instruments.
import { flushErrors, reportError } from './runtime/instrument';

import { BullExplorer } from '@nestjs/bullmq/dist/bull.explorer';
import { Logger, RequestMethod } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import { Logger as PinoLogger } from 'nestjs-pino';

import { AppModule } from './app.module';
import { REQUEST_ID_HEADER, requestContextMiddleware } from './common/middleware/request-context.middleware';
import type { AppConfig } from './config/configuration';
import { IdleWorker, originMatcher, parseProcessRole, runsWorkers, servesApi } from './runtime/process-role';

const SERVICE_VERSION = process.env.APP_VERSION ?? '0.1.0';

async function bootstrap(): Promise<void> {
  const logger = new Logger('Bootstrap');
  const role = parseProcessRole(process.env.PROCESS_ROLE);
  // An `api` process builds every @Processor's worker idle: it enqueues, never consumes.
  if (!runsWorkers(role)) BullExplorer.workerClass = IdleWorker;

  // `rawBody`: payment webhooks verify their HMAC over the exact bytes received.
  // `bufferLogs`: boot messages wait for the JSON logger when it is on.
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true, bufferLogs: true });

  // Amazon SNS posts its JSON as `text/plain` (the SES bounce feed).
  app.useBodyParser('text', { type: 'text/plain', limit: '256kb' });

  const config = app.get(ConfigService<AppConfig, true>);
  const appName = config.get('appName', { infer: true });
  const apiPrefix = config.get('apiPrefix', { infer: true });
  const apiUrl = config.get('apiUrl', { infer: true });
  const webOrigin = config.get('webOrigin', { infer: true });
  const port = config.get('port', { infer: true });
  const isProduction = config.get('isProduction', { infer: true });
  const cookie = config.get('cookie', { infer: true });
  const runtime = config.get('runtime', { infer: true });
  if (runtime.logFormat === 'json') app.useLogger(app.get(PinoLogger));
  else app.flushLogs();

  // Behind a load balancer the client IP is in `X-Forwarded-For`; the rate
  // limiter, the IP allowlist and the audit trail all key off it. Trust exactly
  // as many hops as sit in front of us (TRUST_PROXY_HOPS): one more and a
  // client could choose its own IP by sending the header itself.
  app.set('trust proxy', runtime.trustProxyHops);

  app.use(
    helmet({
      // The API answers with JSON; the CSP that matters belongs to the web app.
      // Swagger UI at `/api/docs` needs inline scripts, which the default
      // policy blocks.
      contentSecurityPolicy: false,
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  );

  // Populates `req.cookies`, which the auth guards and CSRF guard both read.
  app.use(cookieParser());

  // Opens layer 1 of tenant isolation: an `AsyncLocalStorage` context that the
  // guards hydrate and the Prisma extension reads.
  app.use(requestContextMiddleware);

  // A worker answers its orchestrator's health check and nothing else.
  if (!servesApi(role)) {
    app.use((request: Request, response: Response, next: NextFunction) => {
      if (request.path === '/health' || request.path.startsWith('/health/')) return next();
      response.status(404).json({ statusCode: 404, code: 'NOT_FOUND', message: 'This process only runs background jobs.' });
    });
  }

  // `WEB_ORIGIN` may hold `https://*.talentflow.app` for workspace subdomains.
  const allowedOrigins = webOrigin
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  const isAllowedOrigin = originMatcher(webOrigin);

  app.enableCors({
    origin: (origin, callback) => callback(null, !origin || isAllowedOrigin(origin)),
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      cookie.csrfHeader,
      'X-Tenant-Id',
      'X-Turnstile-Token',
      'X-Portal-Token',
      REQUEST_ID_HEADER,
    ],
    // Report exports name their file; the browser can only read it if exposed.
    exposedHeaders: [REQUEST_ID_HEADER, 'Content-Disposition'],
    maxAge: 86_400,
  });

  // Probes are mounted outside the versioned surface: an orchestrator should
  // never have to know which API version is deployed.
  app.setGlobalPrefix(apiPrefix, {
    exclude: [
      { path: 'health', method: RequestMethod.GET },
      { path: 'health/ready', method: RequestMethod.GET },
    ],
  });

  if (!isProduction) {
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder()
        .setTitle(`${appName} API`)
        .setDescription('Multi-tenant ATS + Recruitment CRM — REST API')
        .setVersion(SERVICE_VERSION)
        .addCookieAuth(cookie.accessName, { type: 'apiKey', in: 'cookie' }, 'session')
        .addBearerAuth({ type: 'http', scheme: 'bearer', bearerFormat: 'JWT' }, 'bearer')
        .build(),
    );

    SwaggerModule.setup('api/docs', app, document, {
      useGlobalPrefix: false,
      jsonDocumentUrl: 'api/docs-json',
      swaggerOptions: { persistAuthorization: true, withCredentials: true },
    });
  }

  app.enableShutdownHooks();

  const listenPort = !servesApi(role) && runtime.workerHealthPort ? runtime.workerHealthPort : port;
  await app.listen(listenPort, '0.0.0.0');

  logger.log(`${appName} ${role === 'all' ? 'API + workers' : role === 'api' ? 'API' : 'worker'} v${SERVICE_VERSION} on port ${listenPort}`);
  if (!servesApi(role)) return;
  logger.log(`${appName} API v${SERVICE_VERSION} listening on ${apiUrl}/${apiPrefix}`);
  logger.log(`Allowed web origins: ${allowedOrigins.join(', ') || '(none configured)'}`);
  if (!isProduction) {
    logger.log(`OpenAPI docs: ${apiUrl.replace(/\/$/, '')}/api/docs`);
  }
}

bootstrap().catch(async (error: unknown) => {
  // A boot failure (invalid env, unreachable database) must reach the logs and Sentry before exit.
  console.error(error);
  reportError(error, { phase: 'boot' });
  await flushErrors();
  process.exit(1);
});
