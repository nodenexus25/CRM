import { expect, test, type Page } from '@playwright/test';

import snapshot from '../content/plans.snapshot.json';

import { E2E_ANALYTICS, E2E_API } from './env';

/**
 * Phase 5 / Module 7: the marketing site's happy paths against the static
 * export. The API is never reached; each test answers the calls it expects.
 */

async function apiOffline(page: Page) {
  await page.route(`${E2E_API}/**`, (route) => route.abort('connectionrefused'));
}

/** Skip the consent banner for tests that are not about it. */
async function declineAnalytics(page: Page) {
  await page.addInitScript(() => window.localStorage.setItem('tf_consent', JSON.stringify({ v: 1, analytics: 'denied' })));
}

test.describe('marketing site', () => {
  test.beforeEach(async ({ page }) => {
    await apiOffline(page);
  });

  test('home page: hero, calls to action and structured data', async ({ page }) => {
    await declineAnalytics(page);
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('from requirement to invoice');
    await expect(page.getByRole('link', { name: /Start your 14-day trial/ })).toHaveAttribute('href', 'http://localhost:3000/signup');
    await expect(page.getByRole('main').getByRole('link', { name: 'Book a demo' }).first()).toHaveAttribute('href', '/demo/');
    const types = await page.locator('script[type="application/ld+json"]').evaluateAll((nodes) => nodes.map((node) => JSON.parse(node.textContent ?? '{}')['@type']));
    expect(types).toEqual(expect.arrayContaining(['Organization', 'SoftwareApplication']));
    await expect(page.locator('meta[property="og:image"]')).toHaveAttribute('content', /\/og\.png$/);
  });

  test('pricing: snapshot at build, currency and period toggles, seat estimate', async ({ page }) => {
    await declineAnalytics(page);
    await page.goto('/pricing/');
    const cards = page.getByTestId('plan-cards').locator('[data-testid^="plan-"]');
    await expect(cards).toHaveCount(snapshot.plans.length);

    await page.getByRole('radio', { name: '₹ INR' }).click();
    await expect(page.getByTestId('price-STARTER')).toHaveText('₹1,999');
    await page.getByRole('radio', { name: '$ USD' }).click();
    await expect(page.getByTestId('price-STARTER')).toHaveText('$29');
    // Yearly is shown per month: $29 × 12 × 5/6 = $290 a year → $24.17 a month.
    await page.getByRole('radio', { name: /Yearly/ }).click();
    await expect(page.getByTestId('price-STARTER')).toHaveText('$24.17');

    await page.getByRole('radio', { name: 'Monthly' }).click();
    await page.getByRole('radio', { name: '₹ INR' }).click();
    await page.getByTestId('seat-input').fill('5');
    // Starter: ₹1,999 with 2 seats + 3 × ₹799.
    await expect(page.getByTestId('estimate-STARTER')).toContainText('₹4,396');
    await page.getByTestId('seat-input').fill('30');
    await expect(page.getByTestId('estimate-STARTER')).toContainText('Up to 5 users');
  });

  test('pricing: live prices from the API replace the snapshot', async ({ page }) => {
    await declineAnalytics(page);
    const live = structuredClone(snapshot);
    const starterInr = live.plans[0]!.prices.find((price) => price.currency === 'INR' && price.interval === 'month')!;
    starterInr.baseMinor = 2_499_00;
    await page.route(`${E2E_API}/api/v1/plans`, (route) => route.fulfill({ json: { data: live }, headers: { 'access-control-allow-origin': '*' } }));
    await page.goto('/pricing/');
    await page.getByRole('radio', { name: '₹ INR' }).click();
    await expect(page.getByTestId('price-STARTER')).toHaveText('₹2,499');
  });

  test('demo form: sends the lead with first-touch UTM and confirms', async ({ page }) => {
    await declineAnalytics(page);
    let sent: Record<string, unknown> | null = null;
    await page.route(`${E2E_API}/api/v1/public/demo-requests`, async (route) => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' } });
      sent = route.request().postDataJSON() as Record<string, unknown>;
      return route.fulfill({ status: 202, json: { data: { received: true } }, headers: { 'access-control-allow-origin': '*' } });
    });

    await page.goto('/?utm_source=google&utm_medium=cpc&utm_campaign=ats-india');
    // Captured once the landing page has hydrated, kept for the visit.
    await expect.poll(() => page.evaluate(() => window.sessionStorage.getItem('tf_utm'))).toContain('ats-india');
    await page.goto('/switch/bullhorn/');
    await page.getByRole('link', { name: 'Plan the move with us' }).first().click();
    await expect(page).toHaveURL(/\/demo\/\?kind=MIGRATION&from=bullhorn/);

    const form = page.getByTestId('demo-form');
    await form.getByLabel('Your name').fill('Priya Raman');
    await form.getByLabel('Work email').fill('priya@northstar-talent.example');
    await form.getByLabel('Agency name').fill('Northstar Talent');
    await form.getByLabel('Recruiters on the team').selectOption('6-15');
    await expect(form.getByLabel('What do you use today?')).toHaveValue('bullhorn');
    await form.getByRole('button', { name: 'Send' }).click();

    await expect(page.getByTestId('demo-success')).toBeVisible();
    expect(sent).toMatchObject({
      kind: 'MIGRATION',
      name: 'Priya Raman',
      email: 'priya@northstar-talent.example',
      company: 'Northstar Talent',
      teamSize: '6-15',
      currentSystem: 'bullhorn',
      marketingConsent: false,
      page: '/demo/',
      utm: { source: 'google', medium: 'cpc', campaign: 'ats-india' },
    });
    expect(sent).not.toHaveProperty('website');
  });

  test('demo form: shows the API’s field errors', async ({ page }) => {
    await declineAnalytics(page);
    await page.route(`${E2E_API}/api/v1/public/demo-requests`, (route) =>
      route.fulfill({
        status: 422,
        json: { code: 'VALIDATION_FAILED', message: 'Use your work email address', details: [{ path: 'email', message: 'Use your work email address — temporary inboxes are not accepted' }] },
        headers: { 'access-control-allow-origin': '*' },
      }),
    );
    await page.goto('/demo/');
    const form = page.getByTestId('demo-form');
    await form.getByLabel('Your name').fill('Sam');
    await form.getByLabel('Work email').fill('sam@mailinator.com');
    await form.getByLabel('Agency name').fill('Sam Staffing');
    await form.getByLabel('Recruiters on the team').selectOption('1');
    await form.getByRole('button', { name: 'Request a demo' }).click();
    await expect(form.getByText(/temporary inboxes are not accepted/)).toBeVisible();
    await expect(form.getByLabel('Work email')).toHaveAttribute('aria-invalid', 'true');
  });

  test('legal templates and unverified comparisons are marked and kept out of search', async ({ page, request }) => {
    await declineAnalytics(page);
    await page.goto('/legal/terms/');
    await expect(page.getByTestId('draft-banner')).toContainText('pending legal review');
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);

    await page.goto('/compare/bullhorn/');
    await expect(page.getByTestId('draft-banner')).toBeVisible();
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);

    const sitemap = await (await request.get('/sitemap.xml')).text();
    expect(sitemap).toContain('/pricing/');
    expect(sitemap).toContain('/switch/bullhorn/');
    expect(sitemap).toContain('/blog/moving-off-spreadsheets/');
    expect(sitemap).not.toContain('/legal/terms/');
    expect(sitemap).not.toContain('/compare/bullhorn/');

    const robots = await (await request.get('/robots.txt')).text();
    expect(robots).toContain('Allow: /');
    expect(robots).toContain('/sitemap.xml');

    const feed = await request.get('/blog/feed.xml');
    expect(await feed.text()).toContain('<rss');
    const og = await request.get('/og.png');
    expect(og.headers()['content-type']).toBe('image/png');
  });

  test('analytics loads only after consent, and the choice is remembered', async ({ page }) => {
    let loaded = 0;
    await page.route(E2E_ANALYTICS, (route) => {
      loaded += 1;
      return route.fulfill({ contentType: 'text/javascript', body: 'window.__analytics = true;' });
    });
    await page.goto('/');
    const banner = page.getByTestId('consent-banner');
    await expect(banner).toBeVisible();
    await expect(page.locator('#tf-analytics')).toHaveCount(0);
    expect(loaded).toBe(0);

    await banner.getByRole('button', { name: 'Allow analytics' }).click();
    await expect(banner).toBeHidden();
    await expect(page.locator('#tf-analytics')).toHaveAttribute('data-domain', 'e2e.talentflow.test');
    await expect.poll(() => loaded).toBe(1);

    await page.reload();
    await expect(page.getByTestId('consent-banner')).toBeHidden();
    await expect(page.locator('#tf-analytics')).toHaveCount(1);

    // Withdraw from the footer: the banner asks again and the script is removed.
    await page.getByRole('button', { name: 'Analytics settings' }).click();
    await expect(page.getByTestId('consent-banner')).toBeVisible();
    await page.getByTestId('consent-banner').getByRole('button', { name: 'No thanks' }).click();
    await expect(page.locator('#tf-analytics')).toHaveCount(0);
  });

  test('help centre: 25 articles by category, search, article pages in the sitemap', async ({ page, request }) => {
    await declineAnalytics(page);
    await page.goto('/help/');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('How can we help?');
    await expect(page.locator('main a[href^="/help/"]')).toHaveCount(25);
    await page.getByLabel('Search the help centre').fill('gstin');
    const results = page.getByTestId('help-results');
    await expect(results.getByRole('link').first()).toContainText('Payments and GST invoices');
    await page.getByLabel('Search the help centre').fill('zzzz nothing');
    await expect(page.getByText('No article matches')).toBeVisible();

    await page.goto('/help/two-factor-authentication/');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Two-factor sign-in');
    await expect(page.getByRole('note')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Workspace security policy' }).first()).toHaveAttribute('href', '/help/workspace-security-policy/');
    const types = await page.locator('script[type="application/ld+json"]').evaluateAll((nodes) =>
      nodes.flatMap((node) => (JSON.parse(node.textContent ?? '{}')['@graph'] ?? []).map((entry: { '@type': string }) => entry['@type'])),
    );
    expect(types).toEqual(expect.arrayContaining(['TechArticle', 'BreadcrumbList']));
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', /\/help\/two-factor-authentication\/$/);

    // A tip renders as a note, not as the draft/legal warning.
    await page.goto('/help/set-up-your-workspace/');
    await expect(page.getByRole('note')).toContainText('Load sample data');
    await expect(page.getByTestId('draft-banner')).toHaveCount(0);

    const sitemap = await (await request.get('/sitemap.xml')).text();
    expect(sitemap).toContain('/help/</loc>');
    expect(sitemap).toContain('/help/export-and-delete-data/</loc>');
    expect((await request.get('/help/not-an-article/')).status()).toBe(404);
  });

  test('unknown pages get the 404 page with status 404', async ({ page }) => {
    await declineAnalytics(page);
    const response = await page.goto('/no-such-page/');
    expect(response?.status()).toBe(404);
    await expect(page.getByRole('heading', { name: 'We could not find that page' })).toBeVisible();
  });
});
