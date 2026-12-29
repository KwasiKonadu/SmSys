import { expect, type Locator, type Page, test } from '@playwright/test';
import pg from 'pg';
import { type Actor, approvedSchool, csrf, field, newActor, open, PASSWORD, tag, verifyEmail } from './support';

/** Following requests: the lists, what happened to each, and the messages that lead back to them. */
test.describe.configure({ mode: 'serial' });

let owner: Actor;
let platform: Actor;
let staff: Actor;
let approver: Actor;
let reader: Actor;
let base = '';
const staffEmail = `staff.${tag()}@browser-test.example`;
const approverEmail = `approver.${tag()}@browser-test.example`;
const readerEmail = `reader.${tag()}@browser-test.example`;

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
  reader = await newActor(browser);
  await invite('Yaw Staff', staffEmail, 'Staff', staff);
  await invite('Esi Approver', approverEmail, 'Procurement approver', approver);
  await invite('Kojo Reader', readerEmail, 'Procurement approver', reader);
  await sql(
    `INSERT INTO staff (id, school_id, user_id, first_name, last_name, updated_at)
     SELECT gen_random_uuid(), s.id, u.id, 'Yaw', 'Staff', now() FROM users u, schools s WHERE u.email = $1 AND s.slug = $2`,
    [staffEmail, base.split('/')[2]],
  );
  // No standard role only reads every request.
  await sql(
    `WITH member AS (SELECT m.id, m.school_id FROM school_memberships m JOIN users u ON u.id = m.user_id WHERE u.email = $1),
     role AS (INSERT INTO school_roles (id, school_id, key, name, updated_at) SELECT gen_random_uuid(), school_id, 'reader', 'Reader', now() FROM member RETURNING id, school_id),
     granted AS (INSERT INTO school_role_permissions (school_id, school_role_id, permission)
       SELECT school_id, id, p FROM role, unnest(ARRAY['school.profile.read', 'school.procurement.requests.read']) p)
     UPDATE school_role_assignments a SET school_role_id = role.id FROM role, member WHERE a.membership_id = member.id`,
    [readerEmail],
  );
  const draft = await api<{ draft: { id: string } }>(owner.page, 'PUT', '/procurement/approval-workflow/draft', { levels: [{ name: 'Bursar' }, { name: 'Head of school' }], basedOn: null });
  await api(owner.page, 'POST', '/procurement/approval-workflow/draft/activate', { versionId: draft.draft.id });
  await send(await drafted('Science week', 'Microscope', 'URGENT'));
  await send(await drafted('Games', 'Football'));
  await drafted('Office', 'Stapler');
});
test.afterAll(async () => {
  for (const actor of [owner, platform, staff, approver, reader]) await actor?.context.close();
});

const mine = () => `${base}/procurement/requests`;
const all = () => `${base}/procurement/all`;
const shown = (locator: Locator) => locator.filter({ visible: true });
const rows = (page: Page) => shown(page.getByRole('row').filter({ hasText: /PR-\d{4}/ }));
const rowOf = (page: Page, reference: string) => shown(page.getByRole('row').filter({ hasText: reference }));
const history = (page: Page) => shown(page.getByRole('list', { name: 'Request history' }));
const progress = (page: Page) => shown(page.getByRole('list', { name: 'Approval levels' }));
const search = async (page: Page, text: string) => {
  const box = shown(page.getByLabel('Search', { exact: true }));
  await box.fill(text);
  await box.press('Enter');
};

test('lets the requester search, filter and order their requests', async () => {
  const page = staff.page;
  await open(page, mine());
  await expect(rows(page)).toHaveCount(3);
  await search(page, 'microscope');
  await expect(rows(page)).toHaveCount(1);
  await expect(rowOf(page, 'PR-0001')).toContainText('Bursar (1 of 2)');

  await open(page, mine());
  await shown(page.getByLabel('Status')).selectOption({ label: 'Draft' });
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toContainText('PR-0003');

  await open(page, mine());
  await shown(page.getByLabel('Priority')).selectOption({ label: 'Urgent' });
  await expect(rows(page)).toHaveCount(1);

  await open(page, mine());
  await shown(page.getByLabel('Sort by')).selectOption({ label: 'Oldest first' });
  await expect(rows(page).first()).toContainText('PR-0001');
});

test('opens a request from its notification and marks it read', async () => {
  const page = approver.page;
  // Messages are made in the background.
  await expect(async () => {
    await open(page, '/notifications?topic=procurement');
    await expect(shown(page.getByRole('list', { name: 'Notifications' })).getByRole('listitem')).toHaveCount(2, { timeout: 2000 });
  }).toPass({ timeout: 30_000 });
  const item = shown(page.getByRole('listitem').filter({ hasText: 'PR-0001 is waiting for approval' }));
  await expect(item).toContainText('Yaw Staff has asked for Microscope (2 each)');
  await item.getByRole('button', { name: 'Mark as read' }).click();
  await expect(item.getByRole('button', { name: 'Mark as read' })).toHaveCount(0);
  await item.getByRole('link', { name: /Open request/ }).click();
  await expect(shown(page.getByRole('heading', { level: 1, name: 'PR-0001' }))).toBeVisible();
  await expect(shown(page.getByRole('button', { name: 'Approve', exact: true }))).toBeVisible();
});

test('shows approval progress and the history of a rejection', async () => {
  const page = approver.page;
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await page.getByLabel('Comment (optional)').fill('Within budget');
  await page.getByRole('button', { name: 'Confirm approval' }).click();
  // The page must show the next level before anything is decided on it.
  await expect(shown(page.getByText('Waiting at approval level 2 of 2: Head of school.'))).toBeVisible();
  await page.getByRole('button', { name: 'Reject', exact: true }).click();
  await page.getByLabel('Reason for rejecting').fill('Buy next term');
  await page.getByRole('button', { name: 'Confirm rejection' }).click();
  await expect(shown(page.getByText('Rejected: Buy next term'))).toBeVisible();
  const entries = history(page).getByRole('listitem');
  await expect(entries).toHaveText([/Started the request/, /Added Microscope/, /Submitted for approval under workflow version 1/, /Approved at level 1: Bursar by Esi Approver.*Comment: Within budget/, /Rejected at level 2: Head of school.*Reason: Buy next term/]);

  await open(staff.page, mine());
  await staff.page.getByRole('link', { name: 'PR-0001' }).click();
  await expect(history(staff.page)).toContainText('Reason: Buy next term');
  await open(staff.page, '/notifications?topic=procurement');
  await expect(async () => {
    await staff.page.reload();
    await expect(shown(staff.page.getByRole('listitem').filter({ hasText: 'PR-0001 was rejected' }))).toContainText('Reason: Buy next term', { timeout: 2000 });
  }).toPass({ timeout: 30_000 });
});

test('lists every request for those who may see them, with no way to change another’s draft', async () => {
  const page = reader.page;
  await open(page, all());
  await expect(rows(page)).toHaveCount(3);
  await expect(page.getByRole('link', { name: 'Approvals' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'My requests' })).toHaveCount(0);
  await search(page, 'yaw staff');
  await expect(page).toHaveURL(/search=yaw/);
  await shown(page.getByLabel('Status')).selectOption({ label: 'Rejected' });
  await expect(rows(page)).toHaveCount(1);
  await open(page, `${all()}?status=DRAFT`);
  await page.getByRole('link', { name: 'PR-0003' }).click();
  await expect(shown(page.getByRole('heading', { level: 1, name: 'PR-0003' }))).toBeVisible();
  await expect(history(page)).toContainText('Added Stapler');
  for (const name of ['Add item', 'Edit details', 'Edit', 'Cancel request', 'Submit for approval', 'Approve', 'Reject']) await expect(shown(page.getByRole('button', { name, exact: true }))).toHaveCount(0);
  await expect(shown(page.getByRole('heading', { name: 'Notifications sent' }))).toHaveCount(0);
  // Readers are not asked to decide anything, so nothing is sent to them.
  await open(page, '/notifications?topic=procurement');
  await expect(shown(page.getByText('No notifications to show.'))).toBeVisible();

  await open(staff.page, mine());
  await expect(staff.page.getByRole('link', { name: 'All requests' })).toHaveCount(0);
  await open(staff.page, all());
  await expect(shown(staff.page.getByText('You do not have access to the school\'s procurement requests.'))).toBeVisible();
});

test('marks a stuck request as blocked and keeps the history of its cancellation', async () => {
  await sql(`DELETE FROM school_role_permissions p USING schools s WHERE p.school_id = s.id AND s.slug = $1 AND p.permission = 'school.procurement.requests.approve'`, [base.split('/')[2]]);
  const page = staff.page;
  await open(page, `${mine()}?status=BLOCKED`);
  await expect(rows(page)).toHaveCount(1);
  await expect(rowOf(page, 'PR-0002')).toContainText('Blocked');
  await page.getByRole('link', { name: 'PR-0002' }).click();
  await page.getByRole('button', { name: 'Cancel request' }).click();
  await page.getByLabel('Reason for cancelling (optional)').fill('Nobody can approve it');
  await page.getByRole('button', { name: 'Yes, cancel it' }).click();
  await expect(shown(page.getByText('This request was cancelled.'))).toContainText('Reason: Nobody can approve it');
  await expect(history(page)).toContainText('Cancelled the submitted request');
  await expect(progress(page)).toContainText('Cancelled before a decision');
  await expect(progress(page)).toContainText('Not reached');

  // Administrators can see what was sent.
  await open(owner.page, all());
  await owner.page.getByRole('link', { name: 'PR-0002' }).click();
  await expect(shown(owner.page.getByRole('table', { name: 'Notifications sent' }))).toContainText('Procurement request awaiting approval');
});
