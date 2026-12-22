import { expect, test, type Page } from '@playwright/test';

/**
 * Phase 5: Settings → Plan & billing. The seeded demo workspace is on Pro.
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

test('shows the plan, live usage against limits and the plan comparison', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings/billing');
  await expect(page.getByRole('heading', { name: 'Plan & billing' })).toBeVisible({ timeout: 45_000 });

  const current = page.getByTestId('current-plan');
  await expect(current.getByText('Pro plan')).toBeVisible();
  await expect(current.getByText('Active')).toBeVisible();

  const seats = page.getByTestId('meter-seats');
  await expect(seats).toContainText('Seats');
  await expect(seats).toContainText('/ 100');

  const comparison = page.getByTestId('plan-comparison');
  await expect(comparison.getByText('Starter')).toBeVisible();
  await expect(comparison.getByText('Current')).toBeVisible();
  await expect(comparison).toContainText('$');

  await page.getByRole('tab', { name: 'INR' }).click();
  await expect(comparison).toContainText('₹');
  await page.getByRole('tab', { name: 'Annual' }).click();
  await expect(comparison).toContainText('/yr');
});

test('a new workspace chooses a plan, pays on the hosted page and gets an invoice', async ({ page }) => {
  const stamp = Date.now().toString(36);
  await page.goto('/signup');
  await page.getByLabel('Company name').fill(`Billing E2E ${stamp}`);
  await page.getByLabel('First name').fill('Bill');
  await page.getByLabel('Last name').fill('Payer');
  await page.getByLabel('Work email').fill(`billing-${stamp}@talentflow.test`);
  await page.locator('#password').fill('Passw0rd!23');
  await page.locator('#acceptedTerms').click();
  await page.getByRole('button', { name: 'Create workspace' }).click();
  await expect(page).toHaveURL(/\/onboarding/, { timeout: 45_000 });

  await page.goto('/settings/billing');
  const current = page.getByTestId('current-plan');
  await expect(current.getByText('Free trial')).toBeVisible({ timeout: 45_000 });

  await page.getByRole('button', { name: 'Choose a plan' }).click();
  const dialog = page.getByTestId('checkout-dialog');
  await expect(dialog.getByTestId('checkout-total')).toContainText('$');
  await dialog.getByRole('button', { name: 'Continue to payment' }).click();

  // The fake provider's hosted page.
  await expect(page).toHaveURL(/\/billing\/fake-checkout\?session=/, { timeout: 45_000 });
  await expect(page.getByTestId('fake-checkout-amount')).toContainText('$');
  await page.getByRole('button', { name: /^Pay / }).click();

  await expect(page).toHaveURL(/\/settings\/billing\?checkout=success/, { timeout: 45_000 });
  await expect(current.getByText('Active')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('invoices')).toContainText(/TF\/\d{2}-\d{2}\/\d{6}/, { timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'Change plan' })).toBeVisible();
});
