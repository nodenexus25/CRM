import { expect, test, type Page } from '@playwright/test';

/**
 * Phase 6 / Module 3: turn the careers page on, publish an open job, post it
 * to the Indeed feed, then apply as a visitor (no session).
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

test('publish a job on the careers page and apply as a visitor', async ({ page, browser }) => {
  await signIn(page);
  await page.goto('/settings/careers');
  const toggle = page.getByLabel('Publish the careers page');
  await expect(toggle).toBeVisible({ timeout: 30_000 });
  if (!(await toggle.isChecked())) {
    await toggle.click();
    await expect(page.getByText('Careers page saved')).toBeVisible();
  }
  const careersUrl = (await page.getByTestId('careers-url').textContent())?.trim() ?? '';
  expect(careersUrl).toMatch(/\/careers\//);

  const jobs = await page.request.get(`${API}/jobs?status=OPEN&pageSize=1`);
  const jobId = ((await jobs.json()) as { data: { items: { id: string }[] } }).data.items[0]!.id;
  await page.goto(`/jobs/${jobId}`);
  await page.getByRole('tab', { name: 'Publishing' }).click();
  const publish = page.getByLabel('Show on the careers page');
  if (!(await publish.isChecked())) await publish.click();
  await expect(page.getByRole('link', { name: /View page/ })).toBeVisible({ timeout: 30_000 });
  const indeed = page.getByTestId('board-INDEED');
  if (await indeed.getByRole('button', { name: /Post|Retry/ }).isVisible()) await indeed.getByRole('button', { name: /Post|Retry/ }).click();
  await expect(indeed.getByText('Live')).toBeVisible();
  const href = await page.getByRole('link', { name: /View page/ }).getAttribute('href');
  expect(href).toBeTruthy();

  // A visitor, with no session.
  const visitor = await browser.newContext();
  const guest = await visitor.newPage();
  await guest.goto(href!);
  await expect(guest.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 30_000 });
  expect(await guest.locator('script[type="application/ld+json"]').textContent()).toContain('"JobPosting"');
  await guest.getByLabel('First name').fill('Playwright');
  await guest.getByLabel('Last name').fill('Applicant');
  await guest.getByLabel('Email').fill(`applicant-${Date.now()}@example.test`);
  await guest.getByLabel('Résumé (PDF, Word or text, up to 10 MB)').setInputFiles({ name: 'resume.txt', mimeType: 'text/plain', buffer: Buffer.from('Playwright Applicant\nQA Engineer\nSkills: Playwright, TypeScript') });
  await guest.getByRole('checkbox', { name: /I agree/ }).click();
  await guest.getByRole('button', { name: 'Send application' }).click();
  await expect(guest.getByTestId('apply-done')).toBeVisible({ timeout: 30_000 });
  await visitor.close();
});
