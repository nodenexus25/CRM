import { expect, test, type Page } from '@playwright/test';

/**
 * Phase 4, Module 1a: the revenue and business-development primitives that
 * reporting reads. Signs in as the seeded demo administrator, logs a deal, and
 * sets an exchange rate.
 */
const DEMO_EMAIL = process.env.SEED_DEMO_EMAIL ?? 'admin@acme-demo.test';
const DEMO_PASSWORD = process.env.SEED_WORKSPACE_PASSWORD ?? 'Passw0rd!23';

async function signIn(page: Page): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Work email').fill(DEMO_EMAIL);
  await page.locator('#password').fill(DEMO_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/dashboard/, { timeout: 45_000 });
}

test('logs a deal and finds it in the open pipeline', async ({ page }) => {
  const name = `E2E deal ${Date.now().toString(36)}`;
  await signIn(page);

  await page.goto('/deals');
  await expect(page.getByRole('heading', { name: 'Deals' })).toBeVisible({ timeout: 45_000 });

  await page.getByRole('button', { name: 'New deal' }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill(name);
  await dialog.getByLabel('Value').fill('25000');
  await dialog.getByRole('button', { name: 'Create deal' }).click();

  await expect(page.getByText('Deal created')).toBeVisible();
  const row = page.getByRole('row').filter({ hasText: name });
  await expect(row).toBeVisible();
  // A new deal starts as a lead, weighted at the 10% stage default.
  await expect(row.getByText('Lead')).toBeVisible();
  await expect(row.getByText(/10% ·/)).toBeVisible();

  await row.getByRole('button', { name: `Delete ${name}` }).click();
  await page.getByRole('button', { name: 'Delete deal' }).click();
  await expect(page.getByText('Deal deleted')).toBeVisible();
});

test('records a monthly exchange rate', async ({ page }) => {
  await signIn(page);

  await page.goto('/settings/currency');
  await expect(page.getByRole('heading', { name: 'Currency' })).toBeVisible({ timeout: 45_000 });

  await page.getByLabel('Month').fill('2026-01');
  await page.getByLabel(/1 EUR = \?/).fill('1.0875');
  await page.getByRole('button', { name: 'Save rate' }).click();

  await expect(page.getByText(/Saved EUR → /)).toBeVisible();
  const row = page.getByRole('row').filter({ hasText: 'January 2026' });
  await expect(row.getByText('1.0875')).toBeVisible();
});
