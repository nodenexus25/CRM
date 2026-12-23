import { expect, test, type Page } from '@playwright/test';

/**
 * Phase 6 / Module 5: connect a mailbox through the fake Google provider (the
 * dev and test servers have no real OAuth app), change a sync setting, and
 * disconnect. The fake consent screen sends the browser straight back through
 * the API's OAuth callback to Settings → Integrations.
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

test('connect, configure and disconnect a mailbox', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings/integrations');
  await expect(page.getByRole('heading', { name: 'Integrations' })).toBeVisible({ timeout: 30_000 });

  const existing = page.getByTestId('mailbox-google');
  if (await existing.isVisible().catch(() => false)) {
    await existing.getByRole('button', { name: 'Disconnect' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Disconnect' }).click();
    await expect(existing).toBeHidden({ timeout: 15_000 });
  }

  await page.getByRole('button', { name: 'Connect Google' }).click();
  await expect(page).toHaveURL(/\/settings\/integrations$/, { timeout: 30_000 });
  await expect(page.getByText('Account connected')).toBeVisible({ timeout: 15_000 });

  const card = page.getByTestId('mailbox-google');
  await expect(card).toBeVisible();
  await expect(card.getByText(DEMO_EMAIL)).toBeVisible();
  await expect(card.getByText('Connected')).toBeVisible();

  const sendSwitch = card.getByRole('switch', { name: 'Send from Gmail' });
  await expect(sendSwitch).toBeChecked();
  await sendSwitch.click();
  await expect(sendSwitch).not.toBeChecked({ timeout: 10_000 });

  await card.getByRole('button', { name: 'Sync now' }).click();
  await expect(page.getByText('Sync started')).toBeVisible();

  await card.getByRole('button', { name: 'Disconnect' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Disconnect' }).click();
  await expect(card).toBeHidden({ timeout: 15_000 });
  await expect(page.getByRole('button', { name: 'Connect Google' })).toBeEnabled();
});
