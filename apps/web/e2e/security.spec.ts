import { createHmac } from 'node:crypto';

import { expect, test } from '@playwright/test';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Decode(input: string): Buffer {
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of input.replace(/\s+/g, '').toUpperCase()) {
    value = (value << 5) | ALPHABET.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

/** RFC 6238 code for a 30-second step (what an authenticator app shows). */
function totp(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac('sha1', base32Decode(secret)).update(counter).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const binary = ((digest[offset]! & 0x7f) << 24) | (digest[offset + 1]! << 16) | (digest[offset + 2]! << 8) | digest[offset + 3]!;
  return String(binary % 1_000_000).padStart(6, '0');
}

const currentStep = () => Math.floor(Date.now() / 30_000);

/**
 * Phase 5 / Module 4: enrol TOTP from the security settings (QR + key, recovery
 * codes), sign in again with the second factor, then the data & privacy page
 * and the public security page.
 */
test('a member turns on two-factor sign-in and uses it', async ({ page }) => {
  const stamp = Date.now().toString(36);
  const email = `security-${stamp}@talentflow.test`;

  await page.goto('/signup');
  await page.getByLabel('Company name').fill(`Security E2E ${stamp}`);
  await page.getByLabel('First name').fill('Sami');
  await page.getByLabel('Last name').fill('Cure');
  await page.getByLabel('Work email').fill(email);
  await page.locator('#password').fill('Passw0rd!23');
  await page.locator('#acceptedTerms').click();
  await page.getByRole('button', { name: 'Create workspace' }).click();
  await expect(page).toHaveURL(/\/onboarding/, { timeout: 45_000 });
  await page.getByRole('button', { name: 'Skip for now' }).click();
  await expect(page).toHaveURL(/\/dashboard/, { timeout: 45_000 });

  // Enrol.
  await page.goto('/settings/security');
  await page.getByRole('button', { name: 'Set up two-factor authentication' }).click({ timeout: 45_000 });
  await expect(page.getByAltText('QR code for your authenticator app')).toBeVisible();
  const secret = (await page.getByTestId('totp-secret').getAttribute('data-secret')) ?? '';
  expect(secret).toMatch(/^[A-Z2-7]{32}$/);
  const enrolStep = currentStep();
  await page.getByLabel('Code from the app').fill(totp(secret, enrolStep));
  await page.getByRole('button', { name: 'Turn on' }).click();

  const codes = page.getByTestId('recovery-codes');
  await expect(codes.locator('li')).toHaveCount(10);
  await page.getByRole('button', { name: 'I have saved them' }).click();
  await expect(page.getByText('10 recovery codes left')).toBeVisible();
  await expect(page.getByTestId('sessions').getByText('This device')).toBeVisible();

  // Sign in again: password, then the code.
  await page.context().clearCookies();
  await page.goto('/login');
  await page.getByLabel('Work email').fill(email);
  await page.locator('#password').fill('Passw0rd!23');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByLabel('Authentication code')).toBeVisible({ timeout: 30_000 });
  await page.getByLabel('Authentication code').fill(totp(secret, Math.max(enrolStep + 1, currentStep())));
  await page.getByRole('button', { name: 'Verify and sign in' }).click();
  await expect(page).toHaveURL(/\/dashboard/, { timeout: 45_000 });

  // Data & privacy: the full export is one click away.
  await page.goto('/settings/data');
  await expect(page.getByRole('heading', { name: 'Data & privacy' })).toBeVisible({ timeout: 45_000 });
  await page.getByRole('button', { name: 'Export workspace' }).click();
  await expect(page.getByTestId('exports').getByText('Full workspace')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'Delete workspace…' })).toBeVisible();

  // Public trust page.
  await page.goto('/security');
  await expect(page.getByRole('heading', { name: 'Built to hold other people’s careers' })).toBeVisible();
});
