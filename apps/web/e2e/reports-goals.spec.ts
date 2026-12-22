import { expect, test, type Page } from '@playwright/test';

/**
 * Phase 4, Modules 3–6: run a standard report and export it, set a goal, build
 * a custom report, export in the background and schedule a report. Signs in as
 * the seeded demo administrator.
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

test('runs the recruiter scorecard and exports it as CSV', async ({ page }) => {
  await signIn(page);

  await page.goto('/reports');
  await expect(page.getByRole('heading', { name: 'Reports' })).toBeVisible({ timeout: 45_000 });
  await page.getByRole('link', { name: /Recruiter scorecard/ }).click();

  await expect(page.getByRole('heading', { name: 'Recruiter scorecard' })).toBeVisible({ timeout: 45_000 });
  await expect(page.getByRole('columnheader', { name: /Submissions/ }).first()).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Total' })).toBeVisible();

  await page.getByRole('button', { name: 'Export' }).click();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: /CSV/ }).first().click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^recruiter-scorecard-\d{4}-\d{2}-\d{2}\.csv$/);
});

test('sets a goal, shows its pace and removes it', async ({ page }) => {
  await signIn(page);

  await page.goto('/settings/goals');
  await expect(page.getByRole('heading', { name: 'Goals' })).toBeVisible({ timeout: 45_000 });

  await page.getByRole('button', { name: 'New goal' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Metric').click();
  await page.getByRole('option', { name: /Notes logged/ }).click();
  await dialog.getByLabel('Target').fill('987');
  await dialog.getByLabel('Person').click();
  const person = page.getByRole('option').first();
  const personName = (await person.textContent())?.trim() ?? '';
  await person.click();
  await dialog.getByRole('button', { name: 'Set goal' }).click();

  await expect(page.getByText('Goal set')).toBeVisible();
  const row = page.getByRole('row').filter({ hasText: 'Notes logged' }).filter({ hasText: personName }).filter({ hasText: '987' });
  await expect(row).toBeVisible();
  await expect(row.getByRole('progressbar')).toBeVisible();

  await row.getByRole('button', { name: `Remove goal for ${personName}` }).click();
  await page.getByRole('button', { name: 'Remove goal' }).click();
  await expect(page.getByText('Goal removed')).toBeVisible();
});

test('builds, runs, saves and deletes a custom report', async ({ page }) => {
  const name = `E2E report ${Date.now().toString(36)}`;
  await signIn(page);

  await page.goto('/reports/builder');
  await expect(page.getByRole('heading', { name: 'New custom report' })).toBeVisible({ timeout: 45_000 });

  await page.getByLabel('Group rows and count or total them').click();
  await page.getByRole('button', { name: 'Run report' }).click();
  await expect(page.getByText(/^\d[\d,]* rows?$/)).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'Count' })).toBeVisible();

  // An unsaved draft cannot be scheduled: the button explains instead of opening.
  // `aria-disabled` (not `disabled`) so it stays focusable and can explain
  // itself; Playwright treats it as disabled, hence `force`.
  const scheduleDraft = page.getByRole('button', { name: 'Schedule' });
  await expect(scheduleDraft).toHaveAttribute('aria-disabled', 'true');
  await scheduleDraft.click({ force: true });
  await expect(page.getByText(/^Save the report first\./)).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.getByLabel('Name').fill(name);
  await page.getByRole('button', { name: 'Save report' }).click();
  await expect(page.getByText('Report created')).toBeVisible();
  await expect(page).toHaveURL(/\/reports\/builder\?id=/);

  await page.goto('/reports');
  await expect(page.getByRole('link', { name: new RegExp(name) })).toBeVisible({ timeout: 45_000 });
  await page.getByRole('link', { name: new RegExp(name) }).click();
  await expect(page.getByRole('heading', { name })).toBeVisible({ timeout: 45_000 });
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.getByRole('button', { name: 'Delete report' }).click();
  await expect(page.getByText('Report deleted')).toBeVisible();
});

test('exports a report in the background and schedules it by email', async ({ page }) => {
  await signIn(page);

  await page.goto('/reports/recruiter_scorecard');
  await expect(page.getByRole('heading', { name: 'Recruiter scorecard' })).toBeVisible({ timeout: 45_000 });
  await expect(page.getByRole('cell', { name: 'Total' })).toBeVisible({ timeout: 45_000 });

  // Background export → exports page → ready to download.
  await page.getByRole('button', { name: 'Export' }).click();
  await page.getByRole('menuitem', { name: /Excel/ }).last().click();
  await expect(page.getByText('Exporting Recruiter scorecard in the background')).toBeVisible();
  await page.goto('/reports/exports');
  const exportRow = page.getByRole('row').filter({ hasText: 'Recruiter scorecard' }).first();
  await expect(exportRow.getByText('Ready')).toBeVisible({ timeout: 60_000 });
  await expect(exportRow.getByRole('button', { name: 'Download' })).toBeVisible();
  await exportRow.getByRole('button', { name: /Delete export/ }).click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByText('Export deleted')).toBeVisible();

  // Schedule from the report, send it now, then delete the schedule.
  const scheduleName = `E2E scorecard ${Date.now()}`;
  await page.goto('/reports/recruiter_scorecard');
  await page.getByRole('button', { name: 'Schedule', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill(scheduleName);
  await dialog.getByLabel('Attach as').click();
  await page.getByRole('option', { name: 'CSV' }).click();
  await dialog.getByRole('button', { name: 'Schedule', exact: true }).click();
  await expect(page.getByText(/^Scheduled: Every Monday at 08:00/)).toBeVisible();

  await page.goto('/reports/schedules');
  const row = page.getByRole('row').filter({ hasText: scheduleName });
  await expect(row).toBeVisible({ timeout: 45_000 });
  await row.getByRole('button', { name: 'Send now' }).click();
  await expect(page.getByText(/Sent to 1 recipient\(s\)|Nothing to report/)).toBeVisible({ timeout: 60_000 });
  await row.getByRole('button', { name: `Show history of ${scheduleName}` }).click();
  await expect(page.getByRole('list', { name: 'Recent deliveries' })).toBeVisible();

  await row.getByRole('button', { name: `Delete ${scheduleName}` }).click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByText('Schedule deleted')).toBeVisible();
});
