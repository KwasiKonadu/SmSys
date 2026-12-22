import { expect, type Page, test } from '@playwright/test';
import { type Actor, alertOf, approvedSchool, csrf, field, newActor, open, PDF, PNG, signUp, tag } from './support';

/**
 * A school administrator running the staff side of a school: registering and
 * finding staff, departments, account links, documents, teaching assignments,
 * leaving, and the reports. The school's academic setup is made through the API
 * so these tests concern staff, not configuration.
 */
test.describe.configure({ mode: 'serial' });

let owner: Actor;
let platform: Actor;
let base = '';
let schoolId = '';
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

const personRow = (page: import('@playwright/test').Page, name: string) =>
  page.getByRole('table', { name: 'Staff directory' }).filter({ visible: true }).getByRole('row').filter({ hasText: name });


/** Opens a person's profile from the directory and waits until it is showing and interactive. */
async function openProfile(page: import('@playwright/test').Page, name: string) {
  await open(page, `${base}/staff?search=${encodeURIComponent(name.split(' ')[1])}`);
  await personRow(page, name).getByRole('link', { name }).click();
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
  await page.waitForLoadState('networkidle');
}

test.beforeAll(async ({ browser }) => {
  const made = await approvedSchool(browser);
  owner = made.registrant;
  platform = made.platform;
  base = made.base;
  schoolId = base.split('/').pop()!;

  // Academic setup: an active year, a class for that year, and two subjects taught in it.
  const year = await api('/academic-years', { name: '2026/2027', startDate: '2026-09-01', endDate: '2027-07-31' });
  await api(`/academic-years/${year.id}/activate`, {});
  const kind = await api('/structure/kinds', { name: 'Class', yearScoped: true });
  const unit = await api('/structure/units', { kindId: kind.id, name: '1A', academicYearId: year.id });
  const maths = await api('/subjects', { name: 'Mathematics', code: 'MAT' });
  const science = await api('/subjects', { name: 'Science' });
  await api(`/subjects/${maths.id}/offerings`, { unitIds: [unit.id] });
  await api(`/subjects/${science.id}/offerings`, { unitIds: [unit.id] });
});
test.afterAll(async () => {
  await owner?.context.close();
  await platform?.context.close();
});

test.describe('staff records', () => {
  test('is reachable from the school, and starts empty', async () => {
    const { page } = owner;
    await open(page, base);
    const nav = page.getByRole('navigation', { name: 'School' });
    for (const name of ['Staff', 'Management', 'Teaching', 'Reports']) {
      await expect(nav.getByRole('link', { name, exact: true })).toBeVisible();
    }
    await nav.getByRole('link', { name: 'Staff', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Staff', exact: true })).toBeVisible();
    await expect(page.getByText('No staff yet.')).toBeVisible();
  });

  test('registers someone with only their names, and finishes the profile later', async () => {
    const { page } = owner;
    await open(page, `${base}/staff/new`);
    await page.getByRole('button', { name: 'Add staff member' }).click();
    await expect(page.getByText('First name is required')).toBeVisible();
    await expect(page.getByText('Last name is required')).toBeVisible();

    await field(page, 'First name').fill('Ama');
    await field(page, 'Last name').fill('Mensah');
    await page.getByRole('button', { name: 'Add staff member' }).click();
    await expect(page.getByRole('heading', { name: 'Ama Mensah' })).toBeVisible();
    await expect(page.getByText('Active', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Teaching', { exact: true }).first()).toBeVisible();

    await field(page, 'Staff number').fill('T-001');
    await field(page, 'Email').fill('ama@school.test');
    await field(page, 'Phone').fill('+233 24 111 2222');
    await field(page, 'Date joined').fill('2020-09-01');
    await field(page, 'Gender').selectOption('FEMALE');
    await page.getByRole('button', { name: 'Add a field' }).click();
    await field(page, 'Label').fill('Union membership');
    await field(page, 'Value').fill('GNAT');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('Saved.')).toBeVisible();

    await page.reload();
    await page.waitForLoadState('networkidle');
    await expect(field(page, 'Staff number')).toHaveValue('T-001');
    await expect(field(page, 'Value')).toHaveValue('GNAT');
    await expect(page.getByText('No. T-001')).toBeVisible();
  });

  test('shows a message beside the field for bad input and refuses a duplicate staff number', async () => {
    const { page } = owner;
    await open(page, `${base}/staff/new`);
    await field(page, 'First name').fill('Kofi');
    await field(page, 'Last name').fill('Boateng');
    await field(page, 'Email').fill('not-an-email');
    await page.getByRole('button', { name: 'Add staff member' }).click();
    await expect(page.getByText('Enter a valid email address')).toBeVisible();

    await field(page, 'Email').fill('kofi@school.test');
    await field(page, 'Staff number').fill('t 001');
    await page.getByRole('button', { name: 'Add staff member' }).click();
    await expect(alertOf(page).filter({ hasText: 'already used by Ama Mensah' })).toBeVisible();

    await field(page, 'Staff number').fill('T-002');
    await field(page, 'Category').selectOption('NON_TEACHING');
    await page.getByRole('button', { name: 'Add staff member' }).click();
    await expect(page.getByRole('heading', { name: 'Kofi Boateng' })).toBeVisible();
    await expect(page.getByText('Non-teaching', { exact: true }).first()).toBeVisible();
  });

  test('searches, filters and pages the directory', async () => {
    const { page } = owner;
    for (let i = 1; i <= 26; i++) {
      await api('/staff', { firstName: `Pat${String(i).padStart(2, '0')}`, lastName: 'Zulu', staffType: i % 2 ? 'TEACHING' : 'NON_TEACHING' });
    }
    await open(page, `${base}/staff`);
    const table = page.getByRole('table', { name: 'Staff directory' }).filter({ visible: true });
    await expect(page.getByText('Showing 1–25 of 28')).toBeVisible();
    await page.getByRole('link', { name: 'Next page' }).click();
    await expect(page.getByText('Showing 26–28 of 28')).toBeVisible();
    await expect(page.getByText('Page 2 of 2')).toBeVisible();

    await open(page, `${base}/staff`);
    await field(page, 'Search').fill('mensah');
    await field(page, 'Search').press('Enter');
    await expect(table.getByRole('row')).toHaveCount(2); // header and one person
    await expect(personRow(page, 'Ama Mensah')).toBeVisible();

    await page.getByRole('link', { name: 'Clear filters' }).click();
    await field(page, 'Category').selectOption('NON_TEACHING');
    // A choice applies on its own; wait for that before typing into the page it loads.
    await page.waitForURL(/type=NON_TEACHING/);
    await page.waitForLoadState('networkidle');
    await field(page, 'Search').fill('Boateng');
    await field(page, 'Search').press('Enter');
    await expect(personRow(page, 'Kofi Boateng')).toBeVisible();
    await expect(page.getByText('Showing 1–1 of 1')).toBeVisible();
    await expect(page).toHaveURL(/search=Boateng/);
    await page.waitForLoadState('networkidle');
    await field(page, 'Search').fill('nobody at all');
    await field(page, 'Search').press('Enter');
    await expect(page.getByText('No staff match these filters.')).toBeVisible();
  });
});

test.describe('departments and designations', () => {
  test('creates departments and designations the school names, and rejects duplicates', async () => {
    const { page } = owner;
    await open(page, `${base}/departments`);
    await field(page, 'Department name').fill('Science');
    await page.getByRole('button', { name: 'Add department' }).click();
    await expect(page.getByRole('list', { name: 'Departments' }).filter({ visible: true }).getByText('Science')).toBeVisible();
    await field(page, 'Department name').fill('science');
    await page.getByRole('button', { name: 'Add department' }).click();
    await expect(alertOf(page).filter({ hasText: 'already exists' })).toBeVisible();
    await field(page, 'Department name').fill('Sports');
    await page.getByRole('button', { name: 'Add department' }).click();
    await expect(page.getByRole('list', { name: 'Departments' }).filter({ visible: true }).getByText('Sports')).toBeVisible();

    await field(page, 'New designation').fill('Head of Science');
    await page.getByRole('button', { name: 'Add designation' }).click();
    await expect(page.getByRole('list', { name: 'Designations' }).filter({ visible: true }).getByText('Head of Science')).toBeVisible();
  });

  test('puts a person in several departments and gives them a designation', async () => {
    const { page } = owner;
    await openProfile(page, 'Ama Mensah');

    await page.locator('#designationId').selectOption({ label: 'Head of Science' });
    // The page may be remembered from an earlier visit with its old "Saved." message, so wait for the request itself.
    await Promise.all([
      page.waitForResponse((r) => r.request().method() === 'PATCH' && r.ok()),
      page.getByRole('button', { name: 'Save changes' }).click(),
    ]);

    const form = page.getByRole('form', { name: 'Departments' }).filter({ visible: true });
    await form.getByLabel('Science').check();
    await form.getByLabel('Sports').check();
    await Promise.all([
      page.waitForResponse((r) => r.request().method() === 'PUT' && r.ok()),
      form.getByRole('button', { name: 'Save departments' }).click(),
    ]);

    await open(page, `${base}/staff?departmentId=${await departmentId('Sports')}`);
    await expect(personRow(page, 'Ama Mensah')).toContainText('Science, Sports');
    await expect(personRow(page, 'Ama Mensah')).toContainText('Head of Science');
  });

  test('shows a department\'s members, and makes one the head', async () => {
    const { page } = owner;
    await open(page, `${base}/departments`);
    await page.getByRole('link', { name: 'Science' }).click();
    await expect(page.getByRole('heading', { name: 'Science' })).toBeVisible();
    await expect(page.getByRole('list', { name: 'Members' }).filter({ visible: true }).getByText('Ama Mensah')).toBeVisible();

    await field(page, 'Add a member of staff').selectOption({ label: 'Kofi Boateng' });
    await page.getByRole('button', { name: 'Add member' }).click();
    await expect(page.getByRole('list', { name: 'Members' }).filter({ visible: true }).getByText('Kofi Boateng')).toBeVisible();
    await page.getByRole('button', { name: 'Remove Kofi Boateng' }).click();
    await expect(page.getByRole('list', { name: 'Members' }).filter({ visible: true }).getByText('Kofi Boateng')).toHaveCount(0);

    await open(page, `${base}/departments`);
    await page.getByRole('button', { name: 'Edit Science' }).click();
    await field(page, 'Head').selectOption({ label: 'Ama Mensah' });
    await page.getByRole('form', { name: 'Edit Science' }).getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Head: Ama Mensah')).toBeVisible();
  });
});

async function departmentId(name: string) {
  const response = await owner.page.request.get(`/api/schools/${schoolId}/staff-departments`);
  return (await response.json()).departments.find((d: { name: string }) => d.name === name).id as string;
}

test.describe('account, photograph and documents', () => {
  test('links an existing member\'s account to a staff record, and unlinks it', async () => {
    const { page } = owner;
    await openProfile(page, 'Kofi Boateng');
    await expect(page.getByText('A staff record does not need an account.')).toBeVisible();

    const select = field(page, 'School member');
    await expect(select.locator('option')).toHaveCount(2); // placeholder and the administrator
    await select.selectOption({ index: 1 });
    await page.getByRole('button', { name: 'Link account' }).click();
    await expect(page.getByText(/Linked to/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Unlink account' })).toBeVisible();

    await page.getByRole('button', { name: 'Unlink account' }).click();
    await expect(page.getByRole('button', { name: 'Link account' })).toBeVisible();
    // The person is still on the staff list: nothing was deleted.
    await open(page, `${base}/staff?search=Boateng`);
    await expect(personRow(page, 'Kofi Boateng')).toBeVisible();
  });

  test('uploads, replaces and removes a photograph', async () => {
    const { page } = owner;
    await openProfile(page, 'Ama Mensah');
    await page.locator('#photo-file').setInputFiles({ name: 'ama.png', mimeType: 'image/png', buffer: PNG });
    await expect(page.getByAltText('Photograph of Ama Mensah')).toBeVisible();
    await page.locator('#photo-file').setInputFiles({ name: 'bad.png', mimeType: 'image/png', buffer: Buffer.from('not an image') });
    await expect(alertOf(page).filter({ hasText: /not a valid PNG or JPEG/ })).toBeVisible();
    await page.getByRole('button', { name: 'Remove photograph' }).click();
    await expect(page.getByText('No photograph.')).toBeVisible();
  });

  test('attaches documents with expiry dates, downloads them, and removes them', async () => {
    const { page } = owner;
    await openProfile(page, 'Ama Mensah');

    await page.getByRole('button', { name: 'Upload document' }).click();
    await expect(page.getByText('Choose a file.')).toBeVisible();

    await field(page, 'Document title').fill('Teaching licence');
    await field(page, 'Document category').fill('Certificate');
    await field(page, 'Issued on').fill('2019-01-01');
    await field(page, 'Expires on').fill('2020-01-01');
    await page.locator('#document-file').setInputFiles({ name: 'licence.pdf', mimeType: 'application/pdf', buffer: PDF });
    await page.getByRole('button', { name: 'Upload document' }).click();
    const list = page.getByRole('list', { name: 'Documents' }).filter({ visible: true });
    await expect(list.getByText('Teaching licence', { exact: true })).toBeVisible();
    await expect(list.getByText('Expired')).toBeVisible();

    const href = await page.getByRole('link', { name: 'Download Teaching licence' }).getAttribute('href');
    const file = await page.request.get(href!);
    expect(file.status()).toBe(200);
    expect(file.headers()['content-disposition']).toContain('attachment');
    expect(Buffer.from(await file.body()).equals(PDF)).toBe(true);

    await field(page, 'Document title').fill('Bad file');
    await page.locator('#document-file').setInputFiles({ name: 'notes.pdf', mimeType: 'application/pdf', buffer: Buffer.from('plain text, not a pdf') });
    await page.getByRole('button', { name: 'Upload document' }).click();
    await expect(alertOf(page).filter({ hasText: /does not match its declared type/ })).toBeVisible();

    await page.getByRole('button', { name: 'Remove Teaching licence' }).click();
    await expect(page.getByText('No documents.')).toBeVisible();
    expect((await page.request.get(href!)).status()).toBe(404);
  });
});

test.describe('teaching assignments', () => {
  const classes = (page: Page) => page.getByRole('table', { name: 'Classes' }).filter({ visible: true });
  const courses = (page: Page) => page.getByRole('table', { name: 'Courses' }).filter({ visible: true });
  /** Opens a course's panel from its row, and returns the panel. */
  const openCourse = async (page: Page, name: string) => {
    await courses(page).getByRole('row').filter({ hasText: name }).first().click();
    return page.getByRole('dialog', { name }).filter({ visible: true });
  };
  const add = async (page: Page, button: string, teacher: string) => {
    await page.getByRole('button', { name: button }).filter({ visible: true }).click();
    const form = page.getByRole('form', { name: 'Add a teacher' });
    await form.getByLabel('Teacher').selectOption({ label: teacher });
    await Promise.all([page.waitForResponse((r) => r.url().includes('/teaching-assignments') && r.request().method() === 'POST'), form.getByRole('button', { name: 'Add', exact: true }).click()]);
  };

  test('lists the classes with their class teachers, and adds a class teacher from the row', async () => {
    const { page } = owner;
    await open(page, `${base}/teaching`);
    await expect(page.getByRole('heading', { name: 'Teaching', exact: true })).toBeVisible();
    await expect(classes(page).getByRole('row').filter({ hasText: '1A' })).toContainText('None yet');
    await add(page, 'Add a class teacher: 1A', 'Ama Mensah');
    await expect(classes(page).getByRole('row').filter({ hasText: '1A' })).toContainText('Ama Mensah');
  });

  test('lists the teachers, and gives one a class from the panel', async () => {
    const { page } = owner;
    await open(page, `${base}/teaching/teachers`);
    const table = page.getByRole('table', { name: 'Teachers' }).filter({ visible: true });
    await expect(table).toContainText('Ama Mensah');
    await table.getByRole('row').filter({ hasText: 'Pat01 Zulu' }).first().click();
    const panel = page.getByRole('dialog', { name: 'Pat01 Zulu' }).filter({ visible: true });
    await page.getByRole('button', { name: 'Add a class: Pat01 Zulu' }).filter({ visible: true }).click();
    const form = page.getByRole('form', { name: 'Add a class' });
    await form.getByLabel('Class').selectOption({ label: '1A' });
    await Promise.all([page.waitForResponse((r) => r.url().includes('/teaching-assignments') && r.request().method() === 'POST'), form.getByRole('button', { name: 'Add', exact: true }).click()]);
    await expect(panel).toContainText('1A');
    // Leave things as found for the tests that count open assignments.
    await Promise.all([page.waitForResponse((r) => r.url().includes('/end') && r.request().method() === 'POST'), panel.getByRole('button', { name: 'End Pat01 Zulu 1A' }).click()]);
  });

  test('assigns teachers to a course from the panel listing its classes, and a second teacher to the same class', async () => {
    const { page } = owner;
    await open(page, `${base}/teaching/courses`);
    await expect(courses(page)).toContainText('Mathematics');
    let panel = await openCourse(page, 'Mathematics');
    await expect(panel).toContainText('1A');
    await add(page, 'Add a teacher: Mathematics in 1A', 'Ama Mensah');
    await add(page, 'Add a teacher: Mathematics in 1A', 'Pat01 Zulu');
    await expect(panel).toContainText('Ama Mensah');
    await expect(panel).toContainText('Pat01 Zulu');

    // The same assignment twice is refused, with the reason.
    await page.getByRole('button', { name: 'Add a teacher: Mathematics in 1A' }).filter({ visible: true }).click();
    await page.getByRole('form', { name: 'Add a teacher' }).getByLabel('Teacher').selectOption({ label: 'Ama Mensah' });
    await page.getByRole('form', { name: 'Add a teacher' }).getByRole('button', { name: 'Add', exact: true }).click();
    await expect(alertOf(page).filter({ hasText: /already holds Mathematics in 1A/ })).toBeVisible();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');

    panel = await openCourse(page, 'Science');
    await add(page, 'Add a teacher: Science in 1A', 'Ama Mensah');
    await page.keyboard.press('Escape');
    await expect(courses(page).getByRole('row').filter({ hasText: 'Mathematics' })).toContainText('Pat01 Zulu');
  });

  test('shows the teaching on the teacher\'s own profile', async () => {
    const { page } = owner;
    await openProfile(page, 'Ama Mensah');
    const list = page.getByRole('list', { name: 'Teaching assignments' }).filter({ visible: true });
    await expect(list.getByRole('listitem')).toHaveCount(3);
    await expect(list).toContainText('Mathematics in 1A');
    await expect(list).toContainText('Class teacher of 1A');
    await expect(list).toContainText('2026/2027');
  });

  test('ends an assignment, keeps it in the record, and shows it when ended ones are included', async () => {
    const { page } = owner;
    await open(page, `${base}/teaching/courses`);
    let panel = await openCourse(page, 'Mathematics');
    await panel.getByRole('button', { name: 'End Pat01 Zulu Mathematics in 1A' }).click();
    await expect(panel).not.toContainText('Pat01 Zulu');
    await expect(panel).toContainText('Ama Mensah');
    await page.keyboard.press('Escape');

    await page.getByLabel('Include ended').check();
    await page.waitForURL(/ended=1/);
    await page.waitForLoadState('networkidle');
    panel = await openCourse(page, 'Mathematics');
    await expect(panel).toContainText('Pat01 Zulu');
    await expect(panel.getByText('Ended', { exact: true })).toBeVisible();
  });

  test('reviews an earlier academic year as history that cannot be changed', async () => {
    const { page } = owner;
    const years = await (await page.request.get(`/api/schools/${schoolId}/academic-years`)).json();
    const current = years.years.find((y: { status: string }) => y.status === 'ACTIVE');
    await api(`/academic-years/${current.id}/complete`, {});
    await api('/academic-years', { name: '2027/2028', startDate: '2027-09-01', endDate: '2028-07-31' });

    await open(page, `${base}/teaching?year=${current.id}&ended=1`);
    await expect(page.getByText(/is completed\. Its teaching is history/)).toBeVisible();
    await expect(classes(page)).toContainText('Ama Mensah');
    await expect(page.getByRole('button', { name: /^Add a class teacher/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^End / })).toHaveCount(0);
  });
});

test.describe('leaving and archiving', () => {
  test('will not let someone with open teaching leave until it is ended with them, then keeps the record', async () => {
    const { page } = owner;
    // An open assignment in the new year is needed; make one for a teacher through the API.
    const newYear = (await (await page.request.get(`/api/schools/${schoolId}/academic-years`)).json()).years.find((y: { name: string }) => y.name === '2027/2028');
    await api(`/academic-years/${newYear.id}/activate`, {});
    const kind = (await (await page.request.get(`/api/schools/${schoolId}/structure`)).json()).kinds[0];
    const unit = await api('/structure/units', { kindId: kind.id, name: '2A', academicYearId: newYear.id });
    const subjects = (await (await page.request.get(`/api/schools/${schoolId}/subjects`)).json()).subjects;
    await api(`/subjects/${subjects[0].id}/offerings`, { unitIds: [unit.id] });
    const teacher = (await (await page.request.get(`/api/schools/${schoolId}/staff?search=Pat03`)).json()).items[0];
    await api('/teaching-assignments', { staffId: teacher.id, academicYearId: newYear.id, unitIds: [unit.id] });

    await open(page, `${base}/staff/${teacher.id}`);
    await field(page, 'Change status to').selectOption('LEFT');
    await field(page, 'Date left').fill('2027-07-31');
    await page.getByRole('button', { name: 'Change status' }).click();
    await expect(alertOf(page).filter({ hasText: /open teaching assignment/ })).toBeVisible();

    await page.getByLabel(/End the 1 open teaching assignment/).check();
    await page.getByRole('button', { name: 'Change status' }).click();
    await expect(page.getByText('Status changed.')).toBeVisible();
    await expect(page.getByText('Left', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Left 31 Jul 2027').or(page.getByText(/Left .*2027/))).toBeVisible();
    await expect(page.getByRole('list', { name: 'Teaching assignments' }).filter({ visible: true })).toContainText('Ended');

    // Hidden from the current directory, still there under its status, and in the history.
    await open(page, `${base}/staff?search=Pat03`);
    await expect(page.getByText('No staff match these filters.')).toBeVisible();
    await field(page, 'Status').selectOption('LEFT');
    await expect(personRow(page, 'Pat03 Zulu')).toBeVisible();
    await open(page, `${base}/staff/${teacher.id}`);
    await expect(page.getByRole('list', { name: 'History' }).filter({ visible: true })).toContainText('Pat03 Zulu');
  });

  test('archives a record and restores it', async () => {
    const { page } = owner;
    const person = (await (await page.request.get(`/api/schools/${schoolId}/staff?search=Pat05`)).json()).items[0];
    await open(page, `${base}/staff/${person.id}`);
    await field(page, 'Change status to').selectOption('ARCHIVED');
    await field(page, 'Reason (optional)').fill('Retired');
    await page.getByRole('button', { name: 'Change status' }).click();
    await expect(page.getByText('Status changed.')).toBeVisible();
    await expect(page.getByText('Archived', { exact: true }).first()).toBeVisible();
    await field(page, 'Change status to').selectOption('ACTIVE');
    await page.getByRole('button', { name: 'Change status' }).click();
    await expect(page.getByText('Status changed.')).toBeVisible();
    await expect(page.getByText('Active', { exact: true }).first()).toBeVisible();
  });
});

test.describe('reports and export', () => {
  test('summarises staff, departments and teaching', async () => {
    const { page } = owner;
    const years = (await (await page.request.get(`/api/schools/${schoolId}/academic-years`)).json()).years;
    const earlier = years.find((y: { name: string }) => y.name === '2026/2027');
    await open(page, `${base}/reports?year=${earlier.id}`);
    await expect(page.getByRole('heading', { name: 'Staff reports' })).toBeVisible();
    await expect(page.getByRole('table', { name: 'By status' }).filter({ visible: true })).toContainText('Left');
    await expect(page.getByRole('table', { name: 'Current staff by department' }).filter({ visible: true })).toContainText('Science');
    await expect(page.getByRole('table', { name: 'Teaching load' }).filter({ visible: true })).toContainText('Ama Mensah');
    await expect(page.getByText(/1 teacher\(s\) hold 3 open assignment\(s\)/)).toBeVisible();
    await expect(page.getByRole('list', { name: 'Staff changes' }).filter({ visible: true })).toContainText('created');
  });

  test('exports the filtered directory as CSV', async () => {
    const { page } = owner;
    await open(page, `${base}/staff?search=Mensah`);
    const href = await page.getByRole('link', { name: 'Export CSV' }).getAttribute('href');
    expect(href).toContain('search=Mensah');
    const response = await page.request.get(href!);
    expect(response.status()).toBe(200);
    expect(response.headers()['content-type']).toContain('text/csv');
    expect(response.headers()['content-disposition']).toContain('attachment');
    const text = await response.text();
    expect(text).toContain('Staff number,First name');
    expect(text).toContain('T-001');
    expect(text).toContain('Mensah');
    expect(text).not.toContain('Boateng');
  });
});

test.describe('access', () => {
  test('keeps staff pages from anonymous visitors, other schools\' people and platform staff', async ({ browser }) => {
    const anonymous = await browser.newContext();
    const visitor = await anonymous.newPage();
    for (const path of ['staff', 'departments', 'teaching', 'reports']) {
      await visitor.goto(`${base}/${path}`);
      await expect(visitor).toHaveURL(/\/login/);
    }
    expect((await visitor.request.get(`/api/schools/${schoolId}/staff`)).status()).toBe(401);
    await anonymous.close();

    const stranger = await newActor(browser);
    await signUp(stranger.page, 'Kofi Stranger', `stranger.${tag()}@browser-test.example`);
    await open(stranger.page, `${base}/staff`);
    await expect(stranger.page.getByText(/could not be found|404/i).first()).toBeVisible();
    await expect(stranger.page.getByRole('heading', { name: 'Staff', exact: true })).toHaveCount(0);
    expect((await stranger.page.request.get(`/api/schools/${schoolId}/staff`)).status()).toBe(404);
    expect((await stranger.page.request.get(`/api/schools/${schoolId}/staff/export`)).status()).toBe(404);
    await stranger.context.close();

    // Platform roles grant nothing inside a school.
    expect((await platform.page.request.get(`/api/schools/${schoolId}/staff`)).status()).toBe(404);
  });
});
