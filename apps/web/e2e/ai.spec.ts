import { expect, test, type Page } from '@playwright/test';

/**
 * Phase 6: AI in the app, with the offline provider the test stack runs.
 * Module 0: Settings → AI. Module 1: index the workspace, rank candidates for a
 * job with reasons, add one to the pipeline, rank jobs for a candidate, and AI
 * search from the candidates list. Module 2: draft a job description into the
 * job form, and summarise a candidate.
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

async function firstId(page: Page, path: string): Promise<string> {
  const response = await page.request.get(`${API}${path}`);
  expect(response.ok()).toBe(true);
  const body = (await response.json()) as { data: { items: { id: string }[] } };
  const id = body.data.items[0]?.id;
  expect(id).toBeTruthy();
  return id as string;
}

test('Settings → AI shows the offline provider and indexes the workspace', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings/ai');
  await expect(page.getByTestId('ai-provider')).toHaveText('Built-in rules (offline)', { timeout: 30_000 });
  await expect(page.getByLabel('Use AI features')).toBeChecked();
  await expect(page.getByText('Nothing is sent to an outside model provider.')).toBeVisible();
  await page.getByRole('button', { name: 'Index everything now' }).click();
  await expect(page.getByText('Embedding started.')).toBeVisible();
});

test('ranks candidates for a job with reasons and ranks jobs for a candidate', async ({ page }) => {
  await signIn(page);
  const jobId = await firstId(page, '/jobs?status=OPEN&pageSize=1');

  await page.goto(`/jobs/${jobId}`);
  await page.getByRole('tab', { name: 'Matches' }).click();
  await page.getByRole('button', { name: 'Find candidates' }).click();
  const rows = page.getByTestId('match-row');
  await expect(rows.first()).toBeVisible({ timeout: 45_000 });
  await expect(page.getByRole('list', { name: 'Matching candidates' }).getByRole('list', { name: 'Why this score' }).first()).toBeVisible();
  await expect(page.getByTestId('ai-provenance').first()).toContainText('Offline');

  // Add the top match to the pipeline.
  await rows.first().getByRole('checkbox').click();
  await page.getByRole('button', { name: /Add 1 to pipeline/ }).click();
  await expect(page.getByText('Added to the pipeline')).toBeVisible();
  await expect(rows.first().getByText('In pipeline')).toBeVisible();

  // The candidate's side.
  await rows.first().getByRole('link').first().click();
  await expect(page).toHaveURL(/\/candidates\//);
  await page.getByRole('tab', { name: 'Matching jobs' }).click();
  await page.getByRole('button', { name: 'Find jobs' }).click();
  await expect(page.getByRole('list', { name: 'Matching jobs' })).toBeVisible({ timeout: 45_000 });
});

test('AI search finds candidates from a description', async ({ page }) => {
  await signIn(page);
  await page.goto('/candidates');
  await page.getByRole('button', { name: 'AI search' }).click();
  await page.getByLabel('Describe the candidate').fill('software engineer');
  await page.getByRole('button', { name: 'Search' }).click();
  await expect(page.getByTestId('semantic-results').getByRole('listitem').first()).toBeVisible({ timeout: 45_000 });
});

test('drafts a job description into the new-job form', async ({ page }) => {
  await signIn(page);
  await page.goto('/jobs/new');
  await page.locator('#job-title').fill('Payroll Accountant');
  await page.getByRole('button', { name: 'Write with AI' }).click();
  await page.getByLabel('Must-have skills').fill('Tally, GST');
  await page.getByRole('button', { name: /Write draft/ }).click();
  const draft = page.getByTestId('jd-draft');
  await expect(draft).toContainText('We are hiring a Payroll Accountant', { timeout: 30_000 });
  await expect(draft.getByTestId('ai-provenance')).toContainText('Offline');
  await page.getByRole('button', { name: 'Use this draft' }).click();
  await expect(page.locator('#job-description')).toHaveValue(/We are hiring a Payroll Accountant/);
  await expect(page.locator('#job-requirements')).toHaveValue(/Hands-on experience with Tally/);
  await expect(page.locator('#job-responsibilities')).toHaveValue(/^- /);
});

test('summarises a candidate on the profile', async ({ page }) => {
  await signIn(page);
  const candidateId = await firstId(page, '/candidates?pageSize=1');
  await page.goto(`/candidates/${candidateId}`);
  const card = page.getByTestId('candidate-ai-summary');
  await expect(card).toBeVisible({ timeout: 30_000 });
  await card.getByRole('button', { name: /Summarise|Regenerate/ }).click();
  await expect(card.getByTestId('ai-summary-headline')).not.toBeEmpty({ timeout: 30_000 });
  await expect(card.getByRole('button', { name: /Regenerate/ })).toBeVisible();
  await expect(card.getByTestId('ai-provenance')).toContainText('Offline');
});
