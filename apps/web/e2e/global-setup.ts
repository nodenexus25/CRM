import type { FullConfig } from '@playwright/test';

/**
 * Warms `next dev` before the first test (Phase 4, Module 0 #7).
 *
 * The dev server compiles a route on its first request. The signup and login
 * tests navigate client-side to `/dashboard` right after authenticating, so a
 * cold compile of the whole workspace shell landed *inside* a `toHaveURL`
 * assertion and occasionally outlasted it. Requesting each route once here —
 * `/dashboard` with a placeholder cookie, which is all the edge middleware
 * checks for — moves that cost out of every assertion.
 *
 * Playwright starts the `webServer`s before global setup, so both are up.
 */
const ROUTES: { path: string; cookie?: string }[] = [
  { path: '/login' },
  { path: '/signup' },
  { path: '/dashboard', cookie: 'tf_rt=warmup' },
  // The reporting pages are the heaviest compiles (charts, grid, builder) and
  // were the next routes to time out on a cold server.
  { path: '/reports', cookie: 'tf_rt=warmup' },
  { path: '/reports/recruiter_scorecard', cookie: 'tf_rt=warmup' },
  { path: '/reports/builder', cookie: 'tf_rt=warmup' },
  { path: '/reports/exports', cookie: 'tf_rt=warmup' },
  { path: '/reports/schedules', cookie: 'tf_rt=warmup' },
  { path: '/goals', cookie: 'tf_rt=warmup' },
  { path: '/deals', cookie: 'tf_rt=warmup' },
  { path: '/settings/billing', cookie: 'tf_rt=warmup' },
  { path: '/billing/fake-checkout', cookie: 'tf_rt=warmup' },
  { path: '/onboarding', cookie: 'tf_rt=warmup' },
  { path: '/support', cookie: 'tf_rt=warmup' },
  { path: '/help', cookie: 'tf_rt=warmup' },
  { path: '/help/create-and-manage-jobs', cookie: 'tf_rt=warmup' },
  { path: '/admin/support', cookie: 'tf_rt=warmup' },
  { path: '/admin/emails', cookie: 'tf_rt=warmup' },
  { path: '/settings/security', cookie: 'tf_rt=warmup' },
  { path: '/admin/login' },
  { path: '/admin', cookie: 'tf_rt=warmup' },
  { path: '/admin/tenants', cookie: 'tf_rt=warmup' },
  { path: '/admin/leads', cookie: 'tf_rt=warmup' },
  { path: '/admin/maintenance', cookie: 'tf_rt=warmup' },
  { path: '/settings/security-policy', cookie: 'tf_rt=warmup' },
  { path: '/settings/ai', cookie: 'tf_rt=warmup' },
  { path: '/settings/careers', cookie: 'tf_rt=warmup' },
  { path: '/settings/api', cookie: 'tf_rt=warmup' },
  { path: '/settings/integrations', cookie: 'tf_rt=warmup' },
  { path: '/portal' },
  { path: '/settings/data', cookie: 'tf_rt=warmup' },
  { path: '/security' },
  { path: '/w/acme-demo' },
];

export default async function globalSetup(config: FullConfig): Promise<void> {
  const baseURL = config.projects[0]?.use.baseURL ?? 'http://localhost:3000';
  for (const route of ROUTES) {
    const started = Date.now();
    try {
      const response = await fetch(new URL(route.path, baseURL), {
        headers: route.cookie ? { cookie: route.cookie } : {},
        redirect: 'manual',
        signal: AbortSignal.timeout(180_000),
      });
      await response.arrayBuffer();
      console.log(`[warm-up] ${route.path} → ${response.status} in ${Date.now() - started} ms`);
    } catch (error) {
      // A failed warm-up only costs speed; the tests still run.
      console.warn(`[warm-up] ${route.path} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
