import { expect, test, type Page } from '@playwright/test';

/**
 * Phase 6 / Module 4: create an API key (shown once), use it against the
 * public API, revoke it; add a webhook endpoint and remove it again.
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

test('create, use and revoke an API key', async ({ page, playwright }) => {
  await signIn(page);
  await page.goto('/settings/api');
  await page.getByRole('button', { name: 'New key' }).click();
  const name = `E2E key ${Date.now()}`;
  await page.getByLabel('Name').fill(name);
  await page.getByLabel('Read clients').check();
  await page.getByRole('button', { name: 'Create key' }).click();

  const secretField = page.getByTestId('api-key-secret');
  await expect(secretField).toBeVisible({ timeout: 30_000 });
  const secret = await secretField.inputValue();
  expect(secret).toMatch(/^tf_live_/);
  await page.getByRole('button', { name: 'Done' }).click();

  // The key works on the public API, with no session.
  const client = await playwright.request.newContext();
  const me = await client.get(`${API}/open/me`, { headers: { Authorization: `Bearer ${secret}` } });
  expect(me.status()).toBe(200);
  expect(((await me.json()) as { data: { scopes: string[] } }).data.scopes).toContain('clients:read');
  expect((await client.get(`${API}/open/candidates`, { headers: { Authorization: `Bearer ${secret}` } })).status()).toBe(403);

  // The list never shows the secret again.
  await expect(page.getByText(name)).toBeVisible();
  await expect(page.getByText(secret)).toHaveCount(0);

  const row = page.locator('li', { hasText: name });
  await row.getByRole('button', { name: 'Revoke' }).click();
  await page.getByRole('button', { name: 'Revoke key' }).click();
  await expect(page.getByText('Key revoked')).toBeVisible();
  await expect(row.getByText('revoked')).toBeVisible();
  expect((await client.get(`${API}/open/me`, { headers: { Authorization: `Bearer ${secret}` } })).status()).toBe(401);
  await client.dispose();
});

test('add and delete a webhook endpoint', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings/api');
  await page.getByRole('button', { name: 'Add endpoint' }).click();
  const url = `https://example.com/talentflow-e2e-${Date.now()}`;
  await page.getByLabel('Endpoint URL').fill(url);
  await page.getByRole('button', { name: 'Add endpoint' }).last().click();

  await expect(page.getByTestId('webhook-secret')).toBeVisible({ timeout: 30_000 });
  expect(await page.getByTestId('webhook-secret').inputValue()).toMatch(/^whsec_/);
  await page.getByRole('button', { name: 'Done' }).click();

  const card = page.locator('[data-testid^="webhook-"]', { hasText: url });
  await expect(card).toBeVisible();
  await card.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('button', { name: 'Delete endpoint' }).click();
  await expect(page.getByText('Endpoint deleted')).toBeVisible();
  await expect(page.getByText(url)).toHaveCount(0);
});
