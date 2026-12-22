import { expect, test } from '@playwright/test';
import {
  type Actor,
  alertOf,
  approvedSchool,
  csrf,
  field,
  newActor,
  open,
  PNG,
  signInAsAdmin,
  signUp,
  tag,
} from './support';

/**
 * One school's administrator configuring it from the first visit to opening
 * it: settings, logo, academic years and periods, structure, subjects and the
 * checklist that ties them together.
 */
test.describe.configure({ mode: 'serial' });

let owner: Actor;
let platform: Actor;
let base = '';
let schoolName = '';
let schoolId = '';

test.beforeAll(async ({ browser }) => {
  const made = await approvedSchool(browser);
  owner = made.registrant;
  platform = made.platform;
  base = made.base;
  schoolName = made.school.name;
  schoolId = base.split('/').pop()!;
});
test.afterAll(async () => {
  await owner?.context.close();
  await platform?.context.close();
});

const checklist = (page: import('@playwright/test').Page) => page.getByRole('list', { name: 'Setup checklist' }).filter({ visible: true });
const item = (page: import('@playwright/test').Page, label: string) => checklist(page).getByRole('listitem').filter({ hasText: label });

test.describe('setup checklist', () => {
  test('starts with what is required, what is recommended, and what the platform handles', async () => {
    const { page } = owner;
    await open(page, `${base}?setup`);
    await expect(page.getByText('2 of 6 required steps done.')).toBeVisible();
    await expect(item(page, 'The primary administrator has taken up the school')).toContainText('Done');
    await expect(item(page, 'School profile confirmed')).toContainText('To do');
    await expect(item(page, 'An academic year is active or upcoming')).toContainText('To do');
    await expect(item(page, 'The academic structure is defined')).toContainText('To do');
    await expect(item(page, 'Subjects are set up')).toContainText('Recommended');
    await expect(page.getByRole('button', { name: 'Finish setup and open the school' })).toBeDisabled();
    await expect(page.getByText('Available when every required item above is done.')).toBeVisible();
  });

  test('has a section for each area, all inside the school, from the home page', async () => {
    const { page } = owner;
    await open(page, '/');
    await expect(page.getByText(schoolName).filter({ visible: true }).first()).toBeVisible();
    const nav = page.getByRole('navigation', { name: 'School' });
    await expect(nav.getByRole('link', { name: 'Management' })).toBeVisible();
    const menu = page.getByRole('button', { name: 'Account menu' });
    await menu.click();
    for (const name of ['Setup', 'Settings', 'My account']) await expect(page.getByRole('link', { name, exact: true })).toBeVisible();
    await menu.click();
    await nav.getByRole('link', { name: 'Management' }).click();
    const tabs = page.getByRole('navigation', { name: 'Management sections' });
    for (const name of ['Academic years', 'Structure', 'Subjects', 'Departments', 'People & access', 'History']) {
      await expect(tabs.getByRole('link', { name })).toBeVisible();
    }
    await tabs.getByRole('link', { name: 'Subjects' }).click();
    await expect(tabs.getByRole('link', { name: 'Subjects' })).toHaveAttribute('aria-current', 'page');
    await expect(nav.getByRole('link', { name: 'Management' })).toHaveAttribute('aria-current', 'page');
    await menu.click();
    await page.getByRole('link', { name: 'Settings', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'School settings' })).toBeVisible();
    await menu.click();
    await expect(page.getByRole('link', { name: 'Settings', exact: true })).toHaveAttribute('aria-current', 'page');
  });
});

test.describe('school settings', () => {
  test('shows platform-managed identity as read-only, with regional defaults from the registration', async () => {
    const { page } = owner;
    await open(page, `${base}/settings`);
    await expect(field(page, 'Registered name')).toHaveValue(schoolName);
    await expect(field(page, 'Registered name')).toBeDisabled();
    await expect(field(page, 'Status')).toBeDisabled();
    await expect(field(page, 'Time zone')).toHaveValue('Africa/Accra');
    await expect(field(page, 'Default currency')).toHaveValue('GHS');
    await expect(field(page, 'Date format')).toHaveValue('DD/MM/YYYY');
    await expect(field(page, 'Region')).not.toHaveValue('');
  });

  test('names the field when a value is invalid, and keeps what was typed', async () => {
    const { page } = owner;
    await field(page, 'Default currency').fill('CEDI');
    await field(page, 'Accent colour').fill('blue');
    await field(page, 'Time zone').fill('Mars/Olympus');
    await page.getByRole('button', { name: 'Save settings' }).click();
    await expect(page.getByText('Use a three-letter currency code, like GHS')).toBeVisible();
    await expect(page.getByText('Use a colour like #1a73e8')).toBeVisible();
    await expect(page.getByText('Choose a time zone from the list, like Africa/Accra')).toBeVisible();
    await expect(alertOf(page).filter({ hasText: 'Check the highlighted fields.' })).toBeVisible();
    await expect(field(page, 'Default currency')).toHaveValue('CEDI');
  });

  test('saves valid settings, which confirms the profile and ticks the checklist', async () => {
    const { page } = owner;
    await field(page, 'Default currency').fill('ghs');
    await field(page, 'Accent colour').fill('#1a73e8');
    await field(page, 'Time zone').fill('Africa/Accra');
    await field(page, 'Name used day to day').fill('Bright Academy');
    await field(page, 'Motto').fill('Light and truth');
    await page.getByRole('button', { name: 'Save settings' }).click();
    await expect(page.getByText('Settings saved.')).toBeVisible();
    await expect(field(page, 'Default currency')).toHaveValue('GHS');

    // The school's header now shows the short name and accent.
    await expect(page.getByText('Bright Academy', { exact: true }).first()).toBeVisible();
    await open(page, `${base}?setup`);
    await expect(item(page, 'School profile confirmed')).toContainText('Done');
  });

  test('says what is missing when something required is cleared', async () => {
    const { page } = owner;
    await open(page, `${base}/settings`);
    await field(page, 'Town or city').fill('');
    await page.getByRole('button', { name: 'Save settings' }).click();
    await expect(page.getByText('Needed before setup can be finished:')).toBeVisible();
    await expect(page.getByRole('listitem').filter({ hasText: /^Town$/ })).toBeVisible();
    await open(page, `${base}?setup`);
    await expect(item(page, 'School profile confirmed')).toContainText('Still needed: town');

    await open(page, `${base}/settings`);
    await field(page, 'Town or city').fill('Accra');
    await page.getByRole('button', { name: 'Save settings' }).click();
    await expect(page.getByText('Settings saved.')).toBeVisible();
    await expect(page.getByText('Needed before setup can be finished:')).toHaveCount(0);
  });

  test('uploads, shows, refuses bad files for, and removes the logo', async () => {
    const { page } = owner;
    await open(page, `${base}/settings`);
    await page.locator('#logo-file').setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: PNG });
    await expect(page.getByAltText('Current school logo')).toBeVisible();
    await expect(page.getByAltText('Bright Academy logo')).toBeVisible();

    // The logo is served by the API to members only.
    const served = await page.request.get(`/api/schools/${schoolId}/logo`);
    expect(served.status()).toBe(200);
    expect(Buffer.from(await served.body()).equals(PNG)).toBe(true);

    await page.locator('#logo-file').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('not an image') });
    await expect(alertOf(page).filter({ hasText: 'Choose a PNG or JPEG image.' })).toBeVisible();
    // An image in name only is refused by the server, whatever the browser says.
    await page.locator('#logo-file').setInputFiles({ name: 'fake.png', mimeType: 'image/png', buffer: Buffer.from('this is not a png') });
    await expect(alertOf(page).filter({ hasText: 'The file is not a valid PNG or JPEG image' })).toBeVisible();
    await expect(page.getByAltText('Current school logo')).toBeVisible();

    await page.getByRole('button', { name: 'Remove logo' }).click();
    await expect(page.getByText('No logo yet.')).toBeVisible();
    await expect(page.getByAltText('Bright Academy logo')).toHaveCount(0);
  });
});

test.describe('academic years and periods', () => {
  test('suggests the name from the dates, and refuses dates that make no sense', async () => {
    const { page } = owner;
    await open(page, `${base}/academic-years`);
    await expect(page.getByText('No academic years yet.')).toBeVisible();

    await field(page, 'Starts').fill('2026-09-01');
    await field(page, 'Ends').fill('2026-06-01');
    await expect(field(page, 'Name')).toHaveValue('2026');
    await page.getByRole('button', { name: 'Add academic year' }).click();
    await expect(page.getByText('The end date must be after the start date')).toBeVisible();

    await field(page, 'Ends').fill('2027-07-31');
    await expect(field(page, 'Name')).toHaveValue('2026/2027');
    await page.getByRole('button', { name: 'Add academic year' }).click();
    await expect(page.getByRole('list', { name: 'Academic years' }).getByRole('link', { name: '2026/2027' })).toBeVisible();
    await expect(page.getByText('Draft', { exact: true })).toBeVisible();
  });

  test('refuses an overlapping year and a repeated name, saying which year it clashes with', async () => {
    const { page } = owner;
    await page.getByRole('button', { name: 'Add academic year' }).click();
    await field(page, 'Starts').fill('2027-06-01');
    await field(page, 'Ends').fill('2028-05-31');
    await page.getByRole('button', { name: 'Add academic year' }).click();
    await expect(alertOf(page).filter({ hasText: /overlap 2026\/2027/ })).toBeVisible();

    await field(page, 'Starts').fill('2027-09-01');
    await field(page, 'Name').fill('2026/2027');
    await page.getByRole('button', { name: 'Add academic year' }).click();
    await expect(alertOf(page).filter({ hasText: 'already exists' })).toBeVisible();
    await page.getByRole('button', { name: 'Cancel' }).click();
  });

  test('adds periods inside the year, and refuses ones that overlap or fall outside it', async () => {
    const { page } = owner;
    await page.getByRole('link', { name: '2026/2027' }).click();
    await expect(page.getByRole('heading', { name: '2026/2027', level: 1 })).toBeVisible();
    const add = async (name: string, start: string, end: string) => {
      await field(page, 'Period name').fill(name);
      await field(page, 'Starts').last().fill(start);
      await field(page, 'Ends').last().fill(end);
      await page.getByRole('button', { name: 'Add period' }).click();
    };

    const periods = page.getByRole('list', { name: 'Periods' });
    await add('Term 1', '2026-09-01', '2026-12-15');
    await expect(periods.getByText('Term 1')).toBeVisible();
    await add('Term 2', '2027-01-05', '2027-04-02');
    await expect(periods.getByText('Term 2')).toBeVisible();
    await add('Term 3', '2027-04-20', '2027-07-31');
    await expect(periods.getByText('Term 3')).toBeVisible();
    await expect(page.getByRole('list', { name: 'Periods' }).getByRole('listitem')).toHaveCount(3);

    await add('Break', '2026-12-10', '2026-12-20');
    await expect(alertOf(page).filter({ hasText: /overlap Term 1/ })).toBeVisible();
    await add('Summer', '2027-08-05', '2027-09-30');
    await expect(page.getByText(/Must be on or before the end of 2026\/2027/)).toBeVisible();
    await add('term 1', '2027-05-01', '2027-05-02');
    await expect(alertOf(page).filter({ hasText: 'already has a period called "Term 1"' })).toBeVisible();
  });

  test('edits and removes a period', async () => {
    const { page } = owner;
    await page.getByRole('button', { name: 'Edit Term 3' }).click();
    await field(page, 'Period name').first().fill('Summer term');
    await page.getByRole('button', { name: 'Save period' }).click();
    await expect(page.getByRole('list', { name: 'Periods' }).getByText('Summer term')).toBeVisible();

    await page.getByRole('button', { name: 'Delete Summer term' }).click();
    await expect(page.getByRole('list', { name: 'Periods' }).getByRole('listitem')).toHaveCount(2);
  });

  test('cannot shrink the year past its periods, but can be renamed', async () => {
    const { page } = owner;
    await field(page, 'Starts').first().fill('2026-10-01');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(alertOf(page).filter({ hasText: /period\(s\) of this year would fall outside the new dates/ })).toBeVisible();
    await field(page, 'Starts').first().fill('2026-09-01');
    await field(page, 'Name', { exact: true }).first().fill('Academic year 2026/27');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('Saved.')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Academic year 2026/27', level: 1 })).toBeVisible();
  });

  test('activating the year moves it forward, and ticks the checklist', async () => {
    const { page } = owner;
    await page.getByRole('button', { name: 'Activate' }).click();
    await expect(page.getByText('Active', { exact: true }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Activate' })).toHaveCount(0);
    await open(page, `${base}?setup`);
    await expect(item(page, 'An academic year is active or upcoming')).toContainText('Done');
    await expect(item(page, 'Academic periods are set for the current year')).toContainText('Done');
  });

  test('allows only one active year, naming the one in the way', async () => {
    const { page } = owner;
    await open(page, `${base}/academic-years`);
    await page.getByRole('button', { name: 'Add academic year' }).click();
    await field(page, 'Starts').fill('2027-09-01');
    await field(page, 'Ends').fill('2028-07-31');
    await page.getByRole('button', { name: 'Add academic year' }).click();
    await page.getByRole('link', { name: '2027/2028' }).click();
    await page.getByRole('button', { name: 'Activate' }).click();
    await expect(alertOf(page).filter({ hasText: 'Academic year 2026/27 is still active' })).toBeVisible();
    await page.getByRole('button', { name: 'Mark as upcoming' }).click();
    await expect(page.getByText('Upcoming', { exact: true }).first()).toBeVisible();
    await page.getByRole('button', { name: 'Back to draft' }).click();
    await page.getByRole('button', { name: 'Delete' }).click();
    await expect(page.getByText('so it will be removed for good')).toBeVisible();
    await page.getByRole('button', { name: 'Yes, continue' }).click();
    await expect(page.getByRole('heading', { name: 'Academic years' })).toBeVisible();
    await expect(page.getByRole('link', { name: '2027/2028' })).toHaveCount(0);
  });
});

test.describe('academic structure', () => {
  test('lets the school name its own tiers, and mark classes as repeating each year', async () => {
    const { page } = owner;
    await open(page, `${base}/structure`);
    await expect(page.getByText('No tiers yet.')).toBeVisible();

    const addTier = async (name: string, plural = '', yearly = false) => {
      await page.getByRole('button', { name: 'Add tier', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Add a tier' });
      await dialog.getByLabel('Tier name').fill(name);
      if (plural) await dialog.getByLabel('Plural').fill(plural);
      await dialog.getByLabel('Repeat every year').setChecked(yearly);
      await dialog.getByRole('button', { name: 'Save tier' }).click();
      return dialog;
    };
    await addTier('Grade');
    await expect(page.getByRole('table', { name: 'Tiers' }).getByRole('cell', { name: 'Grade', exact: true })).toBeVisible();
    await addTier('Class', 'Classes', true);
    await expect(page.getByRole('heading', { name: 'Classes' })).toBeVisible();

    const dialog = await addTier('grade');
    await expect(dialog.getByRole('alert').filter({ hasText: 'A tier called "grade" already exists' })).toBeVisible();
    await dialog.getByRole('button', { name: 'Close' }).click();
  });

  test('adds grades and a class, each by its name alone', async () => {
    const { page } = owner;
    for (const name of ['Grade 1', 'Grade 2']) {
      await page.getByRole('button', { name: 'Add grade', exact: true }).click();
      await page.getByLabel('Grade name').fill(name);
      await page.getByRole('button', { name: 'Save grade' }).click();
      await expect(page.getByRole('table', { name: 'Grades' }).getByText(name, { exact: true })).toBeVisible();
    }
    await page.getByRole('button', { name: 'Add grade', exact: true }).click();
    await page.getByLabel('Grade name').fill('Grade 1');
    await page.getByRole('button', { name: 'Save grade' }).click();
    await expect(page.getByRole('dialog', { name: 'Add grade' }).getByRole('alert').filter({ hasText: '"Grade 1" already exists' })).toBeVisible();
    await page.getByRole('dialog', { name: 'Add grade' }).getByRole('button', { name: 'Close' }).click();

    await page.getByRole('button', { name: 'Add class', exact: true }).click();
    const form = page.getByRole('form', { name: 'New Class' });
    await form.getByLabel('Class name').fill('1/2 Combined');
    await expect(form.getByLabel('Code')).toHaveCount(0);
    await form.getByRole('button', { name: 'Save class' }).click();
    await expect(page.getByRole('table', { name: 'Classes' }).getByRole('cell', { name: '1/2 Combined', exact: true })).toBeVisible();
  });

  test('renames a class, and archives or restores a grade', async () => {
    const { page } = owner;
    await page.getByRole('button', { name: 'Edit 1/2 Combined' }).click();
    const edit = page.getByRole('form', { name: 'Edit 1/2 Combined' });
    await edit.getByLabel('Class name').fill('Year 1 and 2');
    await edit.getByRole('button', { name: 'Save class' }).click();
    await expect(page.getByRole('table', { name: 'Classes' }).getByRole('cell', { name: 'Year 1 and 2', exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'Archive Grade 1' }).click();
    await expect(page.getByRole('table', { name: 'Grades' }).getByText('Archived', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Restore Grade 1' }).click();
    await expect(page.getByRole('table', { name: 'Grades' }).getByText('Archived', { exact: true })).toHaveCount(0);
  });

  test('a new tier repeats each year unless told otherwise, and that can change until it has classes', async () => {
    const { page } = owner;
    await open(page, `${base}/structure`);
    await page.getByRole('button', { name: 'Add tier', exact: true }).click();
    const add = page.getByRole('dialog', { name: 'Add a tier' });
    await expect(add.getByLabel('Repeat every year')).toBeChecked();
    await add.getByLabel('Tier name').fill('Club');
    await add.getByRole('button', { name: 'Save tier' }).click();
    const row = page.getByRole('table', { name: 'Tiers' }).getByRole('row', { name: /^Club Clubs 0 Yes/ });
    await expect(row).toBeVisible();

    await page.getByRole('button', { name: 'Edit tier Club' }).click();
    const edit = page.getByRole('dialog', { name: 'Edit tier Club' });
    await edit.getByLabel('Repeat every year').uncheck();
    await edit.getByRole('button', { name: 'Save tier' }).click();
    await expect(page.getByRole('table', { name: 'Tiers' }).getByRole('row', { name: /^Club Clubs 0 No/ })).toBeVisible();

    await page.getByRole('button', { name: 'Edit tier Grade' }).click();
    await expect(page.getByRole('dialog', { name: 'Edit tier Grade' }).getByLabel('Repeat every year')).toBeDisabled();
    await page.getByRole('dialog', { name: 'Edit tier Grade' }).getByRole('button', { name: 'Close' }).click();
    await page.getByRole('button', { name: 'Delete tier Club' }).click();
    await expect(page.getByRole('cell', { name: 'Club', exact: true })).toHaveCount(0);
  });

  test('adds a run of numbered grades at once, skipping the ones that exist', async () => {
    const { page } = owner;
    await open(page, `${base}/structure`);
    await page.getByRole('button', { name: 'Add several grades' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add several grades' });
    await dialog.getByLabel('Name').fill('Level');
    await dialog.getByLabel('First number').fill('1');
    await dialog.getByLabel('Last number').fill('3');
    await expect(dialog.getByRole('list', { name: 'To add' }).getByRole('listitem')).toHaveText(['Level 1', 'Level 2', 'Level 3']);
    await dialog.getByRole('button', { name: 'Add 3 grades' }).click();
    const grades = page.getByRole('table', { name: 'Grades' });
    for (const name of ['Level 1', 'Level 2', 'Level 3']) await expect(grades.getByRole('cell', { name, exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'Add several grades' }).click();
    await dialog.getByLabel('Name').fill('Level');
    await dialog.getByLabel('Last number').fill('4');
    await dialog.getByLabel('Streams in each').selectOption({ label: 'None' });
    await expect(dialog.getByText('Preview: 1 to add, 3 already there')).toBeVisible();
    await dialog.getByRole('button', { name: 'Add 1 grade' }).click();
    await expect(grades.getByRole('cell', { name: 'Level 4', exact: true })).toBeVisible();
    // The tiers table counts what is in each tier.
    await expect(page.getByRole('table', { name: 'Tiers' }).getByRole('row', { name: /^Grade Grades 6 No/ })).toBeVisible();
  });

  test('ticks the structure on the checklist', async () => {
    const { page } = owner;
    await open(page, `${base}?setup`);
    await expect(item(page, 'The academic structure is defined')).toContainText('Done');
  });
});

test.describe('subjects', () => {
  const addSubject = async (page: import('@playwright/test').Page, name: string, code = '', category = '') => {
    await page.getByRole('button', { name: 'Add subject', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Add a subject' });
    await dialog.getByLabel('Subject name').fill(name);
    await dialog.getByLabel('Code (optional)').fill(code);
    if (category) await dialog.getByLabel('Category').selectOption({ label: category });
    await dialog.getByRole('button', { name: 'Save subject' }).click();
    return dialog;
  };

  test('creates categories and subjects, with unique names and codes', async () => {
    const { page } = owner;
    await open(page, `${base}/subjects`);
    await expect(page.getByText('No subjects yet.')).toBeVisible();

    await page.getByRole('button', { name: 'Add category', exact: true }).click();
    await page.getByLabel('New category').fill('Sciences');
    await page.getByRole('button', { name: 'Save category' }).click();
    await expect(page.getByRole('table', { name: 'Categories' }).getByRole('cell', { name: 'Sciences', exact: true })).toBeVisible();

    await addSubject(page, 'Mathematics', 'MATH', 'Sciences');
    const subjects = page.getByRole('table', { name: 'Subjects' });
    await expect(subjects.getByRole('cell', { name: 'Mathematics', exact: true })).toBeVisible();

    const dialog = await addSubject(page, 'Further Mathematics', 'math');
    await expect(dialog.getByRole('alert').filter({ hasText: 'The code "math" is already used by another subject' })).toBeVisible();
    await dialog.getByLabel('Subject name').fill('French');
    await dialog.getByLabel('Code (optional)').fill('');
    await dialog.getByRole('button', { name: 'Save subject' }).click();
    await expect(subjects.getByRole('cell', { name: 'French', exact: true })).toBeVisible();
  });

  test('offers a subject only where it is taught', async () => {
    const { page } = owner;
    await page.getByRole('button', { name: 'Where Mathematics is taught' }).click();
    const panel = page.getByRole('dialog', { name: 'Where Mathematics is taught' });
    await expect(panel.getByText('Nowhere yet.')).toBeVisible();
    await panel.getByLabel('Grade 1').check();
    await panel.getByLabel('Grade 2').check();
    await panel.getByRole('button', { name: 'Offer here' }).click();
    const places = panel.getByRole('list', { name: 'Where Mathematics is taught' });
    await expect(places.getByRole('listitem')).toHaveCount(2);

    await panel.getByRole('button', { name: 'Stop teaching Mathematics in Grade 2' }).click();
    await expect(places.getByRole('listitem')).toHaveCount(1);
    await panel.getByRole('button', { name: 'Make elective' }).click();
    await expect(places.getByText('Elective')).toBeVisible();
    await panel.getByRole('button', { name: 'Close' }).click();

    // The table says how many places it is taught in, and which are compulsory.
    await expect(page.getByRole('row', { name: /^Mathematics/ })).toContainText('1 place1 elective');

    // French is not taught anywhere, and the list says so.
    await expect(page.getByText('Not offered anywhere yet')).toBeVisible();
  });

  test('keeps a subject that is in use, making it inactive instead of deleting it', async () => {
    const { page } = owner;
    await page.getByRole('button', { name: 'Edit Mathematics' }).click();
    const edit = page.getByRole('dialog', { name: 'Edit Mathematics' });
    await edit.getByRole('button', { name: 'Delete' }).click();
    await expect(edit.getByRole('alert').filter({ hasText: 'is offered in 1 place(s). Make it inactive instead' })).toBeVisible();
    await edit.getByRole('button', { name: 'Make inactive' }).click();
    await expect(page.getByRole('table', { name: 'Subjects' }).getByText('Inactive', { exact: true })).toBeVisible();
  });

  test('is a recommended checklist item, and does not hold up opening the school', async () => {
    const { page } = owner;
    await open(page, `${base}?setup`);
    await expect(item(page, 'Subjects are set up')).toContainText('Done');
    await expect(page.getByText('Everything required is done. The school can be opened.')).toBeVisible();
  });
});

test.describe('opening the school', () => {
  test('the administrator opens the school themselves once required setup is done', async () => {
    const { page } = owner;
    await open(page, `${base}?setup`);
    await page.getByRole('button', { name: 'Finish setup and open the school' }).click();
    await expect(page.getByText('The school is operational.', { exact: true })).toBeVisible();
    // Setup is finished, so the school's home is now its dashboard; the account menu still opens the checklist.
    await open(page, base);
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByText('Operational', { exact: true }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Finish setup and open the school' })).toHaveCount(0);

    await platform.page.goto('/platform/schools');
    await expect(platform.page.getByRole('heading', { name: 'Registrations', level: 1 })).toBeVisible();
  });

  test('an operational school can still be configured', async () => {
    const { page } = owner;
    await open(page, `${base}/subjects`);
    await page.getByRole('button', { name: 'Add subject', exact: true }).click();
    await page.getByLabel('Subject name').fill('Science');
    await page.getByRole('button', { name: 'Save subject' }).click();
    await expect(page.getByRole('table', { name: 'Subjects' }).getByRole('cell', { name: 'Science', exact: true })).toBeVisible();
  });

  test('completing a year keeps it as history', async () => {
    const { page } = owner;
    await open(page, `${base}/academic-years`);
    await page.getByRole('link', { name: 'Academic year 2026/27' }).click();
    await page.getByRole('button', { name: 'Complete year' }).click();
    await expect(page.getByText('Completing the year keeps it as history')).toBeVisible();
    await page.getByRole('button', { name: 'Yes, continue' }).click();
    await expect(page.getByText('Completed', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('is kept as it was')).toBeVisible();

    await expect(field(page, 'Name', { exact: true }).first()).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Save changes' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Add period' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Delete Term 1' })).toHaveCount(0);

    // The server refuses too, whatever the screen offers.
    const periods = await (await page.request.get(`/api${base}/academic-years`)).json();
    const year = periods.years[0];
    const edit = await page.request.patch(`/api${base}/academic-years/${year.id}`, {
      data: { name: 'Tampered' },
      headers: { 'X-CSRF-Token': await csrf(page), Origin: process.env.E2E_BASE_URL! },
    });
    expect(edit.status()).toBe(409);
    expect((await edit.json()).code).toBe('ACADEMIC_YEAR_LOCKED');

    await page.getByRole('button', { name: 'Archive' }).click();
    await page.getByRole('button', { name: 'Yes, continue' }).click();
    await expect(page.getByText('Archived', { exact: true }).first()).toBeVisible();
    await page.getByRole('button', { name: 'Restore' }).click();
    await expect(page.getByText('Completed', { exact: true }).first()).toBeVisible();
  });

  test('completed years keep their class groups as history', async () => {
    const { page } = owner;
    await open(page, `${base}/structure`);
    await expect(page.getByText('Classes', { exact: true }).first()).toBeVisible();
    await expect(page.getByText(/is completed, so nothing can be added/)).toBeVisible();
  });
});

test.describe('history', () => {
  test('shows who changed what, newest first', async () => {
    const { page } = owner;
    await open(page, `${base}/history`);
    const changes = page.getByRole('list', { name: 'Changes' }).filter({ visible: true });
    await expect(changes.getByText('Academic year Academic year 2026/27 restored')).toBeVisible();
    await expect(changes.getByText('School settings logo removed')).toBeVisible();
    await expect(changes.getByText('Subject Mathematics subject deactivated')).toBeVisible();
    await expect(changes.getByText('School moved from setup in progress to operational')).toBeVisible();
    await expect(changes.getByText('Efua Proprietor').first()).toBeVisible();
  });
});

test.describe('access', () => {
  test('anonymous visitors are sent to sign in, and the API refuses them', async ({ browser }) => {
    const anon = await newActor(browser);
    for (const path of ['', '/settings', '/academic-years', '/structure', '/subjects', '/history']) {
      await anon.page.goto(`${base}${path}`);
      await expect(anon.page).toHaveURL(/\/login/);
    }
    for (const path of ['settings', 'academic-years', 'structure', 'subjects', 'configuration-history', 'logo']) {
      expect((await anon.page.request.get(`/api${base}/${path}`)).status()).toBe(401);
    }
    await anon.context.close();
  });

  test('another school\'s people, and the platform team, cannot see or change this school', async ({ browser }) => {
    const stranger = await newActor(browser);
    await signUp(stranger.page, 'Kofi Stranger', `stranger.${tag()}@browser-test.example`);
    await open(stranger.page, `${base}?setup`);
    await expect(stranger.page.getByText(/could not be found|404/i).first()).toBeVisible();
    await open(stranger.page, `${base}/settings`);
    await expect(stranger.page.getByText(/could not be found|404/i).first()).toBeVisible();
    const headers = { 'X-CSRF-Token': await csrf(stranger.page), Origin: process.env.E2E_BASE_URL! };
    expect((await stranger.page.request.get(`/api${base}/settings`)).status()).toBe(404);
    expect((await stranger.page.request.patch(`/api${base}/settings`, { data: { motto: 'Mine now' }, headers })).status()).toBe(404);
    expect((await stranger.page.request.post(`/api${base}/subjects`, { data: { name: 'Hijack' }, headers })).status()).toBe(404);
    await stranger.context.close();

    // Platform roles are not school roles.
    const staff = await newActor(browser);
    await signInAsAdmin(staff.page);
    await open(staff.page, `${base}/settings`);
    await expect(staff.page.getByText(/could not be found|404/i).first()).toBeVisible();
    expect((await staff.page.request.get(`/api${base}/academic-years`)).status()).toBe(404);
    await staff.context.close();
  });
});
