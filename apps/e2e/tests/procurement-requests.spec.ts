import { expect, type Locator, type Page, test } from '@playwright/test';
import pg from 'pg';
import { type Actor, approvedSchool, csrf, field, newActor, open, PASSWORD, tag, verifyEmail } from './support';

/** A staff member raises procurement requests, from draft to submission. */
test.describe.configure({ mode: 'serial' });

let owner: Actor;
let platform: Actor;
let staff: Actor;
let outsider: Actor;
let db: pg.Client;
let base = '';
let schoolId = '';
let categoryId = '';
const items: Record<string, string> = {};
const staffEmail = `staff.${tag()}@browser-test.example`;
const outsiderEmail = `approver.${tag()}@browser-test.example`;

async function api<T>(page: Page, method: string, path: string, data?: object) {
  const response = await page.request.fetch(`/api${base}${path}`, { method, data, headers: { 'X-CSRF-Token': await csrf(page), Origin: process.env.E2E_BASE_URL! } });
  expect(response.ok(), `${method} ${path}: ${await response.text()}`).toBe(true);
  return (await response.json()) as T;
}

async function invite(name: string, email: string, role: string, actor: Actor) {
  await open(owner.page, `${base}/members`);
  await field(owner.page, 'Full name').fill(name);
  await field(owner.page, 'Email address').fill(email);
  await field(owner.page, 'Role').selectOption({ label: role });
  await owner.page.getByRole('button', { name: 'Create invitation' }).click();
  const link = await owner.page.getByLabel('Invitation link').inputValue();
  await actor.page.goto(link);
  await field(actor.page, 'Choose a password (12 characters or more)').fill(PASSWORD);
  await field(actor.page, 'Confirm password').fill(PASSWORD);
  await actor.page.getByRole('button', { name: 'Create my account and join the school' }).click();
  await expect(actor.page.getByRole('button', { name: 'Account menu' })).toBeVisible();
  await verifyEmail(actor.page, email);
}

test.beforeAll(async ({ browser }) => {
  const made = await approvedSchool(browser);
  owner = made.registrant;
  platform = made.platform;
  base = made.base;
  staff = await newActor(browser);
  outsider = await newActor(browser);
  db = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL });
  await db.connect();
  const slug = base.split('/')[2];
  schoolId = (await db.query('SELECT id FROM schools WHERE slug = $1', [slug])).rows[0].id;

  await invite('Yaw Staff', staffEmail, 'Staff', staff);
  categoryId = (await api<{ id: string }>(owner.page, 'POST', '/procurement/categories', { name: 'Stationery' })).id;
  for (const [name, unit] of [['Chalk', 'box'], ['Markers', 'pack']]) {
    items[name] = (await api<{ id: string }>(owner.page, 'POST', '/procurement/items', { name, unit, categoryId })).id;
  }
});
test.afterAll(async () => {
  await db?.end();
  for (const actor of [owner, platform, staff, outsider]) await actor?.context.close();
});

const requests = () => `${base}/procurement/requests`;
const panel = (page: Page, name: string) => page.getByRole('dialog', { name });
const lineRow = (page: Page, item: string) => page.getByRole('table', { name: 'Items requested' }).filter({ visible: true }).getByRole('row').filter({ has: page.getByRole('rowheader', { name: item }) });
const shown = (locator: Locator) => locator.filter({ visible: true });

async function newDraft(page: Page, reason: string) {
  await open(page, requests());
  await page.getByRole('link', { name: 'New request' }).click();
  await field(page, 'Reason for the request').fill(reason);
  await page.getByRole('button', { name: 'Save draft and add items' }).click();
  await expect(shown(page.getByRole('heading', { level: 1, name: /^PR-\d{4}$/ }))).toBeVisible();
}

async function addCatalogueLine(page: Page, item: string, quantity: string, cost = '') {
  await page.getByRole('button', { name: 'Add item' }).click();
  const dialog = panel(page, 'Add an item');
  await dialog.getByLabel('Catalogue item').selectOption({ label: item });
  await dialog.getByLabel('Quantity').fill(quantity);
  if (cost) await dialog.getByLabel(/Estimated unit cost/).fill(cost);
  await dialog.getByRole('button', { name: 'Add to request' }).click();
  await expect(dialog).toBeHidden();
}

async function submit(page: Page) {
  await page.getByRole('button', { name: 'Submit for approval' }).click();
  await page.getByRole('button', { name: 'Submit request' }).click();
}

test('tells someone with no staff record why they cannot raise a request', async () => {
  const page = staff.page;
  await open(page, `${base}/procurement/requests`);
  await expect(page.getByRole('heading', { name: 'My requests' })).toBeVisible();
  await expect(shown(page.getByText('not linked to a staff record'))).toBeVisible();
  await expect(page.getByRole('link', { name: 'New request' })).toHaveCount(0);
  await expect(page.getByText('You have not made any requests yet.')).toBeVisible();

  await db.query(
    `INSERT INTO staff (id, school_id, user_id, first_name, last_name, updated_at)
     SELECT gen_random_uuid(), $1, id, 'Yaw', 'Staff', now() FROM users WHERE email = $2`,
    [schoolId, staffEmail],
  );
});

test('creates a draft and adds catalogue and free-text items with estimates', async () => {
  const page = staff.page;
  await open(page, requests());
  await page.getByRole('link', { name: 'New request' }).click();
  await page.getByRole('button', { name: 'Save draft and add items' }).click();
  await expect(page.getByText('Say why this is needed')).toBeVisible();

  await field(page, 'Reason for the request').fill('Supplies for the new term');
  await field(page, 'Priority').selectOption('HIGH');
  await field(page, 'Needed by (optional)').fill('2027-03-01');
  await page.getByRole('button', { name: 'Save draft and add items' }).click();
  await expect(shown(page.getByRole('heading', { level: 1, name: 'PR-0001' }))).toBeVisible();
  await expect(page.getByText('No items yet.')).toBeVisible();

  await addCatalogueLine(page, 'Chalk (box)', '3', '12.50');
  await page.getByRole('button', { name: 'Add item' }).click();
  const dialog = panel(page, 'Add an item');
  await dialog.getByLabel('Something not listed').check();
  await dialog.getByRole('button', { name: 'Add to request' }).click();
  await expect(dialog.getByText('Use a quantity like 10')).toBeVisible();
  await dialog.getByLabel('Item', { exact: true }).fill('Electric kettle');
  await dialog.getByLabel('Unit', { exact: true }).fill('each');
  await dialog.getByLabel('Quantity').fill('1');
  await dialog.getByRole('button', { name: 'Add to request' }).click();
  await expect(dialog).toBeHidden();

  await expect(lineRow(page, 'Chalk')).toContainText('GHS 37.50');
  await expect(lineRow(page, 'Electric kettle')).toContainText('Not in catalogue');
  await expect(shown(page.getByText('estimates given for 1 of 2 items'))).toBeVisible();
});

test('edits and removes lines and details of the draft', async () => {
  const page = staff.page;
  await lineRow(page, 'Electric kettle').getByRole('button', { name: 'Edit' }).click();
  let dialog = panel(page, 'Edit Electric kettle');
  await dialog.getByLabel('Quantity').fill('2');
  await dialog.getByLabel(/Estimated unit cost/).fill('100');
  await dialog.getByRole('button', { name: 'Save item' }).click();
  await expect(lineRow(page, 'Electric kettle')).toContainText('GHS 200.00');
  await expect(shown(page.getByText('GHS 237.50'))).toBeVisible();

  await addCatalogueLine(page, 'Markers (pack)', '1');
  // The next change names the request as it now is, so wait until the page shows it.
  await expect(lineRow(page, 'Markers')).toBeVisible();
  await page.getByRole('button', { name: 'Remove Electric kettle' }).click();
  await expect(lineRow(page, 'Electric kettle')).toHaveCount(0);

  await page.getByRole('button', { name: 'Edit details' }).click();
  dialog = panel(page, 'Edit request details');
  await dialog.getByLabel('Reason for the request').fill('Supplies for term two');
  await dialog.getByRole('button', { name: 'Save draft' }).click();
  await expect(dialog).toBeHidden();
  await expect(shown(page.getByText('Supplies for term two'))).toBeVisible();
});

test('keeps the draft when the school has no approval workflow yet', async () => {
  const page = staff.page;
  await submit(page);
  await expect(shown(page.getByText('has not set up an approval workflow yet'))).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(shown(page.getByText('Draft', { exact: true }))).toBeVisible();
});

test('will not submit an item that has since been made inactive', async () => {
  const version = (await db.query('INSERT INTO procurement_workflow_versions (id, school_id, version) VALUES (gen_random_uuid(), $1, 1) RETURNING id', [schoolId])).rows[0].id;
  await db.query("INSERT INTO procurement_workflow_levels (id, school_id, version_id, position, name) VALUES (gen_random_uuid(), $1, $2, 1, 'Head')", [schoolId, version]);
  await db.query('UPDATE procurement_workflow_versions SET is_active = true, activated_at = now() WHERE id = $1', [version]);
  await api(owner.page, 'PATCH', `/procurement/items/${items.Markers}`, { status: 'INACTIVE' });

  const page = staff.page;
  await page.reload();
  await page.waitForLoadState('networkidle');
  await expect(lineRow(page, 'Markers')).toContainText('no longer active');
  await submit(page);
  await expect(shown(page.getByText('No longer available in the catalogue: Markers'))).toBeVisible();
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Add item' }).click();
  await expect(panel(page, 'Add an item').getByLabel('Catalogue item').locator('option')).toHaveText(['Choose an item', 'Chalk (box)']);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Remove Markers' }).click();
  await expect(lineRow(page, 'Markers')).toHaveCount(0);
});

test('submits a valid request, which can then no longer be changed', async () => {
  const page = staff.page;
  await submit(page);
  await expect(shown(page.getByText('waiting at approval level 1 of 1'))).toBeVisible();
  for (const name of ['Add item', 'Edit details', 'Cancel request', 'Submit for approval', 'Edit', 'Remove Chalk']) {
    await expect(page.getByRole('button', { name, exact: true }).filter({ visible: true })).toHaveCount(0);
  }
  await open(page, requests());
  await expect(page.getByRole('row').filter({ hasText: 'PR-0001' }).filter({ visible: true })).toContainText('Awaiting approval');
});

test('cancels a draft, which stays on record', async () => {
  const page = staff.page;
  await newDraft(page, 'Changed our mind');
  await addCatalogueLine(page, 'Chalk (box)', '1');
  await page.getByRole('button', { name: 'Cancel request' }).click();
  await page.getByRole('button', { name: 'Yes, cancel it' }).click();
  await expect(shown(page.getByText('This request was cancelled.'))).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add item' })).toHaveCount(0);

  await open(page, `${requests()}?status=CANCELLED`);
  await expect(page.getByRole('row').filter({ hasText: 'PR-0002' }).filter({ visible: true })).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: 'PR-0001' })).toHaveCount(0);
});

test('keeps My requests from people who raise none', async () => {
  await invite('Esi Approver', outsiderEmail, 'Procurement approver', outsider);
  const page = outsider.page;
  await open(page, requests());
  await expect(shown(page.getByText('You do not have access to procurement requests'))).toBeVisible();
  await expect(page.getByRole('link', { name: 'My requests' })).toHaveCount(0);
  await open(page, `${requests()}/new`);
  await expect(shown(page.getByText('You do not have permission to raise procurement requests'))).toBeVisible();
});
