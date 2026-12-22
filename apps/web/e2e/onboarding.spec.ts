import { expect, test } from '@playwright/test';

/**
 * Phase 5 / Module 3: signup → wizard (country preset) → sample data →
 * checklist on the dashboard → remove sample data; and the workspace URL.
 */
test('a new workspace runs the wizard, explores sample data and removes it', async ({ page }) => {
  const stamp = Date.now().toString(36);
  const company = `Onboarding E2E ${stamp}`;

  await page.goto('/signup');
  await page.getByLabel('Company name').fill(company);
  await page.getByLabel('First name').fill('Ona');
  await page.getByLabel('Last name').fill('Boarding');
  await page.getByLabel('Work email').fill(`onboarding-${stamp}@talentflow.test`);
  await page.locator('#password').fill('Passw0rd!23');
  await page.locator('#acceptedTerms').click();
  await page.getByRole('button', { name: 'Create workspace' }).click();

  // Step 1 — country preset fills the locale.
  await expect(page).toHaveURL(/\/onboarding/, { timeout: 45_000 });
  const wizard = page.getByTestId('onboarding-wizard');
  await expect(wizard.getByText('Where do you recruit from?')).toBeVisible({ timeout: 45_000 });
  await page.locator('#onboarding-country').click();
  await page.getByRole('option', { name: 'India' }).click();
  await expect(page.locator('#onboarding-currency')).toHaveValue('INR');
  await expect(page.locator('#onboarding-timezone')).toHaveValue('Asia/Kolkata');
  await expect(wizard.getByText('Billed in INR with GST invoices.')).toBeVisible();
  await wizard.getByRole('button', { name: 'Continue' }).click();

  // Step 2 — team (skip inviting).
  await expect(wizard.getByText('Who else works the desk?')).toBeVisible();
  await wizard.getByRole('button', { name: 'Continue' }).click();

  // Step 3 — sample data, then finish.
  await expect(wizard.getByText('Bring your data in')).toBeVisible();
  await wizard.getByRole('button', { name: 'Load sample data' }).click();
  await expect(wizard.getByRole('button', { name: 'Sample data loaded' })).toBeVisible({ timeout: 30_000 });
  await wizard.getByRole('button', { name: 'Finish setup' }).click();

  // Dashboard: checklist + sample-data notice.
  await expect(page).toHaveURL(/\/dashboard/, { timeout: 45_000 });
  const started = page.getByTestId('getting-started');
  await expect(started.getByText('This workspace has sample data')).toBeVisible({ timeout: 45_000 });
  await expect(started.getByText('Get started')).toBeVisible();
  await expect(started.getByText(/of 8 done/)).toBeVisible();

  await page.goto('/candidates');
  await expect(page.getByText('Aarav Mehta').first()).toBeVisible({ timeout: 45_000 });

  await page.goto('/dashboard');
  await started.getByRole('button', { name: 'Remove sample data' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove sample data' }).click();
  await expect(started.getByText('This workspace has sample data')).toBeHidden({ timeout: 30_000 });

  // The help widget opens the support form.
  await page.getByRole('button', { name: 'Help and support' }).click();
  await page.getByRole('menuitem', { name: 'Contact support' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Summary').fill('How do I add a second pipeline?');
  await dialog.getByLabel('Details').fill('We run contract and permanent desks and want different stages.');
  await dialog.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText(/Request TF-\d{6} sent/)).toBeVisible({ timeout: 30_000 });
});

test('a workspace URL shows that workspace’s sign-in page', async ({ page }) => {
  await page.goto('/w/acme-demo');
  const panel = page.getByTestId('workspace-sign-in');
  await expect(panel.getByRole('heading', { name: /Sign in to/ })).toBeVisible({ timeout: 45_000 });

  await page.goto('/w/no-such-workspace-here');
  await expect(page.getByRole('heading', { name: 'Workspace not found' })).toBeVisible({ timeout: 45_000 });
});
