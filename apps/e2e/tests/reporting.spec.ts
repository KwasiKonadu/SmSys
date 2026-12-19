import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { type Actor, approvedSchool, csrf, field, finishSetupSteps, open } from './support';

/** A school administrator reading the overview, running a report, filtering and sorting it, and taking it away as a file. */
test.describe.configure({ mode: 'serial' });

let owner: Actor;
let platform: Actor;
let base = '';

const api = async (path: string, body: unknown) => {
  const response = await owner.page.request.fetch(`/api/schools/${base.split('/').pop()}${path}`, {
    method: 'POST', data: body, headers: { 'X-CSRF-Token': await csrf(owner.page), Origin: process.env.E2E_BASE_URL! },
  });
  expect(response.ok(), `${path}: ${response.status()} ${await response.text()}`).toBe(true);
  return response.json();
};

test.beforeAll(async ({ browser }) => {
  const made = await approvedSchool(browser);
  owner = made.registrant;
  platform = made.platform;
  base = made.base;
  await finishSetupSteps(owner.page, base);
  await api('/students', { firstName: 'Ama', lastName: 'Boateng', admissionNumber: 'R-1' });
  await api('/students', { firstName: '=Kofi', lastName: 'Adjei', admissionNumber: 'R-2' });
});
test.afterAll(async () => {
  await owner?.context.close();
  await platform?.context.close();
});

test('shows the overview with the year it covers and figures that lead to their reports', async () => {
  const { page } = owner;
  await open(page, `${base}`);
  await page.getByRole('navigation', { name: 'School' }).getByRole('link', { name: 'Dashboard' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
  await expect(page.getByText('Academic year: 2026/2027.')).toBeVisible();
  await expect(page.getByRole('heading', { name: /^Attendance today \(\d{4}-\d{2}-\d{2}, Africa\/Accra\)$/ })).toBeVisible();
  await expect(page.getByText('No register has been submitted for today.')).toBeVisible();
  await expect(page.getByText('No fees are assigned in this year.')).toBeVisible();
  await page.getByRole('link', { name: '2', exact: true }).first().click();
  await expect(page.getByRole('heading', { name: 'Student directory' })).toBeVisible();
  await expect(page.getByRole('table', { name: 'Student directory' }).getByRole('row')).toHaveCount(3);
});

test('filters and sorts a report from the catalogue', async () => {
  const { page } = owner;
  await open(page, `${base}/reporting`);
  await page.getByRole('list', { name: 'Students reports' }).getByRole('link', { name: 'Student directory' }).click();
  const table = page.getByRole('table', { name: 'Student directory' });
  await table.getByRole('link', { name: /^Admission number/ }).click();
  await table.getByRole('link', { name: /^Admission number/ }).click();
  await expect(table.getByRole('row').nth(1)).toContainText('R-2');
  await field(page, 'Student status').selectOption('GRADUATED');
  await page.getByRole('button', { name: 'Show' }).click();
  await expect(page.getByText('Nothing matches.')).toBeVisible();

  await open(page, `${base}/reporting/exam-missing-scores?examinationBatch=2`);
  await expect(page.getByText('Nothing was searched.')).toBeVisible();
  await expect(page.getByText('Nothing in the examinations searched.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Newer examinations' })).toBeVisible();

  await open(page, `${base}/reporting/fee-statement`);
  await expect(page.getByText('Choose student (admission number) to see this report.')).toBeVisible();
});

test('makes a file in the background and downloads it', async () => {
  const { page } = owner;
  await open(page, `${base}/reporting/student-directory?studentStatus=ACTIVE`);
  await page.getByRole('button', { name: 'Export CSV' }).click();
  const link = page.getByRole('table', { name: 'Your report files' }).getByRole('link', { name: 'Download' });
  await expect(link).toBeVisible({ timeout: 30_000 });
  const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
  const text = readFileSync(await download.path(), 'utf8');
  expect(text).toContain('R-1');
  expect(text).toContain("'=Kofi Adjei");
});
