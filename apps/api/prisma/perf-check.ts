/**
 * TalentFlow — Phase 4 reporting performance check.
 *
 * Run against a running API after `pnpm db:seed` and `pnpm db:seed:load`:
 *   pnpm --filter @talentflow/api perf:check
 *
 * Targets (docs/PHASE-4-PLAN.md, Module 7):
 *   - dashboard: < 1.5 s cold, < 300 ms cached (all widget queries in parallel)
 *   - standard reports over 12 months: < 2 s
 *   - 50 000-row XLSX background export: < 60 s
 *
 * "Cold" bumps the tenant's metrics cache version (exactly what a data change
 * does), so cached results are ignored but the rollups stay.
 */
import { resolve } from 'node:path';

import { config as loadEnv } from 'dotenv';
import IORedis from 'ioredis';

import { widgetSchema, type DashboardDetail, type Widget } from '@talentflow/types';

loadEnv({ path: resolve(process.cwd(), '../../.env'), quiet: true });

const BASE = process.env.PERF_API_URL ?? `http://localhost:${process.env.PORT ?? 4000}/${process.env.API_PREFIX ?? 'api/v1'}`;
const EMAIL = process.env.SEED_DEMO_EMAIL ?? 'admin@acme-demo.test';
const PASSWORD = process.env.SEED_WORKSPACE_PASSWORD ?? 'Passw0rd!23';

const cookies = new Map<string, string>();

async function call<T>(method: string, path: string, body?: unknown): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (cookies.size) headers.cookie = [...cookies].map(([name, value]) => `${name}=${value}`).join('; ');
  const csrf = cookies.get('tf_csrf');
  if (csrf && method !== 'GET') headers['x-csrf-token'] = csrf;
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body === undefined ? (method === 'GET' ? undefined : '{}') : JSON.stringify(body),
  });
  for (const raw of response.headers.getSetCookie()) {
    const [pair] = raw.split(';');
    const index = pair!.indexOf('=');
    cookies.set(pair!.slice(0, index), pair!.slice(index + 1));
  }
  const json = (await response.json().catch(() => ({}))) as { data?: T };
  return { status: response.status, data: (json.data ?? json) as T };
}

async function timed<T>(work: () => Promise<T>): Promise<{ ms: number; value: T }> {
  const started = performance.now();
  const value = await work();
  return { ms: Math.round(performance.now() - started), value };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function widgetQuery(widget: Widget, filters: DashboardDetail['filters']): string {
  const series = widget.type === 'trend' || (widget.type === 'bar' && !widget.groupBy);
  const query: Record<string, string | number | undefined> = {
    metrics: widget.metrics.join(','),
    period: widget.period ?? filters.period,
    compare: widget.type === 'kpi' ? (widget.compare ?? filters.compare) : 'none',
    granularity: series ? widget.granularity : undefined,
    groupBy: series ? undefined : widget.groupBy,
    limit: widget.limit,
  };
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value !== undefined) search.set(key, String(value));
  return `/metrics/query?${search.toString()}`;
}

interface Row {
  check: string;
  ms: number;
  target: number;
}

async function main(): Promise<void> {
  const results: Row[] = [];
  const login = await call<{ user?: { tenantId?: string } }>('POST', '/auth/login', { email: EMAIL, password: PASSWORD });
  if (login.status !== 200) throw new Error(`Sign-in failed (${login.status}). Is the API running at ${BASE}?`);
  const tenantId = (await call<{ user: { tenantId: string } }>('GET', '/auth/session')).data.user?.tenantId;

  // Rollups must cover the period, as they would in production.
  let coverage = (await call<{ coveredTo: string | null }>('GET', '/metrics/rollups')).data;
  if (!coverage?.coveredTo) {
    console.log('  rollups not built yet: requesting a backfill…');
    await call('POST', '/metrics/backfill', {});
    const started = Date.now();
    while (!coverage?.coveredTo) {
      if (Date.now() - started > 30 * 60_000) throw new Error('Backfill did not finish within 30 minutes');
      await sleep(5_000);
      coverage = (await call<{ coveredTo: string | null }>('GET', '/metrics/rollups')).data;
    }
    console.log(`  backfill done in ${Math.round((Date.now() - started) / 1000)} s`);
  }

  const redis = new IORedis(process.env.REDIS_URL ?? 'redis://localhost:6380', { maxRetriesPerRequest: 1 });
  const bustCache = async () => {
    if (tenantId) await redis.incr(`metrics:ver:${tenantId}`);
  };

  // Dashboard: every widget's query in parallel, as the page does.
  const home = (await call<DashboardDetail>('GET', '/dashboards/home')).data;
  const widgets = home.widgets.map((widget) => widgetSchema.parse(widget)).filter((widget) => widget.metrics.length > 0);
  const loadDashboard = () => Promise.all(widgets.map((widget) => call('GET', widgetQuery(widget, home.filters))));
  await bustCache();
  results.push({ check: `dashboard "${home.name}" cold (${widgets.length} widgets)`, ms: (await timed(loadDashboard)).ms, target: 1_500 });
  results.push({ check: `dashboard "${home.name}" cached`, ms: (await timed(loadDashboard)).ms, target: 300 });

  // Standard reports over the last 12 months.
  for (const key of ['recruiter_scorecard', 'submission_funnel', 'placements_by_recruiter', 'client_scorecard', 'revenue_by_client']) {
    await bustCache();
    const run = await timed(() => call('GET', `/reports/${key}?period=last_12_months&compare=previous_period`));
    if (run.value.status !== 200) throw new Error(`${key} returned ${run.value.status}`);
    results.push({ check: `report ${key}, 12 months (cold)`, ms: run.ms, target: 2_000 });
  }

  // 50 000-row XLSX through the background export.
  const exportRun = await timed(async () => {
    const created = await call<{ id: string }>('POST', '/exports', {
      source: 'builder',
      name: 'Perf: applications',
      format: 'xlsx',
      definition: { entity: 'applications', columns: ['candidate', 'job', 'stage', 'created_at'], limit: 1000 },
    });
    if (created.status !== 202) throw new Error(`Export request returned ${created.status}`);
    for (;;) {
      await sleep(1_000);
      const job = (await call<{ status: string; rowCount: number | null; error: string | null }>('GET', `/exports/${created.data.id}`)).data;
      if (job.status === 'COMPLETED') return job.rowCount;
      if (job.status === 'FAILED') throw new Error(`Export failed: ${job.error}`);
    }
  });
  results.push({ check: `background XLSX export (${exportRun.value?.toLocaleString('en-US')} rows)`, ms: exportRun.ms, target: 60_000 });
  await redis.quit();

  console.log('\nTalentFlow reporting performance\n--------------------------------');
  for (const row of results) {
    const verdict = row.ms <= row.target ? 'ok  ' : 'SLOW';
    console.log(`  ${verdict} ${String(row.ms).padStart(6)} ms  (target ${row.target} ms)  ${row.check}`);
  }
  const slow = results.filter((row) => row.ms > row.target);
  console.log(slow.length ? `\n  ${slow.length} check(s) over target.\n` : '\n  All checks within target.\n');
  process.exitCode = slow.length ? 1 : 0;
}

main().catch((error: unknown) => {
  console.error('\n  Perf check failed:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
