import { expect, type Locator, type Page, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { type Actor, approvedSchool, csrf, field, newActor, open, PASSWORD, tag, verifyEmail } from './support';

/** The procurement overview, its reports and their files. */
test.describe.configure({ mode: 'serial' });

let owner: Actor;
let platform: Actor;
let staff: Actor;
let approver: Actor;
let base = '';
const staffEmail = `staff.${tag()}@browser-test.example`;
const approverEmail = `approver.${tag()}@browser-test.example`;

async function sql(text: string, values: string[]) {
  const db = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL });
  await db.connect();
  await db.query(text, values).finally(() => db.end());
}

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

type Draft = { id: string; updatedAt: string };
async function drafted(reason: string, item: string, priority = 'NORMAL') {
  const made = await api<Draft>(staff.page, 'POST', '/procurement/requests', { reason, priority });
  return api<Draft>(staff.page, 'POST', `/procurement/requests/${made.id}/lines`, { description: item, unit: 'each', quantity: '2', estimatedUnitCost: '100', expectedUpdatedAt: made.updatedAt });
}
const send = (draft: Draft) => api<Draft>(staff.page, 'POST', `/procurement/requests/${draft.id}/submit`, { expectedUpdatedAt: draft.updatedAt });

test.beforeAll(async ({ browser }) => {
  const made = await approvedSchool(browser);
  owner = made.registrant;
  platform = made.platform;
  base = made.base;
  staff = await newActor(browser);
  approver = await newActor(browser);
  await invite('Yaw Staff', staffEmail, 'Staff', staff);
  await invite('Esi Approver', approverEmail, 'Procurement approver', approver);
  await sql(
    `INSERT INTO staff (id, school_id, user_id, first_name, last_name, updated_at)
     SELECT gen_random_uuid(), s.id, u.id, 'Yaw', 'Staff', now() FROM users u, schools s WHERE u.email = $1 AND s.slug = $2`,
    [staffEmail, base.split('/')[2]],
  );
});
test.afterAll(async () => {
  for (const actor of [owner, platform, staff, approver]) await actor?.context.close();
});

const dashboard = (query = '') => `${base}/procurement/dashboard${query}`;
const shown = (locator: Locator) => locator.filter({ visible: true });
const main = (page: Page) => shown(page.getByRole('main'));
/** A headline figure that leads to the requests behind it, named by its value and label. */
const card = (page: Page, name: string) => shown(page.getByRole('link', { name, exact: true }));
const results = (page: Page, name: string) => shown(page.getByRole('table', { name }));
const bodyRows = (table: Locator) => table.locator('tbody tr');

test('says so when there is nothing to show yet', async () => {
  await open(owner.page, dashboard());
  await expect(shown(owner.page.getByText('No requests have been made yet.'))).toBeVisible();
  await expect(shown(owner.page.getByText('Nothing is waiting for approval.'))).toBeVisible();
  await open(owner.page, `${base}/reporting/procurement-requests`);
  await expect(shown(owner.page.getByText('Nothing matches.'))).toBeVisible();
});

test('summarises requests and estimates, and leads from a figure to the requests behind it', async () => {
  const draft = await api<{ draft: { id: string } }>(owner.page, 'PUT', '/procurement/approval-workflow/draft', { levels: [{ name: 'Bursar' }], basedOn: null });
  await api(owner.page, 'POST', '/procurement/approval-workflow/draft/activate', { versionId: draft.draft.id });
  const approved = await send(await drafted('Science week', 'Microscope', 'URGENT'));
  await api(approver.page, 'POST', `/procurement/requests/${approved.id}/approve`, { level: 1 });
  await send(await drafted('Games', 'Football'));
  // Enough drafts to need a second page of the report.
  for (let n = 1; n <= 49; n++) await api(staff.page, 'POST', '/procurement/requests', { reason: `Stationery ${n}`, priority: 'NORMAL' });

  const page = approver.page;
  await open(page, `${base}/procurement/approvals`);
  await shown(page.getByRole('navigation', { name: 'Procurement sections' }).getByRole('link', { name: 'Overview' })).click();
  await expect(shown(page.getByRole('heading', { level: 1, name: 'Procurement dashboard' }))).toBeVisible();
  await expect(card(page, '51 All requests')).toBeVisible();
  await expect(card(page, '1 Awaiting approval')).toBeVisible();
  await expect(card(page, '1 Fully approved')).toBeVisible();
  await expect(card(page, '1 Awaiting your decision')).toBeVisible();
  await expect(main(page)).toContainText('Estimated: all submitted');
  await expect(main(page)).toContainText('400.00');
  await expect(main(page)).toContainText('They are not purchases or money spent.');
  await expect(shown(page.getByRole('list', { name: 'Status distribution' }))).toContainText('Draft');
  await expect(shown(page.getByRole('table', { name: 'Approval performance by level' }))).toContainText('1. Bursar');
  await expect(shown(page.locator('figure .recharts-surface')).first()).toBeVisible();

  await card(page, '1 Fully approved').click();
  await expect(shown(page.getByRole('heading', { level: 1, name: 'Procurement request summary' }))).toBeVisible();
  const table = results(page, 'Procurement request summary');
  await expect(bodyRows(table)).toHaveCount(1);
  await expect(table).toContainText('PR-0001');
  await table.getByRole('link', { name: 'PR-0001' }).click();
  await expect(shown(page.getByRole('heading', { level: 1, name: 'PR-0001' }))).toBeVisible();
});

test('filters the dashboard, and the reports opened from it keep the filter', async () => {
  const page = owner.page;
  await open(page, dashboard());
  await shown(page.getByLabel('Priority')).selectOption({ label: 'Urgent' });
  await expect(card(page, '1 All requests')).toBeVisible();
  await shown(page.getByRole('list', { name: 'Procurement reports' }).getByRole('link', { name: 'Estimated value' })).click();
  const table = results(page, 'Estimated procurement value');
  await expect(table).toContainText('Urgent');
  await expect(table).not.toContainText('Normal');
});

test('searches, sorts, pages and moves between reports', async () => {
  const page = owner.page;
  await open(page, `${base}/reporting`);
  await shown(page.getByRole('list', { name: 'Procurement reports' }).getByRole('link', { name: 'Procurement request summary' })).click();
  const table = results(page, 'Procurement request summary');
  await expect(bodyRows(table)).toHaveCount(50);
  await expect(main(page)).toContainText('51 row(s)');
  await shown(page.getByRole('link', { name: /Next/ })).click();
  await expect(bodyRows(table)).toHaveCount(1);

  const box = shown(page.getByLabel('Search', { exact: true }));
  await box.fill('football');
  await box.press('Enter');
  await expect(bodyRows(table)).toHaveCount(1);
  await expect(table).toContainText('PR-0002');
  await box.fill('no such thing');
  await box.press('Enter');
  await expect(shown(page.getByText('Nothing matches.'))).toBeVisible();

  await open(page, `${base}/reporting/procurement-requests`);
  await table.getByRole('link', { name: /^Reference/ }).click();
  await expect(bodyRows(table).first()).toContainText('PR-0001');

  for (const [key, name] of [['procurement-status', 'Procurement request status'], ['procurement-pending', 'Pending procurement approvals'], ['procurement-approvals', 'Procurement approval performance'], ['procurement-requesters', 'Procurement requester activity']]) {
    await open(page, `${base}/reporting/${key}`);
    await expect(results(page, name)).toBeVisible();
  }
});

test('exports the filtered report as a file', async () => {
  const page = owner.page;
  await open(page, `${base}/reporting/procurement-requests?requestStatus=EVER_SUBMITTED&sort=reference&direction=asc`);
  await shown(page.getByRole('button', { name: 'Export CSV' })).click();
  const link = shown(page.getByRole('table', { name: 'Your report files' })).getByRole('link', { name: 'Download' }).first();
  await expect(link).toBeVisible({ timeout: 30_000 });
  const [file] = await Promise.all([page.waitForEvent('download'), link.click()]);
  const lines = (await readFile((await file.path())!, 'utf8')).replace('\uFEFF', '').trim().split('\r\n');
  expect(lines[0]).toContain('School,Reference,Requester');
  expect(lines).toHaveLength(3);
  expect(lines[1]).toContain('PR-0001,Yaw Staff');
  expect(lines[1]).toContain('200.00');
});

test('shows a requester their own figures only', async () => {
  const page = staff.page;
  await open(page, dashboard());
  await expect(shown(page.getByText('Your own requests only.'))).toBeVisible();
  await expect(card(page, '51 All requests')).toBeVisible();
  await expect(shown(page.getByLabel('Requester'))).toHaveCount(0);
  await expect(shown(page.getByRole('list', { name: 'Procurement reports' }))).toHaveCount(0);
  await card(page, '1 Fully approved').click();
  await expect(shown(page.getByRole('heading', { level: 1, name: 'My requests' }))).toBeVisible();
  await open(page, `${base}/reporting/procurement-requests`);
  await expect(shown(page.getByText('You do not have access to this report.'))).toBeVisible();
});

test('says so when the filters in the address cannot be applied', async () => {
  const page = owner.page;
  await open(page, dashboard('?departmentId=00000000-0000-7000-8000-000000000000'));
  await expect(shown(page.getByText('These filters could not be applied.'))).toBeVisible();
  await shown(page.getByRole('link', { name: 'Clear them' })).click();
  await expect(card(page, '51 All requests')).toBeVisible();
});
