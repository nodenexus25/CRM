import { expect, test, type Page } from '@playwright/test';

/**
 * Phase 4, Module 2: role dashboards. The seeded demo administrator lands on
 * the Executive dashboard, drills into a number, then builds a dashboard of
 * their own.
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

test('lands on the executive dashboard and drills into a KPI', async ({ page }) => {
  await signIn(page);

  await expect(page.getByRole('combobox', { name: 'Choose a dashboard' })).toHaveText(/Executive/, { timeout: 45_000 });
  const placements = page.getByRole('region', { name: 'Placements' }).first();
  await expect(placements).toBeVisible();

  await placements.getByRole('button').first().click();
  const drawer = page.getByRole('dialog');
  await expect(drawer.getByRole('heading', { name: 'Placements' })).toBeVisible();
  await expect(drawer.getByText(/\d+ records?/)).toBeVisible();
  await drawer.getByRole('button', { name: 'Close' }).click();

  // Switching the period re-queries every widget.
  await page.getByRole('combobox', { name: 'Period' }).click();
  await page.getByRole('option', { name: 'Last 12 months' }).click();
  await expect(placements).toBeVisible();
});

test('builds a custom dashboard with one widget', async ({ page }) => {
  const name = `E2E board ${Date.now().toString(36)}`;
  await signIn(page);

  await page.getByRole('button', { name: 'New', exact: true }).click();
  await page.getByLabel('Name').fill(name);
  await page.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByText('Dashboard created')).toBeVisible();

  await page.getByRole('button', { name: 'Add a widget' }).click();
  const editor = page.getByRole('dialog');
  await editor.getByLabel('Calls logged').check();
  await editor.getByRole('button', { name: 'Add widget' }).click();
  await page.getByRole('button', { name: 'Save layout' }).click();
  await expect(page.getByText('Dashboard saved')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Calls logged' })).toBeVisible();

  // Clean up.
  await page.getByRole('button', { name: 'Dashboard actions' }).click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await page.getByRole('button', { name: 'Delete dashboard' }).click();
  await expect(page.getByText('Dashboard deleted')).toBeVisible();
});
