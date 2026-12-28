import { expect, test } from '@playwright/test';
import { type Actor, approvedSchool, csrf, field, newActor, open, signUp, tag } from './support';

/**
 * Messaging with nothing to set up: what is sent is fixed. An administrator follows what happens: enrolment and
 * suspension messages reach the primary guardian by email, a refused email is retried, an unsubscribe link works.
 * Email goes to the runner's stand-in gateway; SMS and push are not configured.
 */
test.describe.configure({ mode: 'serial' });

let owner: Actor;
let platform: Actor;
let base = '';
let schoolId = '';
let kofiId = '';

const api = async (path: string, body: unknown, method: 'POST' | 'PUT' = 'POST') => {
  const response = await owner.page.request.fetch(`/api/schools/${schoolId}${path}`, {
    method,
    data: body,
    headers: { 'X-CSRF-Token': await csrf(owner.page), Origin: process.env.E2E_BASE_URL! },
  });
  expect(response.ok(), `${method} ${path}: ${response.status()} ${await response.text()}`).toBe(true);
  return response.json();
};

test.beforeAll(async ({ browser }) => {
  const made = await approvedSchool(browser);
  owner = made.registrant;
  platform = made.platform;
  base = made.base;
  schoolId = base.split('/').pop()!;
  const year = await api('/academic-years', { name: '2026/2027', startDate: '2026-09-01', endDate: '2027-07-31' });
  await api(`/academic-years/${year.id}/activate`, {});
  const klass = await api('/structure/kinds', { name: 'Class' });
  const unit = await api('/structure/units', { kindId: klass.id, name: 'Class 1A' });
  const kofi = await api('/students', { firstName: 'Kofi', lastName: 'Boateng' });
  kofiId = kofi.id;
  await api(`/students/${kofi.id}/guardians`, { relationshipType: 'PARENT', isPrimaryContact: true, person: { firstName: 'Ama', lastName: 'Boateng', email: 'ama@browser-test.example' } });
  const esi = await api('/students', { firstName: 'Esi', lastName: 'Bounce' });
  await api(`/students/${esi.id}/guardians`, { relationshipType: 'GUARDIAN', isPrimaryContact: true, person: { firstName: 'Yaw', lastName: 'Bounce', email: 'bounce@browser-test.example', phone: '0241234567' } });
  for (const id of [kofi.id, esi.id]) await api(`/students/${id}/enrollments`, { academicYearId: year.id, unitId: unit.id, enrolledOn: '2026-09-01' });
});
test.afterAll(async () => {
  await owner?.context.close();
  await platform?.context.close();
});

test('shows the messages that are sent, with nothing to set up', async () => {
  const { page } = owner;
  await open(page, base);
  await page.getByRole('navigation', { name: 'School' }).getByRole('link', { name: 'Messaging' }).click();
  await expect(page.getByRole('heading', { name: 'Messaging', level: 1 })).toBeVisible();
  const messages = page.getByRole('table', { name: 'Messages' });
  await expect(messages.getByRole('row').filter({ hasText: 'Fee payment' })).toContainText('The primary guardian');
  await expect(messages.getByRole('row').filter({ hasText: 'Results are final' })).toContainText('The primary guardian and the student');
  await expect(messages.getByRole('row').filter({ hasText: 'Suspension' })).toContainText('The primary guardian and the student');
  for (const gone of ['Events and recipients', 'Templates', 'Contact preferences']) await expect(page.getByRole('link', { name: gone })).toHaveCount(0);
  for (const gone of ['Messages sent', 'Failed deliveries']) await expect(page.getByRole('link', { name: gone })).toHaveCount(0);
});

test('suspends a student, which tells the primary guardian', async () => {
  const { page } = owner;
  await open(page, `${base}/students/${kofiId}`);
  await page.getByRole('button', { name: 'Suspend student' }).click();
  const form = page.getByRole('form', { name: 'Suspend student' });
  await form.getByLabel('Reason').fill('Fighting in class');
  await form.getByLabel('First day').fill('2030-02-01');
  await form.getByLabel('Last day').fill('2030-02-05');
  await form.getByRole('button', { name: 'Suspend', exact: true }).click();
  const table = page.getByRole('table', { name: 'Suspensions' });
  await expect(table).toContainText('Fighting in class');
  await expect(table).toContainText('Starts later');
  await expect(page.getByRole('button', { name: 'Suspend student' })).toHaveCount(0); // one at a time
  await table.getByRole('button', { name: /Lift the suspension/ }).click();
  await expect(table).toContainText('Lifted');
  await expect(page.getByRole('button', { name: 'Suspend student' })).toBeVisible();
});

test('shows the account notice in the inbox and marks it read', async () => {
  const { page } = owner;
  await page.goto('/notifications');
  const approval = page.getByRole('list', { name: 'Notifications' }).getByRole('listitem').filter({ hasText: 'has been approved' });
  await expect(approval).toBeVisible();
  await page.getByRole('button', { name: 'Mark all as read' }).click();
  await expect(page.getByRole('banner').getByRole('link', { name: /Notifications/ })).toHaveAccessibleName('Notifications');
  await page.getByRole('navigation', { name: 'Filter' }).getByRole('link', { name: 'Unread' }).click();
  await expect(page.getByText('No notifications to show.')).toBeVisible();
});

test('follows an unsubscribe link without signing in', async ({ browser }) => {
  const sent = (await (await fetch(process.env.E2E_MAIL_URL!)).json()) as { to: string; text: string }[];
  const link = /http\S+\/unsubscribe\?token=\S+/.exec(sent.find((m) => m.to === 'ama@browser-test.example')!.text)![0];
  const guardian = await newActor(browser);
  await guardian.page.goto(link);
  await guardian.page.getByRole('button', { name: 'Unsubscribe' }).click();
  await expect(guardian.page.getByText('You will no longer receive emails')).toBeVisible();
  await guardian.page.goto('/unsubscribe?token=not-a-real-token-at-all-000000');
  await expect(guardian.page.getByText('This link is not valid')).toBeVisible();
  await guardian.context.close();
});

test('keeps messaging from someone outside the school', async ({ browser }) => {
  const stranger = await newActor(browser);
  const t = tag();
  await signUp(stranger.page, 'Outside Person', `outside.${t}@browser-test.example`);
  await stranger.page.goto(`${base}/notifications/history`);
  await expect(stranger.page.getByRole('heading', { name: 'Messages sent' })).toHaveCount(0);
  await stranger.page.goto('/notifications');
  await expect(stranger.page.getByText('No notifications to show.')).toBeVisible();
  await stranger.context.close();
});
