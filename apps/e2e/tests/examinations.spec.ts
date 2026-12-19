import { expect, test } from '@playwright/test';
import { type Actor, approvedSchool, csrf, field, newActor, open, signUp, tag } from './support';

/**
 * A school administrator running an examination: a grading system, an examination with weighted components,
 * score entry (singly and in bulk, with absent and exempt), calculation, review, approval and finalization,
 * a correction after finalization, a student's result history, reports and CSV. The academic setup and the
 * students are made through the API so these tests concern examinations.
 */
test.describe.configure({ mode: 'serial' });

type Page = import('@playwright/test').Page;
let owner: Actor;
let platform: Actor;
let base = '';
let schoolId = '';
let esiId = '';
let examUrl = '';
const ORIGIN = () => process.env.E2E_BASE_URL!;

const api = async (path: string, body: unknown, method: 'POST' | 'PUT' | 'PATCH' = 'POST') => {
  const response = await owner.page.request.fetch(`/api/schools/${schoolId}${path}`, {
    method,
    data: body,
    headers: { 'X-CSRF-Token': await csrf(owner.page), Origin: ORIGIN() },
  });
  expect(response.ok(), `${method} ${path}: ${response.status()} ${await response.text()}`).toBe(true);
  return response.json();
};
const responded = (page: Page, method: string, suffix: string) => page.waitForResponse((r) => r.request().method() === method && r.url().includes(suffix));
const row = (page: Page, table: string, text: string) => page.getByRole('table', { name: table, exact: true }).getByRole('row').filter({ hasText: text });

test.beforeAll(async ({ browser }) => {
  const made = await approvedSchool(browser);
  owner = made.registrant;
  platform = made.platform;
  base = made.base;
  schoolId = base.split('/').pop()!;
  const year = await api('/academic-years', { name: '2026/2027', startDate: '2026-09-01', endDate: '2027-07-31' });
  await api(`/academic-years/${year.id}/activate`, {});
  const grade = await api('/structure/kinds', { name: 'Grade', rank: 1 });
  const klass = await api('/structure/kinds', { name: 'Class group', yearScoped: true, rank: 5 });
  const gradeUnit = await api('/structure/units', { kindId: grade.id, name: 'Grade 1' });
  const a = await api('/structure/units', { kindId: klass.id, name: 'Class 1A', academicYearId: year.id, parentIds: [gradeUnit.id] });
  const maths = await api('/subjects', { name: 'Mathematics' });
  await api(`/subjects/${maths.id}/offerings`, { unitIds: [gradeUnit.id] });
  const enrol = async (first: string, last: string, number: string) => {
    const s = await api('/students', { firstName: first, lastName: last, admissionNumber: number });
    await api(`/students/${s.id}/enrollments`, { academicYearId: year.id, unitId: a.id, enrolledOn: '2026-09-01' });
    return s.id as string;
  };
  await enrol('Ama', 'Owusu', 'X-1');
  await enrol('Kofi', 'Boateng', 'X-2');
  esiId = await enrol('Esi', 'Adjei', 'X-3');
  await enrol('Yaw', 'Mensah', 'X-4');
});
test.afterAll(async () => {
  await owner?.context.close();
  await platform?.context.close();
});

test.describe('configuration', () => {
  test('creates a grading system with the school\'s own bands, and rejects bands that leave scores ungraded', async () => {
    const { page } = owner;
    await open(page, base);
    await page.getByRole('navigation', { name: 'School' }).getByRole('link', { name: 'Examinations', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Examinations', exact: true, level: 1 })).toBeVisible();
    await page.getByRole('link', { name: 'Grading systems' }).click();
    await expect(page.getByRole('heading', { name: 'Grading systems', exact: true, level: 1 })).toBeVisible();

    await field(page, 'Name', { exact: true }).fill('Percent grades');
    await page.locator('#band-min-0').fill('10'); // the lowest band must start at 0
    await page.locator('#band-label-0').fill('F');
    await page.getByRole('button', { name: 'Create grading system' }).click();
    await expect(page.getByText(/lowest band must start at 0/)).toBeVisible();

    await page.locator('#band-min-0').fill('0');
    await page.locator('#band-desc-0').fill('Fail');
    await page.getByRole('button', { name: 'Add band' }).click();
    await page.getByRole('button', { name: 'Add band' }).click();
    await page.locator('#band-label-1').fill('C');
    await page.locator('#band-min-1').fill('50');
    await page.locator('#band-label-2').fill('A');
    await page.locator('#band-min-2').fill('75');
    await page.locator('#band-desc-2').fill('Excellent');
    await Promise.all([responded(page, 'POST', '/exams/grading-systems'), page.getByRole('button', { name: 'Create grading system' }).click()]);
    const bands = page.getByRole('table', { name: 'Percent grades bands' });
    await expect(bands).toContainText('Excellent');
    await expect(bands).toContainText('75.00 to 100.00');
    await expect(page.getByText('Version 1')).toBeVisible();
  });

  test('sets up an examination with weighted components, and opens it only when the weights total 100', async () => {
    const { page } = owner;
    await open(page, `${base}/exams`);
    await field(page, 'Name', { exact: true }).fill('End of term 1');
    await field(page, 'Academic year').selectOption({ label: '2026/2027' });
    await field(page, 'Grading system').selectOption({ label: 'Percent grades' });
    await page.getByLabel('Class 1A').check();
    await Promise.all([responded(page, 'POST', '/exams/examinations'), page.getByRole('button', { name: 'Create examination' }).click()]);
    await expect(page.getByRole('heading', { name: 'End of term 1' })).toBeVisible();
    examUrl = page.url();

    await expect(page.getByText('Add at least one assessment component')).toBeVisible();
    await field(page, 'Component name').fill('Class assessment');
    await field(page, 'Maximum score').fill('40');
    await field(page, 'Weight (%)').fill('30');
    await Promise.all([responded(page, 'POST', '/components'), page.getByRole('button', { name: 'Add component' }).click()]);
    await expect(row(page, 'Components', 'Class assessment')).toContainText('40.00');
    await page.getByRole('button', { name: 'Open for scores' }).click();
    await expect(page.getByText(/component weights total 30.00, they must total 100/).first()).toBeVisible();

    await field(page, 'Component name').fill('Examination');
    await field(page, 'Maximum score').fill('100');
    await field(page, 'Weight (%)').fill('70');
    await Promise.all([responded(page, 'POST', '/components'), page.getByRole('button', { name: 'Add component' }).click()]);
    await Promise.all([responded(page, 'POST', '/activate'), page.getByRole('button', { name: 'Open for scores' }).click()]);
    await expect(page.getByText('Open for scores', { exact: true }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add component' })).toHaveCount(0); // the structure is fixed once open
    await expect(row(page, 'Score sheets', 'Mathematics')).toContainText('Class 1A');
    await expect(row(page, 'Score sheets', 'Mathematics')).toContainText('0 of 8');
  });
});

test.describe('scores and results', () => {
  test('enters scores with a missing one left as not entered, never zero, and refuses a score above the maximum', async () => {
    const { page } = owner;
    await open(page, examUrl);
    await page.getByRole('link', { name: 'Scores for Mathematics Class 1A' }).click();
    await expect(page.getByRole('heading', { name: 'Mathematics · Class 1A' })).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: '8 of 8 scores not yet entered' })).toBeVisible();

    const enter = async (student: string, component: string, score: string) => {
      await page.getByLabel(`${student} ${component} status`).selectOption({ label: 'Score' });
      await page.getByLabel(`${student} ${component} score`).fill(score);
    };
    await enter('Ama Owusu', 'Class assessment', '41'); // above 40
    await Promise.all([responded(page, 'PUT', '/scores'), page.getByRole('button', { name: /^Save/ }).click()]);
    await expect(page.getByText(/above the maximum of 40.00/)).toBeVisible();
    await expect(page.getByText('Nothing was saved')).toBeVisible();

    await enter('Ama Owusu', 'Class assessment', '30');
    await enter('Ama Owusu', 'Examination', '80');
    await enter('Kofi Boateng', 'Class assessment', '40');
    await enter('Kofi Boateng', 'Examination', '90');
    await enter('Esi Adjei', 'Class assessment', '10');
    await enter('Esi Adjei', 'Examination', '40');
    await enter('Yaw Mensah', 'Examination', '55'); // his class assessment is not entered
    await Promise.all([responded(page, 'PUT', '/scores'), page.getByRole('button', { name: /^Save/ }).click()]);
    await expect(page.getByText('7 change(s) saved.').or(page.getByText(/14 change\(s\) saved/))).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: '1 of 8 scores not yet entered' })).toBeVisible();
    await expect(page.getByLabel('Yaw Mensah Class assessment status')).toHaveValue('');
  });

  test('calculates, shows why a result is incomplete, and completes it by bulk-marking an exemption', async () => {
    const { page } = owner;
    await page.getByRole('link', { name: 'Calculate and review results' }).click();
    await expect(page.getByRole('heading', { name: 'Results · Mathematics · Class 1A' })).toBeVisible();
    await Promise.all([responded(page, 'POST', '/results/calculate'), page.getByRole('button', { name: 'Calculate', exact: true }).click()]);
    await expect(row(page, 'Results', 'Ama Owusu')).toContainText('78.50');
    await expect(row(page, 'Results', 'Ama Owusu')).toContainText('A · Excellent');
    await expect(row(page, 'Results', 'Esi Adjei')).toContainText('35.50');
    await expect(row(page, 'Results', 'Yaw Mensah')).toContainText('Incomplete');
    await expect(row(page, 'Results', 'Yaw Mensah')).toContainText('Class assessment: score not yet entered');
    await expect(row(page, 'Results', 'Yaw Mensah').getByRole('cell').nth(1)).toHaveText('—'); // no total, not zero
    await expect(page.getByText('1 result(s) are incomplete')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Send for review' })).toBeDisabled();

    await page.getByRole('link', { name: 'Scores', exact: true }).click();
    await page.getByLabel('Select Yaw Mensah').check();
    await page.getByLabel('Component', { exact: true }).selectOption({ label: 'Class assessment' });
    await page.getByLabel('Record', { exact: true }).selectOption({ label: 'Exempt' });
    await page.getByRole('button', { name: 'Apply to 1 selected' }).click();
    await Promise.all([responded(page, 'PUT', '/scores'), page.getByRole('button', { name: /^Save/ }).click()]);
    await expect(page.getByRole('status').filter({ hasText: '0 of 8 scores not yet entered' })).toBeVisible();
    await expect(page.getByRole('table', { name: 'Scores' })).toContainText('Out of date'.toLowerCase());
    await page.getByRole('link', { name: 'Calculate and review results' }).click();
    await Promise.all([responded(page, 'POST', '/results/calculate'), page.getByRole('button', { name: 'Calculate', exact: true }).click()]);
    await expect(row(page, 'Results', 'Yaw Mensah')).toContainText('55.00'); // the exemption is left out and the weight re-scaled
    await expect(page.getByRole('button', { name: 'Send for review' })).toBeEnabled();
  });

  test('moves the results through review, approval and finalization, showing the state at each step', async () => {
    const { page } = owner;
    await Promise.all([responded(page, 'POST', '/results/review'), page.getByRole('button', { name: 'Send for review' }).click()]);
    await expect(row(page, 'Results', 'Kofi Boateng')).toContainText('Under review');
    await expect(page.getByRole('button', { name: 'Finalize' })).toBeDisabled();
    await Promise.all([responded(page, 'POST', '/results/approve'), page.getByRole('button', { name: 'Approve', exact: true }).click()]);
    await expect(row(page, 'Results', 'Kofi Boateng')).toContainText('Approved');

    await page.getByRole('button', { name: 'Send back' }).click();
    await field(page, 'Reason for sending back').fill('Re-check one paper');
    await Promise.all([responded(page, 'POST', '/results/return'), page.getByRole('button', { name: 'Send back' }).last().click()]);
    await expect(row(page, 'Results', 'Kofi Boateng')).toContainText('Calculated (draft)');

    await Promise.all([responded(page, 'POST', '/results/review'), page.getByRole('button', { name: 'Send for review' }).click()]);
    await Promise.all([responded(page, 'POST', '/results/approve'), page.getByRole('button', { name: 'Approve', exact: true }).click()]);
    await Promise.all([responded(page, 'POST', '/results/finalize'), page.getByRole('button', { name: 'Finalize', exact: true }).click()]);
    await expect(row(page, 'Results', 'Kofi Boateng')).toContainText('Finalized');
    await expect(page.getByRole('button', { name: 'Calculate', exact: true })).toBeEnabled();
  });

  test('corrects a finalized result with a reason, and keeps the original in the history', async () => {
    const { page } = owner;
    await page.getByRole('button', { name: 'Correct Esi Adjei' }).click();
    await field(page, 'Component', { exact: true }).selectOption({ label: 'Examination' });
    await field(page, 'New score').fill('70');
    await field(page, 'Reason (required)').fill('Re-marked paper found 30 marks');
    await Promise.all([responded(page, 'POST', '/corrections'), page.getByRole('button', { name: 'Record correction' }).click()]);
    await expect(page.getByText('Correction recorded')).toBeVisible();
    await expect(row(page, 'Results', 'Esi Adjei')).toContainText('56.50');
    await expect(row(page, 'Results', 'Esi Adjei')).toContainText('Finalized');
    await expect(row(page, 'Results', 'Esi Adjei')).toContainText('1 correction');

    await page.getByRole('link', { name: 'Esi Adjei' }).click();
    await expect(page.getByRole('heading', { name: 'Examination results' })).toBeVisible();
    await expect(page.getByText('Class: Class 1A')).toBeVisible();
    await expect(page.getByText(/Examination: 40.00 → 70.00 \(total 35.50 F → 56.50 C\)/)).toBeVisible();
    await expect(page.getByText(/Re-marked paper found 30 marks/)).toBeVisible();
    await expect(page.getByText('Incomplete: 0 subject(s)')).toHaveCount(0);
    // The overall result keeps the grading it was finalized with, including after the school changes its grading.
    const overall = row(page, 'Overall results', 'End of term 1');
    await expect(overall).toContainText('56.50');
    await expect(overall).toContainText('Graded with version 1');
    const systems = await (await page.request.get(`/api/schools/${schoolId}/exams/grading-systems`)).json();
    await api(`/exams/grading-systems/${systems.items[0].id}/versions`, { bands: [{ label: 'Fail', minScore: 0 }, { label: 'Pass', minScore: 90 }], note: 'Stricter' });
    await page.reload();
    await expect(row(page, 'Overall results', 'End of term 1')).toContainText('C');
    await expect(row(page, 'Overall results', 'End of term 1')).toContainText('Graded with version 1');
    await open(page, `${base}/students/${esiId}`);
    await expect(page.getByRole('link', { name: 'View examination results' })).toBeVisible();
  });
});

test.describe('reports', () => {
  test('shows class performance, distributions and statuses, and exports a CSV', async () => {
    const { page } = owner;
    await open(page, `${base}/exams/reports`);
    await expect(page.getByRole('heading', { name: 'Examination reports' })).toBeVisible();
    const performance = row(page, 'Class performance', 'Mathematics');
    await expect(performance).toContainText('Class 1A');
    await expect(performance).toContainText('4'); // all four finalized
    await expect(page.getByText(/Mathematics:.*A 2/)).toBeVisible();
    await expect(page.getByText('Nothing is missing.')).toBeVisible();
    await expect(row(page, 'Results', 'Esi Adjei')).toContainText('Finalized');

    await field(page, 'Status').selectOption({ label: 'Incomplete' });
    await page.getByRole('button', { name: 'Show', exact: true }).click();
    await expect(page.getByText('0 result(s).')).toBeVisible();

    const response = await page.request.get(`/api/schools/${schoolId}/exams/export?kind=results`);
    expect(response.status()).toBe(200);
    expect(response.headers()['content-type']).toContain('text/csv');
    const text = await response.text();
    expect(text).toContain('Esi Adjei');
    expect(text).toContain('Finalized'.toUpperCase());
    expect(text).toContain('56.50');
  });
});

test.describe('access', () => {
  test('keeps examinations from anonymous visitors, other schools\' people and platform staff', async ({ browser }) => {
    const anonymous = await newActor(browser);
    await anonymous.page.goto(`${base}/exams`);
    await expect(anonymous.page).toHaveURL(/\/login/);
    expect((await anonymous.page.request.get(`/api/schools/${schoolId}/exams/examinations`)).status()).toBe(401);
    await anonymous.context.close();

    const stranger = await newActor(browser);
    await signUp(stranger.page, 'Kofi Stranger', `stranger.${tag()}@browser-test.example`);
    await open(stranger.page, `${base}/exams`);
    await expect(stranger.page.getByText(/could not be found|404/i).first()).toBeVisible();
    await expect(stranger.page.getByRole('heading', { name: 'Examinations', exact: true, level: 1 })).toHaveCount(0);
    for (const path of ['exams/examinations', 'exams/grading-systems', 'exams/export', 'exams/reports/summary']) expect((await stranger.page.request.get(`/api/schools/${schoolId}/${path}`)).status()).toBe(404);
    await stranger.context.close();

    await open(platform.page, `${base}/exams`);
    await expect(platform.page.getByText(/could not be found|404/i).first()).toBeVisible();
  });
});
