import { Worker, type Processor, type WorkerOptions } from 'bullmq';

/**
 * Which half of the system this process runs (Phase 5 / Module 6).
 *
 * - `all` (default; local development, the single-VPS profile): HTTP API and
 *   every BullMQ worker in one process.
 * - `api`: HTTP only. Queues can be written to (enqueue, schedulers), but no
 *   worker consumes jobs, so a slow PDF or import never competes with requests.
 * - `worker`: consumes every queue; HTTP answers only `/health*`, for the
 *   orchestrator's health check. Same image as `api`, so the env contract is one.
 */
export type ProcessRole = 'all' | 'api' | 'worker';

export function parseProcessRole(value: string | undefined): ProcessRole {
  const role = (value ?? '').trim().toLowerCase();
  if (role === '' || role === 'all') return 'all';
  if (role === 'api' || role === 'worker') return role;
  throw new Error(`PROCESS_ROLE must be "all", "api" or "worker" (got "${value}").`);
}

export function runsWorkers(role: ProcessRole): boolean {
  return role !== 'api';
}

export function servesApi(role: ProcessRole): boolean {
  return role !== 'worker';
}

/**
 * A BullMQ worker that never starts consuming: what `@nestjs/bullmq` builds for
 * each `@Processor()` in an `api` process. The processor classes still load (their
 * schedulers and event wiring stay valid), but no job runs here.
 */
export class IdleWorker<T = unknown, R = unknown, N extends string = string> extends Worker<T, R, N> {
  constructor(name: string, processor?: string | URL | null | Processor<T, R, N>, opts?: WorkerOptions) {
    super(name, processor, { ...(opts as WorkerOptions), autorun: false });
  }
}

/**
 * CORS origins from `WEB_ORIGIN` (comma-separated). An entry may hold one `*`
 * for the workspace label, e.g. `https://*.talentflow.app`, which matches
 * `https://acme.talentflow.app` but not `https://a.b.talentflow.app` or
 * `https://talentflow.app.evil.com`.
 */
export function originMatcher(spec: string): (origin: string | undefined) => boolean {
  const entries = spec
    .split(',')
    .map((entry) => entry.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  const exact = new Set(entries.filter((entry) => !entry.includes('*')));
  const patterns = entries
    .filter((entry) => entry.includes('*'))
    .map((entry) => {
      const [before, after, ...rest] = entry.split('*');
      if (rest.length || (!before!.endsWith('//') && !before!.endsWith('.'))) {
        throw new Error(`WEB_ORIGIN entry "${entry}": use one "*" as a whole leading label, e.g. https://*.example.com`);
      }
      const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`^${escape(before!)}[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?${escape(after!)}$`);
    });
  return (origin) => {
    if (!origin) return false;
    const normalised = origin.toLowerCase().replace(/\/+$/, '');
    return exact.has(normalised) || patterns.some((pattern) => pattern.test(normalised));
  };
}
