import { expect, test } from '@playwright/test';

const API = process.env.E2E_API_URL ?? 'http://localhost:4000/api/v1';

/**
 * Phase 5 / Module 6: what production plumbing changes for a user.
 *
 * Turnstile is off locally (no site key), so the bot-protected forms must work
 * exactly as before; the web app sends its security headers; the API's public
 * status endpoint answers without a session.
 */
test('protected forms work without Turnstile configured, and the edge contract holds', async ({ page, request }) => {
  const login = await page.goto('/login');
  expect(login?.status()).toBe(200);
  const headers = login?.headers() ?? {};
  expect(headers['x-content-type-options']).toBe('nosniff');
  expect(headers['x-frame-options']).toBe('SAMEORIGIN');
  expect(headers['x-powered-by']).toBeUndefined();

  // Forgot password: no widget, the request goes through.
  await page.goto('/forgot-password');
  await expect(page.getByTestId('turnstile')).toHaveCount(0);
  await page.getByLabel('Work email').fill(`nobody-${Date.now().toString(36)}@talentflow.test`);
  await page.getByRole('button', { name: 'Send reset link' }).click();
  await expect(page.getByText('If that address has an account, a reset link is on its way.')).toBeVisible();

  // Signup renders its form without a security check to complete.
  await page.goto('/signup');
  await expect(page.getByLabel('Company name')).toBeVisible();
  await expect(page.getByText('Please complete the security check first.')).toHaveCount(0);

  const status = await request.get(`${API}/status`);
  expect(status.status()).toBe(200);
  expect((await status.json()).data).toBeTruthy();
});
