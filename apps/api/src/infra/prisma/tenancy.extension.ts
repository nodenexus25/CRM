import { Prisma, type PrismaClient } from '@prisma/client';

import { TenantIsolationError } from '@/common/errors/domain-errors';
import { requestContext } from '@/common/request-context';

import { TENANT_MODELS } from './tenant-models';

type ArgsBag = Record<string, unknown>;

/** Operations whose `where` clause must be widened with `tenantId`. */
const WHERE_OPERATIONS = new Set<string>([
  'findUnique',
  'findUniqueOrThrow',
  'findFirst',
  'findFirstOrThrow',
  'findMany',
  'update',
  'updateMany',
  'delete',
  'deleteMany',
  'count',
  'aggregate',
  'groupBy',
]);

/** Operations that change rows — reported to write listeners after they succeed. */
const WRITE_OPERATIONS = new Set<string>([
  'create',
  'createMany',
  'createManyAndReturn',
  'update',
  'updateMany',
  'upsert',
  'delete',
  'deleteMany',
]);

export type TenantWriteListener = (model: string, tenantId: string) => void;
const writeListeners = new Set<TenantWriteListener>();

/**
 * Subscribes to successful writes on tenant-scoped models. Used by the metrics
 * layer to invalidate cached aggregates; listeners must be cheap and must not
 * throw (errors are swallowed so a listener can never fail a write).
 */
export function onTenantWrite(listener: TenantWriteListener): () => void {
  writeListeners.add(listener);
  return () => writeListeners.delete(listener);
}

function notifyWrite(model: string, operation: string, tenantId: string | undefined): void {
  if (!tenantId || !WRITE_OPERATIONS.has(operation) || writeListeners.size === 0) return;
  for (const listener of writeListeners) {
    try {
      listener(model, tenantId);
    } catch {
      // A listener failure must never surface as a failed write.
    }
  }
}

/** Operations that write new rows and therefore need `tenantId` in `data`. */
const CREATE_OPERATIONS = new Set<string>(['create', 'createMany', 'createManyAndReturn']);

/**
 * Merges `tenantId` into a payload. The tenant always wins over any value the
 * caller supplied, so a crafted request body cannot write into another tenant.
 */
function withTenant(payload: unknown, tenantId: string): ArgsBag {
  return { ...(payload as ArgsBag | undefined), tenantId };
}

/** Rewrites the query arguments so the statement can only touch one tenant. */
function scopeArgs(operation: string, args: unknown, tenantId: string): ArgsBag {
  const next: ArgsBag = { ...(args as ArgsBag | undefined) };

  if (operation === 'upsert') {
    next.where = withTenant(next.where, tenantId);
    next.create = withTenant(next.create, tenantId);
    return next;
  }

  if (WHERE_OPERATIONS.has(operation)) {
    next.where = withTenant(next.where, tenantId);
    return next;
  }

  if (operation === 'create') {
    next.data = withTenant(next.data, tenantId);
    return next;
  }

  if (CREATE_OPERATIONS.has(operation)) {
    next.data = Array.isArray(next.data)
      ? (next.data as unknown[]).map((row) => withTenant(row, tenantId))
      : withTenant(next.data, tenantId);
    return next;
  }

  return next;
}

/** `SELECT set_config('app.tenant_id', …, true)`: transaction-local, so it never leaks across pooled connections. */
export function setTenantGuc(client: { $executeRaw: PrismaClient['$executeRaw'] }, tenantId: string) {
  return client.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
}

/**
 * Prisma passes `__internalParams.transaction` to query extensions for calls
 * made inside `$transaction` (interactive `itx` or `batch`). Undocumented but
 * stable since Prisma 5; `tenancy.extension.spec.ts` pins it, so an upgrade that
 * drops it fails a unit test instead of silently returning empty results.
 */
export function isInTransaction(params: unknown): boolean {
  const internal = (params as { __internalParams?: { transaction?: unknown } }).__internalParams;
  return Boolean(internal?.transaction);
}

export interface TenancyOptions {
  /**
   * The base client the extension wraps. When set, every statement that runs
   * outside a transaction in a tenant context is sent as a two-statement batch
   * `[set_config('app.tenant_id', …, true), <statement>]` on this client, which
   * is what makes Postgres Row Level Security bind the restricted runtime role.
   * Omit for the system client (its role sees every tenant by policy).
   */
  rlsBase?: PrismaClient;
  /**
   * Where a captured app-client reference sends model calls made under
   * `asSystem()`. `PrismaService.client` already returns the system client in a
   * system context; this covers a reference taken before the context switched.
   */
  systemBase?: PrismaClient;
}

function delegateName(model: string): string {
  return model.charAt(0).toLowerCase() + model.slice(1);
}

/**
 * Layers 2 and 3 of tenant isolation.
 *
 * Layer 2: every operation against a tenant-owned model is rewritten to include
 * `tenantId`; running one without a tenant in context throws a loud
 * `TenantIsolationError` rather than scanning all tenants.
 *
 * Layer 3 (with `rlsBase`): every statement in a tenant context — model calls,
 * raw SQL, and platform-model calls whose `include` reaches tenant tables — runs
 * with `app.tenant_id` set in its own transaction, so Postgres applies the
 * `tenant_isolation` policy. Inside a `$transaction` the GUC is set once by
 * `withTenantTransactions` and statements pass straight through.
 */
export function createTenancyExtension(options: TenancyOptions = {}) {
  const { rlsBase, systemBase } = options;
  return Prisma.defineExtension({
    name: 'tenant-isolation',
    query: {
      async $allOperations(params) {
        const { model, operation, args, query } = params;
        const context = requestContext.get();
        const tenantScoped = Boolean(model && TENANT_MODELS.has(model));
        const inTransaction = isInTransaction(params);

        if (context?.bypassTenant) {
          let result: unknown;
          if (systemBase && model && !inTransaction) {
            const delegate = (systemBase as unknown as Record<string, Record<string, (a: unknown) => Promise<unknown>>>)[
              delegateName(model)
            ];
            const method = delegate?.[operation];
            result = method ? await method.call(delegate, args) : await query(args);
          } else {
            result = await query(args);
          }
          // System writes name their tenant in the payload, when they have one.
          if (tenantScoped && model) {
            const payload = (args as ArgsBag | undefined)?.data as ArgsBag | undefined;
            notifyWrite(model, operation, typeof payload?.tenantId === 'string' ? payload.tenantId : undefined);
          }
          return result;
        }

        const tenantId = context?.tenantId;
        if (tenantScoped && !tenantId) {
          throw new TenantIsolationError(model as string, operation);
        }

        const effective = tenantScoped && tenantId ? (scopeArgs(operation, args, tenantId) as typeof args) : args;

        let result: unknown;
        if (rlsBase && tenantId && !inTransaction) {
          const [, value] = await rlsBase.$transaction([setTenantGuc(rlsBase, tenantId), query(effective)]);
          result = value;
        } else {
          result = await query(effective);
        }

        if (tenantScoped && model) notifyWrite(model, operation, tenantId);
        return result;
      },
    },
  });
}

/** Backwards-compatible layer-2-only extension (no GUC), as used before Phase 5. */
export const tenancyExtension = createTenancyExtension();

/**
 * Wraps a client so `$transaction` sets `app.tenant_id` first:
 * interactive transactions run `set_config` as their first statement; batch
 * transactions get it prepended (and its result removed). Outside a tenant
 * context, or under `asSystem()`, `$transaction` is untouched.
 */
export function withTenantTransactions<T extends object>(client: T): T {
  return new Proxy(client, {
    get(target, property) {
      const value = Reflect.get(target, property) as unknown;
      if (property !== '$transaction' || typeof value !== 'function') return value;
      const original = value.bind(target) as (input: unknown, options?: unknown) => Promise<unknown>;
      return (input: unknown, options?: unknown) => {
        const context = requestContext.get();
        const tenantId = context?.bypassTenant ? undefined : context?.tenantId;
        if (!tenantId) return original(input, options);
        if (typeof input === 'function') {
          return original(async (tx: { $executeRaw: PrismaClient['$executeRaw'] }) => {
            await setTenantGuc(tx, tenantId);
            return (input as (tx: unknown) => Promise<unknown>)(tx);
          }, options);
        }
        const batch = input as unknown[];
        const guc = setTenantGuc(target as unknown as { $executeRaw: PrismaClient['$executeRaw'] }, tenantId);
        return original([guc, ...batch], options).then((results) => (results as unknown[]).slice(1));
      };
    },
  });
}

/** Applies the tenancy extension (and, with `rlsBase`, the per-statement GUC) to a client. */
export function withTenancy(prisma: PrismaClient, options: TenancyOptions = {}) {
  return withTenantTransactions(prisma.$extends(createTenancyExtension(options)));
}

export type TenantScopedClient = ReturnType<typeof withTenancy>;
