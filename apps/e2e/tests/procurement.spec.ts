import { expect, type Page, test } from '@playwright/test';
import { type Actor, alertOf, approvedSchool, field, newActor, open, PASSWORD, tag, verifyEmail } from './support';

/** A real one-pixel image: the browser has to be able to draw it. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

/** The supply catalogue: an administrator sets it up, and a teacher may only look. */
test.describe.configure({ mode: 'serial' });

let owner: Actor;
let platform: Actor;
let teacher: Actor;
let base = '';
const email = `teacher.${tag()}@browser-test.example`;

test.beforeAll(async ({ browser }) => {
  const made = await approvedSchool(browser);
  owner = made.registrant;
  platform = made.platform;
  base = made.base;
  teacher = await newActor(browser);
});
test.afterAll(async () => {
  for (const actor of [owner, platform, teacher]) await actor?.context.close();
});

const catalogue = () => `${base}/procurement/catalogue`;
const categories = () => `${base}/procurement/categories`;
const rowOf = (page: Page, name: string) => page.getByRole('row').filter({ has: page.getByText(name, { exact: true }) }).filter({ visible: true });

async function addCategory(page: Page, name: string) {
  await page.getByRole('button', { name: 'Add category' }).click();
  const panel = page.getByRole('dialog', { name: 'Add a category' });
  await panel.getByLabel('Category name').fill(name);
  await panel.getByRole('button', { name: 'Add category' }).click();
  await expect(panel).toBeHidden();
}

async function addItem(page: Page, name: string, category: string, unit: string, image = false) {
  await page.getByRole('button', { name: 'Add item' }).click();
  const panel = page.getByRole('dialog', { name: 'Add an item' });
  await panel.getByLabel('Item name').fill(name);
  await panel.getByLabel('Category').selectOption({ label: category });
  await panel.getByLabel('Unit of measurement').fill(unit);
  if (image) await panel.getByLabel('Image (optional)').setInputFiles({ name: 'item.png', mimeType: 'image/png', buffer: PNG });
  await panel.getByRole('button', { name: 'Add item' }).click();
  await expect(panel).toBeHidden();
}

test('starts empty, and asks for a category before any item', async () => {
  const page = owner.page;
  await open(page, `${base}/settings`);
  await page.getByRole('link', { name: 'Procurement', exact: true }).click();
  await page.getByRole('link', { name: 'Supply catalogue' }).click();
  await expect(page.getByRole('heading', { name: 'Supply catalogue' })).toBeVisible();
  await expect(page.getByText('No items in the catalogue yet.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add item' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Add an active category' }).click();
  await expect(page.getByText('No categories yet.')).toBeVisible();
});

test('manages categories and refuses a second one of the same name', async () => {
  const page = owner.page;
  await open(page, categories());
  await addCategory(page, 'Stationery');
  await addCategory(page, 'Sports');
  await addCategory(page, 'Spare');
  await expect(rowOf(page, 'Stationery')).toContainText('Active');

  await page.getByRole('button', { name: 'Add category' }).click();
  const panel = page.getByRole('dialog', { name: 'Add a category' });
  await panel.getByLabel('Category name').fill('STATIONERY');
  await panel.getByRole('button', { name: 'Add category' }).click();
  await expect(panel.locator('[role="alert"]')).toContainText('already exists');
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Rename Sports' }).click();
  await field(page, 'Category name').fill('Sports equipment');
  await page.getByRole('button', { name: 'Save name' }).click();
  await expect(rowOf(page, 'Sports equipment')).toBeVisible();

  await page.getByRole('button', { name: 'Delete Spare' }).click();
  await expect(rowOf(page, 'Spare')).toHaveCount(0);
});

test('adds items, with an image, and finds them by search and filter', async () => {
  const page = owner.page;
  await open(page, catalogue());
  await addItem(page, 'Exercise book', 'Stationery', 'pack of 10', true);
  await addItem(page, 'Football', 'Sports equipment', 'each');
  await expect(rowOf(page, 'Exercise book')).toContainText('pack of 10');
  // Drawn, not merely present.
  await expect.poll(() => rowOf(page, 'Exercise book').locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);

  const filters = page.getByRole('search', { name: 'Filter catalogue' }).or(page.getByRole('form', { name: 'Filter catalogue' })).filter({ visible: true });
  await filters.getByLabel('Search').fill('foot');
  await filters.getByLabel('Search').press('Enter');
  await expect(rowOf(page, 'Exercise book')).toHaveCount(0);
  await expect(rowOf(page, 'Football')).toBeVisible();

  await open(page, `${catalogue()}?search=nothing-like-this`);
  await expect(page.getByText('No items match these filters.')).toBeVisible();

  await open(page, catalogue());
  await filters.getByLabel('Category').selectOption({ label: 'Stationery' });
  await expect(rowOf(page, 'Football')).toHaveCount(0);
  await expect(rowOf(page, 'Exercise book')).toBeVisible();
});

test('edits an item, changes its image and deactivates it', async () => {
  const page = owner.page;
  await open(page, catalogue());
  await page.getByRole('link', { name: 'Exercise book' }).click();
  await expect(page.getByRole('heading', { name: 'Exercise book', level: 1 })).toBeVisible();
  await expect(page.getByRole('img', { name: 'Image of Exercise book' })).toBeVisible();

  await page.getByRole('button', { name: 'Edit' }).click();
  const panel = page.getByRole('dialog', { name: 'Edit Exercise book' });
  await panel.getByLabel('Item name').fill('Exercise book A4');
  await panel.getByLabel('Description (optional)').fill('Ruled, 80 pages');
  await panel.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('heading', { name: 'Exercise book A4', level: 1 })).toBeVisible();
  await expect(page.getByText('Ruled, 80 pages')).toBeVisible();

  await page.getByRole('button', { name: 'Remove image' }).click();
  await expect(page.getByText('No image.')).toBeVisible();
  await field(page, 'Upload image').setInputFiles({ name: 'again.png', mimeType: 'image/png', buffer: PNG });
  await expect(page.getByRole('button', { name: 'Remove image' })).toBeVisible();

  await page.getByRole('button', { name: 'Deactivate' }).click();
  await expect(page.getByRole('button', { name: 'Activate', exact: true })).toBeVisible();
  await open(page, `${catalogue()}?status=INACTIVE`);
  await expect(rowOf(page, 'Exercise book A4')).toContainText('Inactive');
  await expect(rowOf(page, 'Football')).toHaveCount(0);
  await page.getByRole('link', { name: 'Exercise book A4' }).click();
  await page.getByRole('button', { name: 'Activate', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Deactivate' })).toBeVisible();
});

test('says what deactivating a category does, and then offers it for nothing new', async () => {
  const page = owner.page;
  await open(page, categories());
  await page.getByRole('button', { name: 'Deactivate Stationery' }).click();
  await expect(page.getByText('stay in the catalogue as they are').filter({ visible: true })).toBeVisible();
  await page.getByRole('button', { name: 'Deactivate category' }).click();
  await expect(rowOf(page, 'Stationery')).toContainText('Inactive');

  await open(page, catalogue());
  await expect(rowOf(page, 'Exercise book A4')).toContainText('Category inactive');
  await page.getByRole('button', { name: 'Add item' }).click();
  const offered = page.getByRole('dialog', { name: 'Add an item' }).getByLabel('Category').locator('option');
  await expect(offered).toHaveText(['Choose a category', 'Sports equipment']);
});

test('lets a teacher look, but change nothing', async () => {
  const page = owner.page;
  await open(page, `${base}/members`);
  await field(page, 'Full name').fill('Kofi Teacher');
  await field(page, 'Email address').fill(email);
  await field(page, 'Role').selectOption({ label: 'Teacher' });
  await page.getByRole('button', { name: 'Create invitation' }).click();
  const link = await page.getByLabel('Invitation link').inputValue();

  const viewer = teacher.page;
  await viewer.goto(link);
  await field(viewer, 'Choose a password (12 characters or more)').fill(PASSWORD);
  await field(viewer, 'Confirm password').fill(PASSWORD);
  await viewer.getByRole('button', { name: 'Create my account and join the school' }).click();
  await expect(viewer.getByRole('button', { name: 'Account menu' })).toBeVisible();
  await verifyEmail(viewer, email);

  await open(viewer, catalogue());
  await expect(rowOf(viewer, 'Football')).toBeVisible();
  await expect(viewer.getByRole('button', { name: 'Add item' })).toHaveCount(0);
  await viewer.getByRole('link', { name: 'Football' }).click();
  await expect(viewer.getByRole('heading', { name: 'Football', level: 1 })).toBeVisible();
  for (const name of ['Edit', 'Deactivate', 'Delete', 'Remove image']) await expect(viewer.getByRole('button', { name, exact: true })).toHaveCount(0);
  await expect(viewer.getByLabel('Upload image')).toHaveCount(0);
  await open(viewer, categories());
  await expect(rowOf(viewer, 'Sports equipment')).toBeVisible();
  for (const name of ['Add category', 'Rename Sports equipment', 'Deactivate Sports equipment']) await expect(viewer.getByRole('button', { name })).toHaveCount(0);
});

test('hides procurement from someone without the permission', async () => {
  const page = owner.page;
  await open(page, `${base}/members`);
  const row = page.getByRole('list', { name: 'Members' }).filter({ visible: true }).getByRole('listitem').filter({ hasText: email });
  await row.getByRole('button', { name: 'Remove Kofi Teacher' }).click();
  await expect(row).toContainText('Access removed');
  await open(teacher.page, catalogue());
  await expect(teacher.page.getByRole('heading', { name: 'Supply catalogue' })).toHaveCount(0);
  await expect(teacher.page.getByRole('link', { name: 'Procurement', exact: true })).toHaveCount(0);
});

test('tells the person when the catalogue cannot be loaded or changed', async () => {
  const page = owner.page;
  await open(page, categories());
  await page.route('**/api/**/procurement/categories', (route) => route.abort());
  await page.getByRole('button', { name: 'Add category' }).click();
  const panel = page.getByRole('dialog', { name: 'Add a category' });
  await panel.getByLabel('Category name').fill('Never saved');
  await panel.getByRole('button', { name: 'Add category' }).click();
  await expect(alertOf(page).filter({ visible: true }).first()).toBeVisible();
  await page.unroute('**/api/**/procurement/categories');
});
