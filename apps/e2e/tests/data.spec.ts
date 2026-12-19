import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { type Actor, approvedSchool, csrf, field, open } from './support';

/**
 * A school administrator bringing records in from a spreadsheet and taking them out again: mapping, preview,
 * a correction, a decision about a possible duplicate, approval, the error report, a saved template, exports.
 */
test.describe.configure({ mode: 'serial' });

let owner: Actor;
let platform: Actor;
let base = '';

const api = async (path: string, body: unknown) => {
  const response = await owner.page.request.fetch(`/api/schools/${base.split('/').pop()}${path}`, {
    method: 'POST',
    data: body,
    headers: { 'X-CSRF-Token': await csrf(owner.page), Origin: process.env.E2E_BASE_URL! },
  });
  expect(response.ok(), `${path}: ${response.status()} ${await response.text()}`).toBe(true);
  return response.json();
};
const spreadsheet = (lines: string[]) => ({ name: 'old-register.csv', mimeType: 'text/csv', buffer: Buffer.from(lines.join('\n') + '\n') });

test.beforeAll(async ({ browser }) => {
  const made = await approvedSchool(browser);
  owner = made.registrant;
  platform = made.platform;
  base = made.base;
  await api('/students', { firstName: 'Ama', lastName: 'Boateng', admissionNumber: 'OLD-1' });
});
test.afterAll(async () => {
  await owner?.context.close();
  await platform?.context.close();
});

async function upload(lines: string[]) {
  const { page } = owner;
  await open(page, `${base}/data`);
  const form = page.getByRole('form', { name: 'Upload a file' });
  await field(page, 'What the file contains').selectOption({ label: 'Students' });
  await form.getByLabel('CSV or XLSX file').setInputFiles(spreadsheet(lines));
  await form.getByRole('button', { name: 'Upload' }).click();
  await expect(page.getByRole('heading', { name: 'old-register.csv', level: 1 })).toBeVisible();
}

test('maps a school’s own headings, previews without writing, and imports after corrections and approval', async () => {
  const { page } = owner;
  await open(page, base);
  await page.getByRole('navigation', { name: 'School' }).getByRole('link', { name: 'Import & export' }).click();
  await expect(page.getByRole('heading', { name: 'Import and export', level: 1 })).toBeVisible();

  await upload(['Adm No,Child,Family name,DOB,House', 'B-1,Kofi,Mensah,31/02/2015,Blue', 'B-2,Ama,Boateng,,Red', 'B-3,Esi,Owusu,05/03/2015,Blue']);
  const mapping = page.getByRole('form', { name: 'Column mapping' });
  await expect(mapping.getByLabel('Admission number', { exact: true })).toHaveValue('Adm No');
  await expect(mapping.getByLabel('Date of birth', { exact: true })).toHaveValue('DOB');
  await mapping.getByLabel('First name (required)').selectOption('Child');
  await mapping.getByLabel('Last name (required)').selectOption('Family name');
  await mapping.getByLabel('House').check();
  await mapping.getByLabel('Save this mapping as').fill('Old register');
  await mapping.getByRole('button', { name: 'Save template' }).click();
  await expect(mapping.getByText('Saved “Old register”.')).toBeVisible();
  await mapping.getByRole('button', { name: 'Check the file' }).click();

  const rows = page.getByRole('list', { name: 'Rows' });
  await expect(rows.getByRole('listitem', { name: 'Line 2' })).toContainText('is not a date');
  await expect(rows.getByRole('listitem', { name: 'Line 3' })).toContainText('Needs a decision');
  await expect(rows.getByRole('listitem', { name: 'Line 4' })).toContainText('Will create');

  const line2 = rows.getByRole('listitem', { name: 'Line 2' });
  await line2.getByRole('button', { name: 'Correct values' }).click();
  await line2.getByLabel('DOB').fill('28/02/2015');
  await line2.getByRole('button', { name: 'Save correction' }).click();
  await expect(line2).toContainText('Will create');
  await rows.getByRole('listitem', { name: 'Line 3' }).getByRole('button', { name: 'Leave out' }).click();
  await expect(rows.getByRole('listitem', { name: 'Line 3' })).toContainText('Will be skipped');

  await expect(page.getByText('Approving will create 2, update 0 and skip 1 record(s).')).toBeVisible();
  const approve = page.getByRole('button', { name: 'Approve and import' });
  await expect(approve).toBeDisabled();
  await page.getByLabel('I have checked the preview and want these records written').check();
  await approve.click();
  await expect(page.getByText('3 of 3 rows · 2 created · 0 updated · 1 skipped · 0 failed')).toBeVisible();
  await expect(page.getByRole('list', { name: 'Import history' })).toContainText('Completed');

  const [report] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Download error report' }).click()]);
  expect(readFileSync(await report.path(), 'utf8')).toContain('Line,Outcome,Reason,Adm No');
  await open(page, `${base}/students`);
  await expect(page.getByText('Owusu')).toBeVisible();
});

test('reuses a saved template, lists it, and cancels without writing', async () => {
  const { page } = owner;
  await upload(['Adm No,Child,Family name,DOB,House', 'C-1,Yaw,Darko,,Red']);
  const mapping = page.getByRole('form', { name: 'Column mapping' });
  await mapping.getByLabel('Use a saved template').selectOption({ label: 'Old register' });
  await expect(mapping.getByLabel('First name (required)')).toHaveValue('Child');
  await mapping.getByRole('button', { name: 'Check the file' }).click();
  await expect(page.getByText('Approving will create 1')).toBeVisible();
  await page.getByRole('button', { name: 'Cancel import' }).click();
  await expect(page.getByRole('list', { name: 'Import history' })).toContainText('Cancelled');
  await expect(page.getByRole('button', { name: 'Approve and import' })).toHaveCount(0);

  await page.getByRole('navigation', { name: 'Data' }).getByRole('link', { name: 'Mapping templates' }).click();
  await expect(page.getByRole('list', { name: 'Templates' })).toContainText('Old register');
  await page.getByRole('button', { name: 'Remove Old register' }).click();
  await expect(page.getByText('No templates saved yet.')).toBeVisible();
});

test('says why a file cannot be read', async () => {
  const { page } = owner;
  await open(page, `${base}/data`);
  const form = page.getByRole('form', { name: 'Upload a file' });
  await field(page, 'What the file contains').selectOption({ label: 'Students' });
  await form.getByLabel('CSV or XLSX file').setInputFiles({ name: 'students.csv', mimeType: 'text/csv', buffer: Buffer.from('%PDF-1.4 not a spreadsheet') });
  await form.getByRole('button', { name: 'Upload' }).click();
  await expect(form).toContainText('not a spreadsheet');
});

/** A valid students file of about `bytes`: long free-text cells, so the row count stays modest. */
function filler(bytes: number) {
  const note = 'n'.repeat(1900);
  const lines = ['Admission number,First name,Last name,Notes'];
  for (let i = 0, size = 0; size < bytes - 2000; i++) {
    lines.push(`F-${i},Pupil,Number${i},${note}`);
    size += lines[lines.length - 1].length + 1;
  }
  return Buffer.from(lines.join('\n') + '\n');
}

test('takes a file up to the documented 5 MiB through the web app, and says when one is too large', async () => {
  const { page } = owner;
  const MiB = 1024 * 1024;
  const send = async (buffer: Buffer) => {
    await open(page, `${base}/data`);
    const form = page.getByRole('form', { name: 'Upload a file' });
    await field(page, 'What the file contains').selectOption({ label: 'Students' });
    await form.getByLabel('CSV or XLSX file').setInputFiles({ name: 'large.csv', mimeType: 'text/csv', buffer });
    await form.getByRole('button', { name: 'Upload' }).click();
    return form;
  };
  // The limit the API is configured with is checked before anything is sent, however large the file.
  await expect(await send(filler(5 * MiB + 100_000))).toContainText('Files may be at most 5 MiB');
  await expect(await send(filler(12 * MiB))).toContainText('Files may be at most 5 MiB');
  const largest = filler(5 * MiB);
  expect(largest.length).toBeGreaterThan(5 * MiB - 4000);
  expect(largest.length).toBeLessThanOrEqual(5 * MiB);
  await send(largest);
  await expect(page.getByRole('heading', { name: 'large.csv', level: 1 })).toBeVisible();
});

test('exports records and the whole school, and downloads them', async () => {
  const { page } = owner;
  await open(page, `${base}/data/exports`);
  await field(page, 'Records').selectOption({ label: 'Students' });
  await page.getByRole('button', { name: 'Create export' }).click();
  const list = page.getByRole('list', { name: 'Exports' });
  const students = list.getByRole('listitem').filter({ hasText: 'Students · CSV' });
  await expect(students).toContainText('Ready');
  const [csv] = await Promise.all([page.waitForEvent('download'), students.getByRole('link', { name: 'Download' }).click()]);
  expect(readFileSync(await csv.path(), 'utf8')).toContain('OLD-1');

  const everything = page.getByRole('button', { name: 'Export all school data' });
  await expect(everything).toBeDisabled();
  await page.getByLabel('I understand this file holds the school’s personal and financial records').check();
  await everything.click();
  const full = list.getByRole('listitem').filter({ hasText: 'Full school export · ZIP' });
  await expect(full).toContainText('Ready');
  const [zip] = await Promise.all([page.waitForEvent('download'), full.getByRole('link', { name: 'Download' }).click()]);
  expect(readFileSync(await zip.path()).subarray(0, 2).toString()).toBe('PK');
});
