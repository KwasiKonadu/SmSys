import { expect, test } from '@playwright/test';
import { type Actor, approvedSchool, field, newActor, open, PASSWORD, tag, verifyEmail } from './support';

/** A primary administrator letting a colleague into the school, changing what they may do, and taking it away. */
test.describe.configure({ mode: 'serial' });

let owner: Actor;
let platform: Actor;
let colleague: Actor;
let base = '';
const email = `bursar.${tag()}@browser-test.example`;

test.beforeAll(async ({ browser }) => {
  const made = await approvedSchool(browser);
  owner = made.registrant;
  platform = made.platform;
  base = made.base;
  colleague = await newActor(browser);
});
test.afterAll(async () => {
  for (const actor of [owner, platform, colleague]) await actor?.context.close();
});

const row = () => owner.page.getByRole('list', { name: 'Members' }).filter({ visible: true }).getByRole('listitem').filter({ hasText: email });

test('invites a bursar, who creates an account and sees only their own job', async () => {
  const page = owner.page;
  await open(page, `${base}/members`);
  await expect(page.getByRole('list', { name: 'Members' }).getByText('Primary administrator')).toBeVisible();
  await field(page, 'Full name').fill('Adwoa Bursar');
  await field(page, 'Email address').fill(email);
  await field(page, 'Role').selectOption({ label: 'Bursar' });
  await page.getByRole('button', { name: 'Create invitation' }).click();
  const link = await page.getByLabel('Invitation link').inputValue();
  await expect(page.getByRole('list', { name: 'Pending invitations' })).toContainText(email);

  const invitee = colleague.page;
  await invitee.goto(link);
  await expect(invitee.getByText('with the role Bursar')).toBeVisible();
  await field(invitee, 'Choose a password (12 characters or more)').fill(PASSWORD);
  await field(invitee, 'Confirm password').fill(PASSWORD);
  await invitee.getByRole('button', { name: 'Create my account and join the school' }).click();
  // Signed in by setting the password.
  await expect(invitee.getByRole('button', { name: 'Account menu' })).toBeVisible();
  // Joining does not prove the address: the school is listed but closed until the emailed link is followed.
  await expect(invitee.getByText('Opens once your email is verified')).toBeVisible();
  expect((await invitee.request.get(`/api${base}/overview`)).status()).toBe(403);
  await verifyEmail(invitee, email);
  await open(invitee, `${base}/fees`);
  await expect(invitee.getByRole('link', { name: 'Fees', exact: true })).toBeVisible();
  await expect(invitee.getByRole('link', { name: 'Staff', exact: true })).toHaveCount(0);
  await expect(invitee.getByRole('link', { name: 'People & access' })).toHaveCount(0);
});

test('changes their role and then removes their access, which takes effect on their next page', async () => {
  await open(owner.page, `${base}/members`);
  await row().getByRole('button', { name: 'Change roles of Adwoa Bursar' }).click();
  await row().getByRole('checkbox', { name: /^Registrar/ }).check();
  await row().getByRole('button', { name: 'Save roles' }).click();
  await expect(row()).toContainText('Registrar');
  await open(colleague.page, `${base}/fees`);
  await expect(colleague.page.getByRole('link', { name: 'Students', exact: true })).toBeVisible();

  await row().getByRole('button', { name: 'Remove Adwoa Bursar' }).click();
  await expect(row()).toContainText('Access removed');
  await open(colleague.page, `${base}/fees`);
  await expect(colleague.page.getByRole('link', { name: 'Fees', exact: true })).toHaveCount(0);
  await row().getByRole('button', { name: 'Restore Adwoa Bursar' }).click();
  await expect(row().getByRole('button', { name: 'Suspend Adwoa Bursar' })).toBeVisible();
});
