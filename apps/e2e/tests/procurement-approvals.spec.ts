import { expect, type Locator, type Page, test } from '@playwright/test';
import pg from 'pg';
import { type Actor, approvedSchool, csrf, field, newActor, open, PASSWORD, tag, verifyEmail } from './support';

/** A school sets up its approval levels; requests pass through them or are turned down. */
test.describe.configure({ mode: 'serial' });

let owner: Actor;
let platform: Actor;
let staff: Actor;
let approver: Actor;
let rejecter: Actor;
let base = '';
const staffEmail = `staff.${tag()}@browser-test.example`;
const approverEmail = `approver.${tag()}@browser-test.example`;
const rejecterEmail = `rejecter.${tag()}@browser-test.example`;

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

/** A submitted request of the staff member's, made as their screens would make it. */
async function submitted(reason: string) {
  type Draft = { id: string; updatedAt: string };
  const made = await api<Draft>(staff.page, 'POST', '/procurement/requests', { reason });
  const lined = await api<Draft>(staff.page, 'POST', `/procurement/requests/${made.id}/lines`, { description: 'Kettle', unit: 'each', quantity: '2', estimatedUnitCost: '100', expectedUpdatedAt: made.updatedAt });
  await api(staff.page, 'POST', `/procurement/requests/${made.id}/submit`, { expectedUpdatedAt: lined.updatedAt });
}

test.beforeAll(async ({ browser }) => {
  const made = await approvedSchool(browser);
  owner = made.registrant;
  platform = made.platform;
  base = made.base;
  staff = await newActor(browser);
  approver = await newActor(browser);
  rejecter = await newActor(browser);
  await invite('Yaw Staff', staffEmail, 'Staff', staff);
  await invite('Esi Approver', approverEmail, 'Procurement approver', approver);
  await sql(
    `INSERT INTO staff (id, school_id, user_id, first_name, last_name, updated_at)
     SELECT gen_random_uuid(), s.id, u.id, 'Yaw', 'Staff', now() FROM users u, schools s WHERE u.email = $1 AND s.slug = $2`,
    [staffEmail, base.split('/')[2]],
  );
});
test.afterAll(async () => {
  for (const actor of [owner, platform, staff, approver, rejecter]) await actor?.context.close();
});

const settings = () => `${base}/procurement/approval-settings`;
const approvals = () => `${base}/procurement/approvals`;
const shown = (locator: Locator) => locator.filter({ visible: true });
const rowOf = (page: Page, reference: string) => shown(page.getByRole('row').filter({ hasText: reference }));
const levels = (page: Page) => shown(page.getByRole('form', { name: 'Approval levels' }));
const levelName = (page: Page, position: number) => levels(page).getByLabel(`Level ${position} name`);

async function review(page: Page, reference: string) {
  await open(page, approvals());
  await page.getByRole('link', { name: reference }).click();
  await expect(shown(page.getByRole('heading', { level: 1, name: reference }))).toBeVisible();
}

test('configures levels, reorders them and activates the workflow', async () => {
  const page = owner.page;
  await open(page, settings());
  await expect(page.getByText('There is no active workflow')).toBeVisible();
  await levelName(page, 1).fill('Head of school');
  await levels(page).getByRole('button', { name: 'Add level' }).click();
  await levelName(page, 2).fill('Bursar');
  await levels(page).getByRole('button', { name: 'Add level' }).click();
  await levelName(page, 3).fill('Not needed');
  await levels(page).getByRole('button', { name: 'Remove level 3' }).click();
  await levels(page).getByRole('button', { name: 'Move level 2 up' }).click();
  await expect(levelName(page, 1)).toHaveValue('Bursar');
  await levels(page).getByRole('button', { name: 'Save draft' }).click();
  await expect(shown(page.getByRole('heading', { name: 'Draft version 1' }))).toBeVisible();

  await page.getByRole('button', { name: 'Activate', exact: true }).click();
  await page.getByRole('button', { name: 'Activate version' }).click();
  await expect(shown(page.getByRole('heading', { name: 'Change the workflow' }))).toBeVisible();
  await expect(shown(page.getByText('No earlier versions.'))).toBeVisible();
  await expect(levelName(page, 2)).toHaveValue('Head of school');
});

test('lists what waits, lets an approver review it, and approves level by level', async () => {
  await submitted('New kettles');
  await submitted('Second thoughts');
  const page = approver.page;
  await open(page, approvals());
  await expect(rowOf(page, 'PR-0001')).toContainText('Bursar (1 of 2)');
  await expect(rowOf(page, 'PR-0001')).toContainText('GHS 200.00');
  await review(page, 'PR-0001');
  await expect(shown(page.getByText('Waiting at approval level 1 of 2: Bursar.'))).toBeVisible();
  await expect(shown(page.getByText('Yaw Staff', { exact: true }))).toBeVisible();
  for (const name of ['Add item', 'Edit details', 'Edit', 'Cancel request', 'Submit for approval']) await expect(shown(page.getByRole('button', { name, exact: true }))).toHaveCount(0);

  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await page.getByLabel('Comment (optional)').fill('Within budget');
  await page.getByRole('button', { name: 'Confirm approval' }).click();
  await expect(shown(page.getByText('Waiting at approval level 2 of 2: Head of school.'))).toBeVisible();
  // The same person may take the next level too.
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm approval' }).click();
  await expect(shown(page.getByText('Approved at every level.'))).toBeVisible();
  const history = shown(page.getByRole('list', { name: 'Approval levels' }));
  await expect(history).toContainText('by Esi Approver');
  await expect(history).toContainText('Within budget');
  await expect(shown(page.getByRole('button', { name: 'Approve', exact: true }))).toHaveCount(0);
});

test('rejects with a reason, which the requester sees', async () => {
  const page = approver.page;
  await review(page, 'PR-0002');
  await page.getByRole('button', { name: 'Reject', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm rejection' }).click();
  await expect(shown(page.getByText('Say why it is rejected'))).toBeVisible();
  await page.getByLabel('Reason for rejecting').fill('Buy next term');
  await page.getByRole('button', { name: 'Confirm rejection' }).click();
  await expect(shown(page.getByText('Rejected: Buy next term'))).toBeVisible();

  await open(page, approvals());
  await expect(page.getByText('Nothing is waiting for approval.')).toBeVisible();
  await open(page, `${approvals()}?status=ALL`);
  await expect(rowOf(page, 'PR-0001')).toContainText('Approved');
  await expect(rowOf(page, 'PR-0002')).toContainText('Rejected');

  await open(staff.page, `${base}/procurement/requests`);
  await staff.page.getByRole('link', { name: 'PR-0002' }).click();
  await expect(shown(staff.page.getByText('Rejected: Buy next term'))).toBeVisible();
  await expect(shown(staff.page.getByRole('button', { name: 'Cancel request' }))).toHaveCount(0);
});

test('keeps approval controls and settings from those without the permission', async () => {
  await submitted('Still waiting');
  const page = staff.page;
  await open(page, `${base}/procurement/requests`);
  for (const name of ['Approvals', 'Approval settings']) await expect(page.getByRole('link', { name })).toHaveCount(0);
  await open(page, approvals());
  await expect(shown(page.getByText('You do not have access to the school\'s procurement requests.'))).toBeVisible();
  await open(page, settings());
  await expect(shown(page.getByText('You do not have permission to set up procurement approval.'))).toBeVisible();
  await open(page, `${base}/procurement/requests`);
  await page.getByRole('link', { name: 'PR-0003' }).click();
  // Someone can still approve it, so it cannot be withdrawn.
  for (const name of ['Cancel request', 'Approve', 'Reject']) await expect(shown(page.getByRole('button', { name, exact: true }))).toHaveCount(0);

  await open(approver.page, settings());
  await expect(shown(approver.page.getByText('You do not have permission to set up procurement approval.'))).toBeVisible();
});

test('makes a new version of an active workflow and keeps the old one', async () => {
  const page = owner.page;
  await open(page, settings());
  await levels(page).getByRole('button', { name: 'Remove level 1' }).click();
  await levelName(page, 1).fill('Board');
  await levels(page).getByRole('button', { name: 'Save draft' }).click();
  await page.getByRole('button', { name: 'Activate', exact: true }).click();
  await page.getByRole('button', { name: 'Activate version' }).click();
  await expect(shown(page.getByRole('list', { name: 'Previous versions' }))).toContainText('3 request(s) submitted under it');
  // What was waiting stays on the levels it was submitted under.
  await review(approver.page, 'PR-0003');
  await expect(shown(approver.page.getByText('level 1 of 2: Bursar.'))).toBeVisible();
});

test('lets one who may only reject see every request and reject, not approve', async () => {
  // No standard role rejects without approving. Every role needs profile.read to open the school at all.
  await invite('Kojo Rejecter', rejecterEmail, 'Procurement approver', rejecter);
  await sql(
    `WITH member AS (SELECT m.id, m.school_id FROM school_memberships m JOIN users u ON u.id = m.user_id WHERE u.email = $1),
     role AS (INSERT INTO school_roles (id, school_id, key, name, updated_at) SELECT gen_random_uuid(), school_id, 'rejecter', 'Rejecter', now() FROM member RETURNING id, school_id),
     granted AS (INSERT INTO school_role_permissions (school_id, school_role_id, permission)
       SELECT school_id, id, p FROM role, unnest(ARRAY['school.profile.read', 'school.procurement.requests.reject']) p)
     UPDATE school_role_assignments a SET school_role_id = role.id FROM role, member WHERE a.membership_id = member.id`,
    [rejecterEmail],
  );
  await api(staff.page, 'POST', '/procurement/requests', { reason: 'Only a draft' });
  await submitted('Not this term');
  const page = rejecter.page;
  await open(page, `${approvals()}?status=ALL`);
  await expect(rowOf(page, 'PR-0004')).toContainText('Draft');
  await expect(rowOf(page, 'PR-0005')).toContainText('Awaiting approval');
  await page.getByRole('link', { name: 'PR-0004' }).click();
  await expect(shown(page.getByText('Only they can change or submit it.'))).toBeVisible();
  for (const name of ['Approve', 'Reject', 'Cancel request', 'Submit for approval']) await expect(shown(page.getByRole('button', { name, exact: true }))).toHaveCount(0);

  await review(page, 'PR-0005');
  await expect(shown(page.getByRole('button', { name: 'Approve', exact: true }))).toHaveCount(0);
  await page.getByRole('button', { name: 'Reject', exact: true }).click();
  await page.getByLabel('Reason for rejecting').fill('No funds');
  await page.getByRole('button', { name: 'Confirm rejection' }).click();
  await expect(shown(page.getByText('Rejected: No funds'))).toBeVisible();
});

test('lets the requester cancel only once nobody is left who can approve', async () => {
  const page = staff.page;
  await open(page, `${base}/procurement/requests`);
  await page.getByRole('link', { name: 'PR-0003' }).click();
  await expect(shown(page.getByRole('heading', { level: 1, name: 'PR-0003' }))).toBeVisible();
  await expect(shown(page.getByRole('button', { name: 'Cancel request' }))).toHaveCount(0);

  await sql(`DELETE FROM school_role_permissions p USING schools s WHERE p.school_id = s.id AND s.slug = $1 AND p.permission = 'school.procurement.requests.approve'`, [base.split('/')[2]]);
  await page.reload();
  await expect(shown(page.getByText('Nobody other than the requester'))).toBeVisible();
  await page.getByRole('button', { name: 'Cancel request' }).click();
  await page.getByRole('button', { name: 'Yes, cancel it' }).click();
  await expect(shown(page.getByText('This request was cancelled.'))).toBeVisible();
  await expect(shown(page.getByRole('list', { name: 'Approval levels' }))).toContainText('1. Bursar');
});
