import { expect, test } from '@playwright/test';
import { type Actor, approvedSchool, csrf, field, newActor, open, signUp, tag } from './support';

/**
 * A school administrator taking attendance: configuring statuses and school days, opening a class register,
 * marking students singly and in bulk, reviewing and submitting (with someone left unmarked), correcting a
 * submitted register, reopening it, reading a student's history, and reading reports and exports. Students and
 * the academic setup are made through the API so these tests concern attendance.
 */
test.describe.configure({ mode: 'serial' });

type Page = import('@playwright/test').Page;
let owner: Actor;
let platform: Actor;
let base = '';
let schoolId = '';
let yearId = '';
let kofiId = '';
const ORIGIN = () => process.env.E2E_BASE_URL!;
const DAY = '2026-09-07'; // a Monday inside the year, in the past

const api = async (path: string, body: unknown, method: 'POST' | 'PUT' | 'PATCH' = 'POST') => {
  const response = await owner.page.request.fetch(`/api/schools/${schoolId}${path}`, {
    method,
    data: body,
    headers: { 'X-CSRF-Token': await csrf(owner.page), Origin: ORIGIN() },
  });
  expect(response.ok(), `${method} ${path}: ${response.status()} ${await response.text()}`).toBe(true);
  return response.json();
};
const responded = (page: Page, method: string, suffix: string) => page.waitForResponse((r) => r.request().method() === method && r.url().endsWith(suffix));
const statusOf = (page: Page, student: string) => page.getByLabel(`Status for ${student}`);

test.beforeAll(async ({ browser }) => {
  const made = await approvedSchool(browser);
  owner = made.registrant;
  platform = made.platform;
  base = made.base;
  schoolId = base.split('/').pop()!;
  const year = await api('/academic-years', { name: '2026/2027', startDate: '2026-09-01', endDate: '2027-07-31' });
  await api(`/academic-years/${year.id}/activate`, {});
  yearId = year.id;
  const kind = await api('/structure/kinds', { name: 'Class group' });
  const unit = async (name: string, sortOrder: number) => (await api('/structure/units', { kindId: kind.id, name, sortOrder })).id as string;
  const [a, b] = [await unit('Class 1A', 1), await unit('Class 1B', 2)];
  const enrol = async (first: string, last: string, number: string, unitId: string) => {
    const s = await api('/students', { firstName: first, lastName: last, admissionNumber: number });
    await api(`/students/${s.id}/enrollments`, { academicYearId: year.id, unitId, enrolledOn: '2026-09-01' });
    return s.id as string;
  };
  await enrol('Ama', 'Owusu', 'A-1', a);
  kofiId = await enrol('Kofi', 'Boateng', 'A-2', a);
  await enrol('Esi', 'Adjei', 'A-3', a);
  await enrol('Yaw', 'Mensah', 'A-4', a);
  await enrol('Efua', 'Darko', 'B-1', b);
});
test.afterAll(async () => {
  await owner?.context.close();
  await platform?.context.close();
});

test.describe('attendance configuration', () => {
  test('is reachable from the school, starts daily with the standard statuses, and accepts a school\'s own rules', async () => {
    const { page } = owner;
    await open(page, base);
    await page.getByRole('navigation', { name: 'School' }).getByRole('link', { name: 'Attendance', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Attendance', exact: true })).toBeVisible();
    await page.getByRole('link', { name: 'Attendance settings' }).click();
    await expect(page.getByRole('heading', { name: 'Attendance settings' })).toBeVisible();
    const statuses = page.getByRole('list', { name: 'Attendance statuses' });
    for (const name of ['Present', 'Absent', 'Late', 'Excused']) await expect(statuses).toContainText(name);

    await field(page, 'New status').fill('On school trip');
    await field(page, 'Description').fill('Away with the school');
    await field(page, 'Counts as').selectOption({ label: 'Not counted' });
    await Promise.all([responded(page, 'POST', '/attendance/statuses'), page.getByRole('button', { name: 'Add status' }).click()]);
    await expect(statuses).toContainText('On school trip');
    await expect(statuses).toContainText('Away with the school');

    await field(page, 'New session').fill('Morning');
    await Promise.all([responded(page, 'POST', '/attendance/sessions'), page.getByRole('button', { name: 'Add session' }).click()]);
    await expect(page.getByRole('list', { name: 'Attendance sessions' })).toContainText('Morning');

    await field(page, 'Date').fill('2026-09-08');
    await field(page, 'Reason').fill('Founders day');
    await Promise.all([responded(page, 'POST', '/attendance/closures'), page.getByRole('button', { name: 'Add day' }).click()]);
    await expect(page.getByRole('list', { name: 'Closed days' })).toContainText('Founders day');
  });
});

test.describe('class register', () => {
  test('opens a register, lists only the class, and refuses closed days and duplicates', async () => {
    const { page } = owner;
    await open(page, `${base}/attendance`);
    await field(page, 'Academic year').selectOption(yearId);
    await field(page, 'Class').selectOption({ label: 'Class 1A' });
    await field(page, 'Date').fill('2026-09-08');
    await page.getByRole('button', { name: 'Open register' }).click();
    await expect(page.getByText(/closed on that date: Founders day/)).toBeVisible();

    await field(page, 'Date').fill(DAY);
    await Promise.all([responded(page, 'POST', '/attendance/registers'), page.getByRole('button', { name: 'Open register' }).click()]);
    await expect(page.getByRole('heading', { name: `Class 1A · ${DAY}` })).toBeVisible();
    await expect(page.getByText('Incomplete', { exact: true })).toBeVisible();
    const register = page.getByRole('table', { name: 'Register' });
    for (const name of ['Ama Owusu', 'Kofi Boateng', 'Esi Adjei', 'Yaw Mensah']) await expect(register).toContainText(name);
    await expect(register).not.toContainText('Efua Darko'); // another class
    await expect(page.getByRole('region', { name: 'Register totals' }).or(page.getByRole('term').first())).toBeDefined();

    // The register already exists: opening it again says so rather than making a second.
    await open(page, `${base}/attendance`);
    await field(page, 'Academic year').selectOption(yearId);
    await field(page, 'Class').selectOption({ label: 'Class 1A' });
    await field(page, 'Date').fill(DAY);
    await page.getByRole('button', { name: 'Open register' }).click();
    await expect(page.getByText(/already exists/)).toBeVisible();
    await expect(page.getByRole('table', { name: 'Registers' })).toContainText('Class 1A');
  });

  test('marks individually and in bulk, keeps unmarked apart from absent, and submits after a review', async () => {
    const { page } = owner;
    await open(page, `${base}/attendance`);
    await page.getByRole('table', { name: 'Registers' }).getByRole('link').first().click();
    await expect(page.getByRole('heading', { name: `Class 1A · ${DAY}` })).toBeVisible();
    await page.waitForLoadState('networkidle');

    await statusOf(page, 'Ama Owusu').selectOption({ label: 'Present' });
    await statusOf(page, 'Kofi Boateng').selectOption({ label: 'Absent' });
    await page.getByLabel('Remark for Kofi Boateng').fill('Sick');
    await page.getByLabel('Tick Esi Adjei').click();
    await field(page, 'Status to apply').selectOption({ label: 'Late' });
    await page.getByRole('button', { name: 'Apply to ticked students' }).click();
    await expect(statusOf(page, 'Esi Adjei')).toHaveValue(/.+/);
    await expect(statusOf(page, 'Yaw Mensah')).toHaveValue(''); // still not marked
    await Promise.all([responded(page, 'PUT', '/entries'), page.getByRole('button', { name: /Save marks/ }).click()]);
    await expect(page.getByRole('term').filter({ hasText: 'Not marked yet' }).locator('xpath=following-sibling::dd')).toHaveText('1');

    await page.getByRole('button', { name: 'Review and submit' }).click();
    const review = page.getByRole('region', { name: 'Review' });
    await expect(review).toContainText('Absent: 1');
    await expect(review).toContainText('Not marked: 1');
    await expect(review).toContainText('not as absent');
    await expect(review.getByRole('button', { name: 'Submit register' })).toBeDisabled();
    await review.getByRole('checkbox', { name: /Submit with 1 student/ }).check();
    await Promise.all([responded(page, 'POST', '/submit'), review.getByRole('button', { name: 'Submit register' }).click()]);
    await expect(page.getByText('Submitted', { exact: true }).first()).toBeVisible();
    await expect(statusOf(page, 'Ama Owusu')).toHaveCount(0); // read-only now
    await expect(page.getByRole('table', { name: 'Register' })).toContainText('Not marked');
  });

  test('corrects a submitted register with a reason, then reopens it, edits and submits again', async () => {
    const { page } = owner;
    await page.getByRole('button', { name: 'Correct Kofi Boateng' }).click();
    await field(page, 'New status').selectOption({ label: 'Late' });
    await field(page, 'Reason for the correction').fill('Parent confirmed a late arrival');
    await Promise.all([responded(page, 'POST', '/corrections'), page.getByRole('button', { name: 'Save correction' }).click()]);
    const corrections = page.getByRole('list', { name: 'Corrections' });
    await expect(corrections).toContainText('Kofi Boateng: Absent → Late');
    await expect(corrections).toContainText('Parent confirmed a late arrival');

    await page.getByRole('button', { name: 'Reopen register' }).click();
    await field(page, 'Reason for reopening').fill('Yaw arrived after the register closed');
    await Promise.all([responded(page, 'POST', '/reopen'), page.getByRole('button', { name: 'Reopen', exact: true }).click()]);
    await expect(page.getByText(/This register was reopened: Yaw arrived after the register closed/)).toBeVisible();
    await statusOf(page, 'Yaw Mensah').selectOption({ label: 'Present' });
    await Promise.all([responded(page, 'PUT', '/entries'), page.getByRole('button', { name: /Save marks/ }).click()]);
    await expect(corrections).toContainText('Edited while reopened');
    await page.getByRole('button', { name: 'Review and submit' }).click();
    const review = page.getByRole('region', { name: 'Review' });
    await expect(review).not.toContainText('have not been marked');
    await Promise.all([responded(page, 'POST', '/submit'), review.getByRole('button', { name: 'Submit register' }).click()]);
    await expect(page.getByRole('table', { name: 'Register' })).not.toContainText('Not marked');
    await expect(page.getByRole('button', { name: 'Reopen register' })).toBeVisible();
  });
});

test.describe('history, reports and exports', () => {
  test('shows a student\'s history with the correction, and reports from the school\'s rules', async () => {
    const { page } = owner;
    await open(page, `${base}/attendance/students/${kofiId}`);
    await expect(page.getByRole('heading', { name: /Attendance history/ })).toBeVisible();
    const days = page.getByRole('table', { name: 'Attendance days' });
    await expect(days).toContainText('Class 1A');
    await expect(days).toContainText('Late');
    await expect(days).toContainText('Corrected Absent → Late');
    await expect(days).toContainText('Sick');
    await expect(page.getByRole('table', { name: 'Attendance summary' })).toContainText('2026/2027');
    await expect(page.getByRole('table', { name: 'Attendance summary' })).toContainText('100.0%');

    await open(page, `${base}/attendance/reports`);
    await expect(page.getByRole('heading', { name: 'Attendance reports' })).toBeVisible();
    await expect(page.getByRole('table', { name: 'Attendance overall' })).toContainText('100.0%');
    await expect(page.getByRole('table', { name: 'Attendance by class' })).toContainText('Class 1A');
    await expect(page.getByRole('table', { name: 'Repeated absences' })).toContainText('No student reaches this.');
    await expect(page.getByRole('table', { name: 'Registers not submitted' })).toContainText('Every register is submitted.');
    await field(page, 'Group by').selectOption({ label: 'Date' });
    await page.getByRole('button', { name: 'Show', exact: true }).click();
    await expect(page.getByRole('table', { name: 'Attendance by date' })).toBeVisible();
  });

  test('exports CSV for those allowed, and the file holds the submitted attendance', async () => {
    const { page } = owner;
    await open(page, `${base}/attendance/reports`);
    await expect(page.getByRole('link', { name: 'Export entries CSV' })).toBeVisible();
    const response = await page.request.get(`/api/schools/${schoolId}/attendance/export?kind=entries`);
    expect(response.status()).toBe(200);
    expect(response.headers()['content-type']).toContain('text/csv');
    const text = await response.text();
    expect(text).toContain('Kofi Boateng');
    expect(text).toContain('Late');
    expect(text).not.toContain('Efua Darko'); // her class has no submitted register
  });
});

test.describe('access', () => {
  test('keeps attendance from anonymous visitors, other schools\' people and platform staff', async ({ browser }) => {
    const anonymous = await newActor(browser);
    await anonymous.page.goto(`${base}/attendance`);
    await expect(anonymous.page).toHaveURL(/\/login/);
    expect((await anonymous.page.request.get(`/api/schools/${schoolId}/attendance/registers`)).status()).toBe(401);
    await anonymous.context.close();

    const stranger = await newActor(browser);
    await signUp(stranger.page, 'Kofi Stranger', `stranger.${tag()}@browser-test.example`);
    await open(stranger.page, `${base}/attendance`);
    await expect(stranger.page.getByText(/could not be found|404/i).first()).toBeVisible();
    await expect(stranger.page.getByRole('heading', { name: 'Attendance', exact: true })).toHaveCount(0);
    for (const path of ['attendance/registers', 'attendance/settings', 'attendance/export', 'attendance/reports/summary']) expect((await stranger.page.request.get(`/api/schools/${schoolId}/${path}`)).status()).toBe(404);
    await stranger.context.close();

    await open(platform.page, `${base}/attendance`);
    await expect(platform.page.getByText(/could not be found|404/i).first()).toBeVisible();
  });
});
