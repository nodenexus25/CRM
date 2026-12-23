import { expect, test, type Page } from '@playwright/test';

/**
 * Phase 6 / Module 6: a recruiter makes a candidate-portal link, the
 * candidate opens it (no sign-in), sees their applications and saves a detail;
 * the recruiter revokes the link and it stops working.
 */
const DEMO_EMAIL = process.env.SEED_DEMO_EMAIL ?? 'admin@acme-demo.test';
const DEMO_PASSWORD = process.env.SEED_WORKSPACE_PASSWORD ?? 'Passw0rd!23';
const API = `${process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000'}/${process.env.NEXT_PUBLIC_API_PREFIX ?? 'api/v1'}`;

async function signIn(page: Page): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Work email').fill(DEMO_EMAIL);
  await page.locator('#password').fill(DEMO_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/dashboard/, { timeout: 45_000 });
}

test('candidate portal link: open, update details, revoke', async ({ page, browser }) => {
  await signIn(page);
  const list = await page.request.get(`${API}/candidates?pageSize=50`);
  const candidates = ((await list.json()) as { data: { items: { id: string; email: string | null }[] } }).data.items;
  const candidate = candidates.find((entry) => entry.email);
  expect(candidate, 'the demo workspace has a candidate with an email').toBeTruthy();

  await page.goto(`/candidates/${candidate!.id}`);
  await page.getByRole('button', { name: 'Portal access' }).click();
  await page.getByRole('button', { name: 'Copy a link instead' }).click();
  const urlField = page.getByTestId('portal-link-url');
  await expect(urlField).toBeVisible({ timeout: 15_000 });
  const url = await urlField.inputValue();
  expect(url).toMatch(/\/portal#token=tfp_/);
  await page.getByRole('button', { name: 'Done' }).click();

  // A fresh browser context: no TalentFlow session at all.
  const visitorContext = await browser.newContext();
  const visitor = await visitorContext.newPage();
  await visitor.goto(url);
  await expect(visitor.getByRole('heading', { name: /Candidate portal/ })).toBeVisible({ timeout: 30_000 });
  await expect(visitor).toHaveURL(/\/portal$/);
  await expect(visitor.getByText('Your applications')).toBeVisible();

  await visitor.getByLabel('Current title').fill(`Portal tester ${Date.now()}`);
  await visitor.getByRole('button', { name: 'Save details' }).click();
  await expect(visitor.getByText('Your details are saved')).toBeVisible({ timeout: 15_000 });

  // Revoke: the next load refuses the link.
  await page.getByRole('button', { name: 'Portal access' }).click();
  await page.getByTestId('portal-access-row').first().getByRole('button', { name: 'Revoke' }).click();
  await expect(page.getByText('Link revoked')).toBeVisible({ timeout: 15_000 });
  await visitor.reload();
  await expect(visitor.getByText('This link does not work')).toBeVisible({ timeout: 30_000 });
  await visitorContext.close();
});
