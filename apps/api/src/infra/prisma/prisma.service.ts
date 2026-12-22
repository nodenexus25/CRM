import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';

import { createRequestContext, requestContext } from '@/common/request-context';

import { assertTenantModelCoverage } from './tenant-models';
import { withTenancy, type TenantScopedClient } from './tenancy.extension';

const isDevelopment = (process.env.NODE_ENV ?? 'development') === 'development';
const isQueryLoggingEnabled = isDevelopment && process.env.PRISMA_LOG === 'true';

function createBaseClient(url: string | undefined): PrismaClient {
  return new PrismaClient({
    ...(url ? { datasourceUrl: url } : {}),
    log: isQueryLoggingEnabled
      ? [
          { emit: 'event', level: 'query' },
          { emit: 'stdout', level: 'warn' },
          { emit: 'stdout', level: 'error' },
        ]
      : [
          { emit: 'stdout', level: 'warn' },
          { emit: 'stdout', level: 'error' },
        ],
  });
}

/**
 * Prisma access point for the whole API.
 *
 * Two connection pools, two Postgres roles (docs/SECURITY.md §Database roles):
 *
 * - the **app** pool connects as `talentflow_app` (DATABASE_URL): DML only, no
 *   BYPASSRLS, owns nothing. Every statement in a tenant context runs with
 *   `app.tenant_id` set in its own transaction, so Row Level Security binds it.
 * - the **system** pool connects as `talentflow_system` (DATABASE_SYSTEM_URL):
 *   the `system_access` policy lets it see every tenant. It is only reachable
 *   through `asSystem()`, whose call sites are listed and justified in SECURITY.md.
 *
 * `client` / `raw` resolve per call: inside `asSystem()` they are the system
 * pool's, everywhere else the app pool's.
 */
@Injectable()
export class PrismaService implements OnModuleInit, OnModuleDestroy {
  private readonly appBase: PrismaClient;
  private readonly systemBase: PrismaClient;
  private readonly appClient: TenantScopedClient;
  private readonly systemClient: TenantScopedClient;

  private readonly logger = new Logger(PrismaService.name);

  constructor() {
    const appUrl = process.env.DATABASE_URL;
    let systemUrl = process.env.DATABASE_SYSTEM_URL;
    if (!systemUrl) {
      if ((process.env.NODE_ENV ?? 'development') === 'production') {
        throw new Error('DATABASE_SYSTEM_URL is required in production');
      }
      this.logger.warn('DATABASE_SYSTEM_URL is not set; asSystem() shares the DATABASE_URL role.');
      systemUrl = appUrl;
    }

    this.appBase = createBaseClient(appUrl);
    this.systemBase = createBaseClient(systemUrl);
    this.appClient = withTenancy(this.appBase, { rlsBase: this.appBase, systemBase: this.systemBase });
    this.systemClient = withTenancy(this.systemBase);
  }

  /** Tenant-scoped client. All feature code uses this. */
  get client(): TenantScopedClient {
    return requestContext.get()?.bypassTenant ? this.systemClient : this.appClient;
  }

  /**
   * Unscoped client (no layer-2 rewriting). Inside `asSystem()` it is the system
   * pool; elsewhere the app pool, which RLS still binds — so a raw query here
   * outside a tenant transaction returns no tenant rows.
   */
  get raw(): PrismaClient {
    return requestContext.get()?.bypassTenant ? this.systemBase : this.appBase;
  }

  async onModuleInit(): Promise<void> {
    await Promise.all([this.appBase.$connect(), this.systemBase.$connect()]);
    this.verifyTenantModelCoverage();
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.all([this.appBase.$disconnect(), this.systemBase.$disconnect()]);
  }

  /**
   * Verifies every Prisma model is either tenant-scoped or an explicit platform
   * model, so a newly added model can never silently escape isolation.
   *
   * The model names come from the DMMF (PascalCase, as declared in the schema)
   * rather than from the client's own properties, which are camelCase delegate
   * names and would never match the sets in `tenant-models.ts`.
   */
  private verifyTenantModelCoverage(): void {
    const uncovered = assertTenantModelCoverage(
      Prisma.dmmf.datamodel.models.map((model) => model.name),
    );
    if (uncovered.length > 0) {
      this.logger.warn(
        `Prisma models without an isolation decision: ${uncovered.join(', ')}. ` +
          'Add them to TENANT_MODELS or PLATFORM_MODELS in tenant-models.ts.',
      );
    }
  }

  /**
   * Runs `work` without tenant scoping. Nested/scoped callers are unaffected —
   * the previous flag is restored in a `finally`, so this cannot leak.
   */
  async asSystem<T>(work: () => Promise<T>): Promise<T> {
    const current = requestContext.get();
    if (!current) {
      // Await inside the scope: a bare Prisma query is a lazy thenable, and
      // returning it unawaited would run it after the system scope has closed
      // (workers have no ambient context, so this is their path).
      return requestContext.run(createRequestContext({ bypassTenant: true }), async () => work());
    }

    const previous = current.bypassTenant;
    current.bypassTenant = true;
    try {
      return await work();
    } finally {
      current.bypassTenant = previous;
    }
  }

  /** Cheap liveness probe used by the health module. */
  async ping(): Promise<void> {
    await this.appBase.$queryRaw`SELECT 1`;
  }
}
