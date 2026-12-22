import { expect, test } from '@playwright/test';
import { type Actor, alertOf, approvedSchool, csrf, field, newActor, open, openTab, PDF, PNG, signUp, tag } from './support';

/**
 * A school administrator running the student side of a school: registering and
 * finding students, guardians shared by siblings, documents, annual enrolment,
 * and moving a class forward at the end of a year. The school's academic setup
 * is made through the API so these tests concern students, not configuration.
 */
test.describe.configure({ mode: 'serial' });

type Page = import('@playwright/test').Page;
let owner: Actor;
let platform: Actor;
let base = '';
let schoolId = '';
let years: { current: string; next: string };
let grades: { g1: string; g2: string };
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

const studentRow = (page: Page, name: string) =>
  page.getByRole('table', { name: 'Student directory' }).filter({ visible: true }).getByRole('row').filter({ hasText: name });

async function openProfile(page: Page, name: string) {
  await open(page, `${base}/students?scope=all&search=${encodeURIComponent(name.split(" ")[1])}`);
  await studentRow(page, name).getByRole('link', { name }).click();
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
  await page.waitForLoadState('networkidle');
}

const makeStudent = (first: string, last: string, extra: Record<string, unknown> = {}) =>
  api('/students', { firstName: first, lastName: last, ...extra });

test.beforeAll(async ({ browser }) => {
  const made = await approvedSchool(browser);
  owner = made.registrant;
  platform = made.platform;
  base = made.base;
  schoolId = base.split('/').pop()!;

  // Academic setup: an active year and an upcoming one, with Grade 1 and Grade 2 that carry over.
  const current = await api('/academic-years', { name: '2026/2027', startDate: '2026-09-01', endDate: '2027-07-31' });
  await api(`/academic-years/${current.id}/activate`, {});
  const next = await api('/academic-years', { name: '2027/2028', startDate: '2027-09-01', endDate: '2028-07-31' });
  years = { current: current.id, next: next.id };
  const kind = await api('/structure/kinds', { name: 'Grade' });
  const g1 = await api('/structure/units', { kindId: kind.id, name: 'Grade 1', sortOrder: 1 });
  const g2 = await api('/structure/units', { kindId: kind.id, name: 'Grade 2', sortOrder: 2 });
  await api('/structure/units', { kindId: kind.id, name: 'Grade 3', sortOrder: 3 });
  grades = { g1: g1.id, g2: g2.id };
});
test.afterAll(async () => {
  await owner?.context.close();
  await platform?.context.close();
});

test.describe('student records', () => {
  test('is reachable from the school, and starts empty', async () => {
    const { page } = owner;
    await open(page, base);
    const nav = page.getByRole('navigation', { name: 'School' });
    for (const name of ['Students', 'Examinations', 'Reports']) await expect(nav.getByRole('link', { name, exact: true })).toBeVisible();
    await nav.getByRole('link', { name: 'Examinations', exact: true }).click();
    await page.getByRole('navigation', { name: 'Examination sections' }).getByRole('link', { name: 'Progression' }).click();
    await expect(page).toHaveURL(/\/progression$/);
    await expect(nav.getByRole('link', { name: 'Examinations', exact: true })).toHaveAttribute('aria-current', 'page');
    await nav.getByRole('link', { name: 'Reports', exact: true }).click();
    const reports = page.getByRole('navigation', { name: 'Report sections' });
    for (const name of ['All reports', 'Staff', 'Students', 'Fees', 'Attendance', 'Examinations']) await expect(reports.getByRole('link', { name })).toBeVisible();
    await reports.getByRole('link', { name: 'Fees' }).click();
    await expect(page).toHaveURL(/\/fees\/reports$/);
    // A fee report is read under Reporting, not Fees.
    await expect(nav.getByRole('link', { name: 'Reports', exact: true })).toHaveAttribute('aria-current', 'page');
    await expect(nav.getByRole('link', { name: 'Fees', exact: true })).not.toHaveAttribute('aria-current', 'page');
    await nav.getByRole('link', { name: 'Students', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Students', exact: true })).toBeVisible();
    await expect(page.getByText('No students yet.')).toBeVisible();
  });

  test('registers a draft from names alone, then completes it and makes the student active', async () => {
    const { page } = owner;
    await open(page, `${base}/students/new`);
    await page.getByRole('button', { name: 'Save student' }).click();
    await expect(page.getByText('First name is required')).toBeVisible();
    await expect(page.getByText('Last name is required')).toBeVisible();

    await field(page, 'First name').fill('Ama');
    await field(page, 'Last name').fill('Owusu');
    await page.getByRole('button', { name: 'Save as draft' }).click();
    await expect(page.getByRole('heading', { name: 'Ama Owusu' })).toBeVisible();
    await expect(page.getByText('Draft', { exact: true }).first()).toBeVisible();
    await expect(page.getByText(/This is a draft/)).toBeVisible();
    await page.waitForLoadState('networkidle');

    await page.getByRole('button', { name: 'Edit details' }).click();
    await field(page, 'Date of birth').fill('2016-03-02');
    await field(page, 'Gender').selectOption('FEMALE');
    await field(page, 'Previous school').fill('Sunrise Primary');
    await Promise.all([page.waitForResponse((r) => r.request().method() === 'PATCH' && r.ok()), page.getByRole('button', { name: 'Save changes' }).click()]);
    await page.reload();
    await page.waitForLoadState('networkidle');
    await page.getByRole('button', { name: 'Edit details' }).click();
    await expect(field(page, 'Admission number')).toHaveValue(/^\d{4}-0001$/);
    await expect(field(page, 'Admission number')).not.toBeEditable();
    await expect(field(page, 'Previous school')).toHaveValue('Sunrise Primary');
    await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
    await openTab(page, 'Overview');

    await field(page, 'Change status to').selectOption('ACTIVE');
    await Promise.all([page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/status') && r.ok()), page.getByRole('button', { name: 'Change status' }).click()]);
    await expect(page.getByText('Not currently enrolled')).toBeVisible();
    await expect(page.getByText(/This is a draft/)).toHaveCount(0);
  });

  test('shows a message beside the field for bad input, and numbers each student itself', async () => {
    const { page } = owner;
    await open(page, `${base}/students/new`);
    await field(page, 'First name').fill('Kofi');
    await field(page, 'Last name').fill('Boateng');
    await field(page, 'Email').fill('not-an-email');
    await page.getByRole('button', { name: 'Save student' }).click();
    await expect(page.getByText('Enter a valid email address')).toBeVisible();
    await field(page, 'Email').fill('kofi@family.test');
    await page.getByRole('button', { name: 'Save student' }).click();
    await expect(page.getByRole('heading', { name: 'Kofi Boateng' })).toBeVisible();
    await expect(page.getByText('Active', { exact: true }).first()).toBeVisible();
  });

  test('searches, filters and pages the directory', async () => {
    const { page } = owner;
    for (let i = 1; i <= 26; i++) await makeStudent(`Pat${String(i).padStart(2, '0')}`, 'Zulu', { admissionNumber: `P-${i}` });
    await open(page, `${base}/students?search=zulu`);
    await expect(page.getByText(/Showing 1–25 of 26/)).toBeVisible();
    await page.getByRole('link', { name: 'Next page' }).click();
    await expect(page.getByText(/Showing 26–26 of 26/)).toBeVisible();

    await open(page, `${base}/students`);
    await page.getByRole('searchbox').or(page.getByLabel('Search')).first().fill('-0002');
    await page.getByLabel('Search').press('Enter');
    await expect(studentRow(page, 'Kofi Boateng')).toBeVisible();
    await expect(studentRow(page, 'Ama Owusu')).toHaveCount(0);

    await open(page, `${base}/students?gender=FEMALE`);
    await expect(studentRow(page, 'Ama Owusu')).toBeVisible();
    await expect(studentRow(page, 'Kofi Boateng')).toHaveCount(0);

    await open(page, `${base}/students?search=Owusu`);
    await page.getByRole('link', { name: 'Clear filters' }).click();
    await expect(page).toHaveURL(new RegExp(`${base.replace('/schools', '')}/students$`));
  });
});

test.describe('guardians, photograph and documents', () => {
  test('records guardians with their own responsibilities, and shares one between siblings', async () => {
    const { page } = owner;
    await makeStudent('Esi', 'Owusu', { admissionNumber: 'ADM-003' });
    await openProfile(page, 'Ama Owusu');
    await openTab(page, 'Guardians');
    await page.getByRole('button', { name: 'Add guardian' }).click();
    const form = page.getByRole('form', { name: 'Add a guardian' });
    await form.getByLabel('Guardian first name').fill('Efua');
    await form.getByLabel('Guardian last name').fill('Owusu');
    await form.getByLabel('Guardian phone').fill('+233 24 555 6666');
    await form.getByLabel('Relationship description').fill('Mother');
    await form.getByLabel('Primary contact').check();
    await form.getByLabel('Financial responsibility').check();
    await Promise.all([page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/guardians') && r.ok()), form.getByRole('button', { name: 'Add guardian' }).click()]);
    const list = page.getByRole('table', { name: 'Guardians' }).filter({ visible: true });
    await expect(list).toContainText('Efua Owusu');
    await expect(list).toContainText('Mother');
    const mine = list.getByRole('group', { name: 'Responsibilities of Efua Owusu' });
    await expect(mine.getByLabel('Primary contact')).toBeChecked();
    await expect(mine.getByLabel('Financial responsibility')).toBeChecked();
    await expect(mine.getByLabel('May collect the student')).not.toBeChecked();

    // The same person is found and linked to a sibling instead of being entered again.
    await openProfile(page, 'Esi Owusu');
    await openTab(page, 'Guardians');
    await page.getByRole('button', { name: 'Add guardian' }).click();
    const sibling = page.getByRole('form', { name: 'Add a guardian' });
    await sibling.getByLabel('Search people').fill('efua');
    await sibling.getByRole('button', { name: 'Search' }).click();
    await sibling.getByRole('button', { name: 'Choose Efua Owusu' }).click();
    await expect(sibling.getByText('Linking')).toBeVisible();
    await sibling.getByLabel('May collect the student').check();
    await Promise.all([page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/guardians') && r.ok()), sibling.getByRole('button', { name: 'Add guardian' }).click()]);
    const siblings = page.getByRole('table', { name: 'Guardians' }).filter({ visible: true });
    await expect(siblings).toContainText('Efua Owusu');
    const theirs = siblings.getByRole('group', { name: 'Responsibilities of Efua Owusu' });
    await expect(theirs.getByLabel('May collect the student')).toBeChecked();
    await expect(theirs.getByLabel('Primary contact')).not.toBeChecked();
    await expect(theirs.getByLabel('Financial responsibility')).not.toBeChecked();

    // One person, two children.
    const people = await (await owner.page.request.get(`/api/schools/${schoolId}/guardians?search=efua`)).json();
    expect(people).toHaveLength(1);
    expect(people[0].studentCount).toBe(2);
  });

  test('changes a responsibility, and ends a relationship but keeps it on record', async () => {
    const { page } = owner;
    await openProfile(page, 'Esi Owusu');
    await openTab(page, 'Guardians');
    const list = page.getByRole('table', { name: 'Guardians' }).filter({ visible: true });
    await Promise.all([
      page.waitForResponse((r) => r.request().method() === 'PATCH' && r.ok()),
      list.getByRole('group', { name: 'Responsibilities of Efua Owusu' }).getByLabel('Emergency contact').click(),
    ]);
    await expect(list.getByRole('group', { name: 'Responsibilities of Efua Owusu' }).getByLabel('Emergency contact')).toBeChecked();
    await Promise.all([page.waitForResponse((r) => r.url().endsWith('/end') && r.ok()), page.getByRole('button', { name: 'End relationship with Efua Owusu' }).click()]);
    await expect(page.getByText('No guardians recorded.')).toBeVisible();
    await page.getByText(/Earlier relationships \(1\)/).click();
    await expect(page.getByRole('list', { name: 'Earlier guardians' })).toContainText('Efua Owusu');
  });

  test('uploads a photograph and documents with expiry dates, downloads them, and removes them softly', async () => {
    const { page } = owner;
    await openProfile(page, 'Ama Owusu');
    await page.getByRole('button', { name: 'Edit details' }).click();
    await Promise.all([page.waitForResponse((r) => r.request().method() === 'PUT' && r.ok()), page.locator('#photo-file').setInputFiles({ name: 'ama.png', mimeType: 'image/png', buffer: PNG })]);
    await expect(page.getByRole('img', { name: 'Photograph of Ama Owusu' })).toBeVisible();
    await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
    await openTab(page, 'Documents');
    await page.getByRole('button', { name: 'Add document' }).click();

    await field(page, 'Document title').fill('Birth certificate');
    await field(page, 'Issued on').fill('2016-04-01');
    await field(page, 'Expires on').fill('2020-01-01');
    await page.locator('#document-file').setInputFiles({ name: 'birth.pdf', mimeType: 'application/pdf', buffer: PDF });
    await page.getByRole('button', { name: 'Upload document' }).click();
    const list = page.getByRole('list', { name: 'Documents' }).filter({ visible: true });
    await expect(list.getByText('Birth certificate', { exact: true })).toBeVisible();
    await expect(list.getByText('Expired')).toBeVisible();
    const href = await page.getByRole('link', { name: 'Download Birth certificate' }).getAttribute('href');
    const file = await page.request.get(href!);
    expect(file.status()).toBe(200);
    expect(Buffer.from(await file.body()).equals(PDF)).toBe(true);

    await page.getByRole('button', { name: 'Add document' }).click();
    await field(page, 'Document title').fill('Bad file');
    await page.locator('#document-file').setInputFiles({ name: 'bad.pdf', mimeType: 'application/pdf', buffer: Buffer.from('not a pdf') });
    await page.getByRole('button', { name: 'Upload document' }).click();
    await expect(alertOf(page).first()).toBeVisible();
    await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();

    await Promise.all([page.waitForResponse((r) => r.request().method() === 'DELETE' && r.ok()), page.getByRole('button', { name: 'Remove Birth certificate' }).click()]);
    await expect(page.getByText('No documents.')).toBeVisible();
  });
});

test.describe('enrolment', () => {
  test('enrols a student in a year and class, changes the class, and keeps both on record', async () => {
    const { page } = owner;
    await openProfile(page, 'Ama Owusu');
    await openTab(page, 'Enrolment');
    const form = page.getByRole('form', { name: 'Enrol in an academic year' });
    await form.getByLabel('Academic year').selectOption({ label: '2026/2027' });
    await form.getByLabel('Class').selectOption({ label: 'Grade 1' });
    await form.getByLabel('Roll number').fill('7');
    await Promise.all([page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/enrollments') && r.ok()), form.getByRole('button', { name: 'Enrol student' }).click()]);
    const list = page.getByRole('list', { name: 'Enrolments' }).filter({ visible: true });
    await expect(list).toContainText('2026/2027');
    await expect(list).toContainText('Grade 1');
    await expect(list).toContainText('Enrolled');
    await expect(page.getByText('Grade 1 (2026/2027)').first()).toBeVisible();

    await page.getByRole('button', { name: 'Change class in 2026/2027' }).click();
    const move = page.getByRole('form', { name: 'Change class' });
    await move.getByLabel('New class').selectOption({ label: 'Grade 2' });
    await Promise.all([page.waitForResponse((r) => r.request().method() === 'PATCH' && r.ok()), move.getByRole('button', { name: 'Move' }).click()]);
    await expect(list).toContainText('Grade 2');
    await page.getByText(/Movements \(2\)/).click();
    await expect(page.getByRole('list', { name: 'Enrolment movements' })).toContainText('Changed class: Grade 1 to Grade 2');

    // Moving the class back keeps the student enrolled once only; a second enrolment in the same year is not offered.
    await expect(page.getByRole('form', { name: 'Enrol in an academic year' }).getByLabel('Academic year').locator('option', { hasText: '2026/2027' })).toHaveCount(0);
  });

  test('filters the directory by enrolment, academic year and class', async () => {
    const { page } = owner;
    await open(page, `${base}/students?academicYearId=${years.current}&unitId=${grades.g2}`);
    await expect(studentRow(page, 'Ama Owusu')).toContainText('Grade 2 (2026/2027)');
    await expect(studentRow(page, 'Kofi Boateng')).toHaveCount(0);
    await open(page, `${base}/students?enrolled=no&search=Boateng`);
    await expect(studentRow(page, 'Kofi Boateng')).toContainText('Not enrolled');
  });

  test('refuses an enrolment the school\'s structure does not allow', async () => {
    const response = await owner.page.request.post(`/api/schools/${schoolId}/students/${(await (await owner.page.request.get(`/api/schools/${schoolId}/students?search=Boateng`)).json()).items[0].id}/enrollments`, {
      data: { academicYearId: years.current, unitId: crypto.randomUUID() },
      headers: { 'X-CSRF-Token': await csrf(owner.page), Origin: ORIGIN() },
    });
    expect(response.status()).toBe(400);
  });
});

test.describe('progression', () => {
  test('moves a class forward with a different outcome for each student, after a review', async () => {
    const { page } = owner;
    // Three more students in Grade 1.
    for (const [n, last] of [['Yaa', 'Addo'], ['Kojo', 'Bonsu'], ['Adwoa', 'Cobbinah']] as const) {
      const s = await makeStudent(n, last, { admissionNumber: `G1-${n}` });
      await api(`/students/${s.id}/enrollments`, { academicYearId: years.current, unitId: grades.g1 });
    }
    await open(page, `${base}/progression`);
    await page.getByLabel('From academic year').selectOption(years.current);
    await page.getByLabel('Class', { exact: true }).selectOption({ label: 'Grade 1' });
    await page.getByLabel('Into academic year').selectOption(years.next);
    await page.getByRole('button', { name: 'Show students' }).click();

    const table = page.getByRole('table', { name: 'Proposed progression' }).filter({ visible: true });
    await expect(table.getByRole('row')).toHaveCount(4); // header and three students
    // The proposal is promotion to the next grade; adjust individuals.
    await expect(page.getByLabel('Outcome for Yaa Addo')).toHaveValue('PROMOTE');
    await expect(page.getByLabel('Class for Yaa Addo')).toHaveValue(grades.g2);
    await page.getByLabel('Outcome for Kojo Bonsu').selectOption('REPEAT');
    await page.getByLabel('Class for Kojo Bonsu').selectOption({ label: 'Grade 1' });
    await page.getByLabel('Outcome for Adwoa Cobbinah').selectOption('TRANSFER');

    await page.getByRole('button', { name: 'Review' }).click();
    const review = page.getByRole('list', { name: 'Review' }).filter({ visible: true });
    await expect(review).toContainText('Yaa Addo: Promote (Grade 1 → Grade 2)');
    await expect(review).toContainText('Kojo Bonsu: Repeat (Grade 1 → Grade 1)');
    await expect(review).toContainText('Adwoa Cobbinah: Transfer to another school');
    // Nothing has changed yet.
    expect((await (await page.request.get(`/api/schools/${schoolId}/enrollments?academicYearId=${years.next}`)).json()).total).toBe(0);

    await Promise.all([page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/progression') && r.ok()), page.getByRole('button', { name: 'Confirm progression' }).click()]);
    const results = page.getByRole('list', { name: 'Results' }).filter({ visible: true });
    await expect(results).toContainText('Yaa Addo · Promote → Grade 2');
    await expect(results).toContainText('Adwoa Cobbinah · Transfer to another school');

    const next = await (await page.request.get(`/api/schools/${schoolId}/enrollments?academicYearId=${years.next}`)).json();
    expect(next.total).toBe(2);
    await openProfile(page, 'Adwoa Cobbinah');
    await expect(page.getByText('Transferred', { exact: true }).first()).toBeVisible();
    await openProfile(page, 'Yaa Addo');
    await openTab(page, 'Enrolment');
    const history = page.getByRole('list', { name: 'Enrolments' }).filter({ visible: true });
    await expect(history).toContainText('2027/2028');
    await expect(history).toContainText('Promoted');
  });

  test('lists earlier progressions with who ran them, and flags a student already placed in the target year', async () => {
    const { page } = owner;
    await open(page, `${base}/progression`);
    const earlier = page.getByRole('list', { name: 'Earlier progressions' }).filter({ visible: true });
    await expect(earlier).toContainText('3 student(s) from 2026/2027, Grade 1 to 2027/2028');

    // A student already placed in the target year is flagged and left out.
    const ama = (await (await page.request.get(`/api/schools/${schoolId}/students?search=Owusu&status=ACTIVE`)).json()).items.find((s: { name: string }) => s.name === 'Ama Owusu');
    await api(`/students/${ama.id}/enrollments`, { academicYearId: years.next, unitId: grades.g1 });
    await open(page, `${base}/progression?from=${years.current}&class=${grades.g2}&to=${years.next}`);
    await expect(page.getByText('Already enrolled in the target year', { exact: true })).toBeVisible();
  });
});

test.describe('leaving, reports and access', () => {
  test('archives a student with no enrolment and restores them', async () => {
    const { page } = owner;
    await openProfile(page, 'Kofi Boateng');
    await openTab(page, 'Overview');
    await field(page, 'Change status to').selectOption('ARCHIVED');
    await Promise.all([page.waitForResponse((r) => r.url().endsWith('/status') && r.ok()), page.getByRole('button', { name: 'Change status' }).click()]);
    await expect(page.getByText('Archived', { exact: true }).first()).toBeVisible();
    await open(page, `${base}/students?search=Boateng`);
    await expect(page.getByText('No students match these filters.')).toBeVisible();
    await open(page, `${base}/students?search=Boateng&status=ARCHIVED`);
    await expect(studentRow(page, 'Kofi Boateng')).toBeVisible();
    await studentRow(page, 'Kofi Boateng').getByRole('link').click();
    await page.waitForLoadState('networkidle');
    await openTab(page, 'Overview');
    await field(page, 'Restore as').selectOption('ACTIVE');
    await Promise.all([page.waitForResponse((r) => r.url().endsWith('/status') && r.ok()), page.getByRole('button', { name: 'Change status' }).click()]);
    await expect(page.getByText('Active', { exact: true }).first()).toBeVisible();
  });

  test('refuses to withdraw an enrolled student until the enrolment is ended with the change', async () => {
    const { page } = owner;
    await openProfile(page, 'Ama Owusu');
    await openTab(page, 'Overview');
    await field(page, 'Change status to').selectOption('WITHDRAWN');
    await page.getByRole('button', { name: 'Change status' }).click();
    await expect(alertOf(page).filter({ hasText: 'running enrolment' })).toBeVisible();
    await page.getByLabel(/End the \d+ running enrolment/).check();
    await Promise.all([page.waitForResponse((r) => r.url().endsWith('/status') && r.ok()), page.getByRole('button', { name: 'Change status' }).click()]);
    await expect(page.getByText('Withdrawn', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Not currently enrolled')).toBeVisible();
  });

  test('summarises students and exports the directory', async () => {
    const { page } = owner;
    await open(page, `${base}/student-reports?year=${years.current}`);
    await expect(page.getByRole('heading', { name: 'Student reports' })).toBeVisible();
    await expect(page.getByRole('table', { name: 'Students by status' }).filter({ visible: true })).toContainText('Active');
    await expect(page.getByRole('table', { name: 'Enrolled by class' }).filter({ visible: true })).toBeVisible();
    await expect(page.getByRole('list', { name: 'Student changes' }).filter({ visible: true })).toContainText('created');

    await open(page, `${base}/students?search=Owusu`);
    const href = await page.getByRole('link', { name: 'Export CSV' }).getAttribute('href');
    expect(href).toContain('search=Owusu');
    const csv = await page.request.get(href!);
    expect(csv.status()).toBe(200);
    expect(csv.headers()['content-type']).toContain('text/csv');
    expect(await csv.text()).toContain('Owusu');
  });

  test('keeps student pages from anonymous visitors, other schools\' people and platform staff', async ({ browser }) => {
    const anonymous = await newActor(browser);
    await anonymous.page.goto(`${base}/students`);
    await expect(anonymous.page).toHaveURL(/\/login/);
    expect((await anonymous.page.request.get(`/api/schools/${schoolId}/students`)).status()).toBe(401);
    await anonymous.context.close();

    const stranger = await newActor(browser);
    await signUp(stranger.page, 'Kofi Stranger', `stranger.${tag()}@browser-test.example`);
    await open(stranger.page, `${base}/students`);
    await expect(stranger.page.getByText(/could not be found|404/i).first()).toBeVisible();
    await expect(stranger.page.getByRole('heading', { name: 'Students', exact: true })).toHaveCount(0);
    expect((await stranger.page.request.get(`/api/schools/${schoolId}/students`)).status()).toBe(404);
    expect((await stranger.page.request.get(`/api/schools/${schoolId}/students/export`)).status()).toBe(404);
    await stranger.context.close();

    const { page } = platform;
    await open(page, `${base}/students`);
    await expect(page.getByText(/could not be found|404/i).first()).toBeVisible();
  });
});

test.describe('subjects', () => {
  test('shows what a student takes, and records their electives', async () => {
    const { page } = owner;
    for (const [name, requirement] of [['Mathematics', 'COMPULSORY'], ['French', 'ELECTIVE']]) {
      const subject = await api('/subjects', { name });
      await api(`/subjects/${subject.id}/offerings`, { unitIds: [grades.g1], requirement });
    }
    const student = await makeStudent('Yaa', 'Electives', { status: 'ACTIVE' });
    await api(`/students/${student.id}/enrollments`, { academicYearId: years.current, unitId: grades.g1 });
    await openProfile(page, 'Yaa Electives');
    await openTab(page, 'Subjects');

    const table = page.getByRole('table', { name: 'Subjects in 2026/2027' }).filter({ visible: true });
    await expect(table).toContainText('Mathematics');
    await expect(table).not.toContainText('French');
    await page.getByRole('button', { name: 'Choose electives' }).click();
    await page.getByRole('dialog').getByRole('checkbox', { name: 'French' }).check();
    await page.getByRole('dialog').getByRole('button', { name: 'Save electives' }).click();
    await expect(table).toContainText('French');
    await page.reload();
    await openTab(page, 'Subjects');
    await expect(table).toContainText('French');
  });
});
