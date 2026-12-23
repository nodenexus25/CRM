import { createHmac } from 'node:crypto';

import { expect, test, type Page } from '@playwright/test';

const ADMIN_EMAIL = process.env.SEED_SUPER_ADMIN_EMAIL ?? 'superadmin@talentflow.test';
const PASSWORD = process.env.SEED_WORKSPACE_PASSWORD ?? 'Passw0rd!23';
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

function totp(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac('sha1', base32Decode(secret)).update(counter).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const binary = ((digest[offset]! & 0x7f) << 24) | (digest[offset + 1]! << 16) | (digest[offset + 2]! << 8) | digest[offset + 3]!;
  return String(binary % 1_000_000).padStart(6, '0');
}

const currentStep = () => Math.floor(Date.now() / 30_000);

/** A fresh code for a step after `lastUsed` that the server's ±1 window accepts (waits up to 30 s). */
async function nextCode(page: Page, secret: string, lastUsed: number): Promise<{ code: string; step: number }> {
  while (currentStep() < lastUsed) await page.waitForTimeout(1_000);
  const step = Math.max(lastUsed + 1, currentStep());
  return { code: totp(secret, step), step };
}

/**
 * Phase 5 / Module 5: the seeded platform super admin turns on 2FA, is sent
 * from the console to the platform sign-in (a normal session does not reach
 * it), signs in with a code, then uses the overview, the workspace directory
 * and maintenance mode. Turns 2FA off again so the seed stays reusable.
 */
test('platform staff reach the console only through the platform sign-in', async ({ page, request }) => {
  test.setTimeout(180_000);

  // Normal sign-in of the seeded super admin.
  await page.goto('/login');
  await page.getByLabel('Work email').fill(ADMIN_EMAIL);
  await page.locator('#password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByLabel('Authentication code'), 'Reseed the database: the seeded super admin already has 2FA on.').toHaveCount(0, { timeout: 5_000 });
  await expect(page).toHaveURL(/\/dashboard/, { timeout: 45_000 });

  // The console needs 2FA: enrol it.
  await page.goto('/settings/security');
  await page.getByRole('button', { name: 'Set up two-factor authentication' }).click({ timeout: 45_000 });
  const secret = (await page.getByTestId('totp-secret').getAttribute('data-secret')) ?? '';
  let lastStep = currentStep();
  await page.getByLabel('Code from the app').fill(totp(secret, lastStep));
  await page.getByRole('button', { name: 'Turn on' }).click();
  await page.getByRole('button', { name: 'I have saved them' }).click();

  // A support request from the super admin's own workspace, for the Support console step.
  const problem = `E2E problem ${Date.now().toString(36)}`;
  await page.getByRole('button', { name: 'Help and support' }).click();
  await page.getByRole('menuitem', { name: 'Report a problem' }).click();
  await page.getByRole('dialog').getByLabel('Summary').fill(problem);
  await page.getByRole('dialog').getByLabel('Details').fill('Export to Excel never finishes for the candidates list.');
  await page.getByRole('dialog').getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText(/Request TF-\d{6} sent/)).toBeVisible({ timeout: 30_000 });

  try {
    // A normal session is sent to the platform sign-in.
    await page.goto('/admin');
    await expect(page).toHaveURL(/\/admin\/login\?next=%2Fadmin/, { timeout: 45_000 });
    await page.getByLabel('Staff email').fill(ADMIN_EMAIL);
    await page.getByLabel('Password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByLabel('Authentication code')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('Don’t ask again on this device')).toHaveCount(0);
    const login = await nextCode(page, secret, lastStep);
    lastStep = login.step;
    await page.getByLabel('Authentication code').fill(login.code);
    await page.getByRole('button', { name: 'Verify and sign in' }).click();

    // Overview.
    await expect(page).toHaveURL(/\/admin$/, { timeout: 45_000 });
    await page.getByRole('button', { name: 'Recompute now' }).click();
    await expect(page.getByText(/Recomputed \d+ workspace/)).toBeVisible({ timeout: 45_000 });
    await expect(page.getByTestId('platform-kpis').getByText('MRR')).toBeVisible();

    // Directory → detail.
    await page.getByRole('navigation', { name: 'Platform console' }).getByRole('link', { name: 'Workspaces' }).click();
    await expect(page.getByRole('heading', { name: 'Workspaces' })).toBeVisible();
    await page.getByRole('link', { name: 'Acme Demo Staffing' }).click();
    await expect(page.getByRole('heading', { name: 'Acme Demo Staffing' })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('Usage against the plan')).toBeVisible();

    // Leads (Module 7): a demo request from the marketing site, qualified by staff.
    const agency = `E2E Lead Agency ${Date.now().toString(36)}`;
    // Anonymous, like the marketing site (no session cookies).
    const posted = await request.post('http://localhost:4000/api/v1/public/demo-requests', {
      data: { kind: 'DEMO', name: 'Priya Raman', email: `lead-${Date.now()}@northstar-talent.example`, company: agency, teamSize: '6-15', page: '/demo/' },
    });
    expect(posted.status()).toBe(202);
    await page.getByRole('navigation', { name: 'Platform console' }).getByRole('link', { name: 'Leads' }).click();
    await expect(page.getByRole('heading', { name: 'Leads' })).toBeVisible();
    await page.getByRole('button', { name: agency }).click();
    await page.locator('#lead-status').click();
    await page.getByRole('option', { name: 'Qualified' }).click();
    await page.getByLabel('Notes (staff only)').fill('Call booked for Tuesday');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('row', { name: new RegExp(agency) }).getByText('Qualified')).toBeVisible({ timeout: 30_000 });

    // Support (Module 8): reply to the request; it moves to "waiting on you".
    await page.getByRole('navigation', { name: 'Platform console' }).getByRole('link', { name: 'Support' }).click();
    await expect(page.getByRole('heading', { name: 'Support' })).toBeVisible();
    await page.getByRole('button', { name: problem }).click();
    const sheet = page.getByRole('dialog');
    await expect(sheet.getByRole('list', { name: 'Conversation' })).toContainText('never finishes');
    await sheet.getByLabel(/Reply to /).fill('Thanks, we are on it. Does it happen with fewer than 1,000 rows?');
    await sheet.getByRole('button', { name: 'Send reply' }).click();
    await expect(page.getByText(/Reply sent to /)).toBeVisible({ timeout: 30_000 });
    await expect(sheet.locator('#ticket-status')).toContainText('Waiting on you');
    await page.keyboard.press('Escape');

    // Emails (Module 8): every transactional email previews, HTML and text.
    await page.getByRole('navigation', { name: 'Platform console' }).getByRole('link', { name: 'Emails' }).click();
    await expect(page.getByRole('heading', { name: 'Emails' })).toBeVisible();
    await page.getByRole('button', { name: /Priya Shah invited you to Acme Staffing/ }).click();
    await expect(page.getByText('Workspace branding')).toBeVisible({ timeout: 30_000 });
    await expect(page.frameLocator('iframe[title="Preview of invite"]').getByText('Accept invitation')).toBeVisible();
    await page.getByRole('tab', { name: 'Plain text' }).click();
    await expect(page.getByText(/Accept invitation \(https:/)).toBeVisible();

    // Read-only maintenance shows the banner; staff are not blocked; switch it off again.
    await page.goto('/admin/maintenance');
    await page.getByLabel('Read-only').check();
    await page.getByLabel('Message to members (optional)').fill('E2E maintenance check');
    await page.getByRole('button', { name: 'Start read-only maintenance' }).click();
    await expect(page.getByTestId('maintenance-banner')).toContainText('E2E maintenance check', { timeout: 30_000 });
    await page.getByLabel('Off').check();
    await page.getByRole('button', { name: 'Switch maintenance off' }).click();
    await expect(page.getByTestId('maintenance-banner')).toHaveCount(0, { timeout: 30_000 });
  } finally {
    // Leave the seed as it was: 2FA off for the super admin.
    await page.goto('/settings/security');
    await page.getByRole('button', { name: 'Turn off' }).first().click({ timeout: 45_000 });
    await page.getByLabel('Password').fill(PASSWORD);
    const off = await nextCode(page, secret, lastStep);
    await page.getByLabel('Current code').fill(off.code);
    await page.getByRole('dialog').getByRole('button', { name: 'Turn off' }).click();
    await expect(page.getByRole('button', { name: 'Set up two-factor authentication' })).toBeVisible({ timeout: 30_000 });
  }
});
