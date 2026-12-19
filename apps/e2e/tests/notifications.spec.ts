import { expect, test } from '@playwright/test';
import { type Actor, approvedSchool, csrf, field, newActor, open, signUp, tag } from './support';

/**
 * A school administrator setting up notifications and following what happens: rules, templates, an absence that
 * reaches a guardian by email and the administrator in the app, a refused email that is retried, preferences.
 * Email goes to the runner's stand-in gateway; SMS and push are not configured.
 */
test.describe.configure({ mode: 'serial' });

let owner: Actor;
let platform: Actor;
let base = '';
let schoolId = '';
let registerId = '';
let absentStatus = '';
let kid = '';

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
  const student = await api('/students', { firstName: 'Kofi', lastName: 'Boateng', admissionNumber: 'N-1' });
  await api(`/students/${student.id}/guardians`, { relationshipType: 'PARENT', person: { firstName: 'Ama', lastName: 'Boateng', email: 'ama@browser-test.example' } });
  await api(`/students/${student.id}/guardians`, { relationshipType: 'GUARDIAN', person: { firstName: 'Yaw', lastName: 'Bounce', email: 'bounce@browser-test.example', phone: '0241234567' } });
  kid = (await api(`/students/${student.id}/enrollments`, { academicYearId: year.id, unitId: unit.id, enrolledOn: '2026-09-01' })).id;
  const response = await owner.page.request.fetch(`/api/schools/${schoolId}/attendance/settings`);
  absentStatus = (await response.json()).statuses.find((s: { name: string }) => s.name === 'Absent').id;
  registerId = (await api('/attendance/registers', { academicYearId: year.id, unitId: unit.id, date: '2026-09-07' })).id;
});
test.afterAll(async () => {
  await owner?.context.close();
  await platform?.context.close();
});

test('turns an event on for chosen recipients and channels', async () => {
  const { page } = owner;
  await open(page, base);
  await page.getByRole('navigation', { name: 'School' }).getByRole('link', { name: 'Messaging' }).click();
  await expect(page.getByRole('heading', { name: 'Notification administration', level: 1 })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Channels' })).toContainText('SMS: not set up');
  await page.getByRole('link', { name: 'Events and recipients' }).click();

  const rule = page.getByRole('form', { name: 'Rule: Student marked absent' });
  await rule.getByLabel('Send this notification').check();
  await rule.getByRole('button', { name: 'Save rule' }).click();
  await expect(rule.getByText('Choose at least one channel')).toBeVisible();
  await rule.getByLabel('In-app', { exact: true }).check();
  await rule.getByLabel('Email', { exact: true }).check();
  await rule.getByLabel(/^SMS/).check();
  await rule.getByLabel('Guardians', { exact: true }).check();
  await rule.getByLabel('Named members').check();
  await rule.getByLabel('Efua Proprietor').check();
  await rule.getByRole('button', { name: 'Save rule' }).click();
  await expect(rule.getByText('Rule saved.')).toBeVisible();
  await page.reload();
  await expect(page.getByRole('form', { name: 'Rule: Student marked absent' }).getByLabel('Send this notification')).toBeChecked();
});

test('writes a template, refusing unknown variables', async () => {
  const { page } = owner;
  await open(page, `${base}/notifications/templates`);
  await field(page, 'Event').selectOption({ label: 'Student marked absent' });
  await field(page, 'Channel').selectOption({ label: 'Email' });
  await field(page, 'Subject or title').fill('{{student_name}} was absent');
  await field(page, 'Message').fill('Balance: {{amount}}');
  await page.getByRole('button', { name: 'Save template' }).click();
  await expect(page.getByText('{{amount}} is not available for this event').first()).toBeVisible();
  await field(page, 'Message').fill('Dear {{recipient_name}}, {{student_name}} was absent on {{date}}.');
  await page.getByRole('button', { name: 'Preview' }).click();
  await expect(page.getByRole('region', { name: 'Preview' })).toContainText('Dear [recipient name]');
  await page.getByRole('button', { name: 'Save template' }).click();
  await expect(page.getByRole('table', { name: 'Templates' })).toContainText('Student marked absent');
});

test('delivers an absence, showing the unread count and marking it read', async () => {
  const { page } = owner;
  await api(`/attendance/registers/${registerId}/entries`, { entries: [{ enrollmentId: kid, statusId: absentStatus }] }, 'PUT');
  await expect(async () => {
    await page.goto('/notifications');
    await expect(page.getByRole('list', { name: 'Notifications' })).toContainText('Kofi Boateng was recorded absent', { timeout: 1000 });
  }).toPass({ timeout: 20_000 });
  const header = page.getByRole('banner').getByRole('link', { name: /Notifications/ });
  // The school's approval notice is already there, so there are two.
  await expect(header).toHaveAccessibleName('Notifications, 2 unread');
  const absence = page.getByRole('list', { name: 'Notifications' }).getByRole('listitem').filter({ hasText: 'recorded absent' });
  await absence.getByRole('button', { name: 'Mark as read' }).click();
  await expect(header).toHaveAccessibleName('Notifications, 1 unread');
  await page.getByRole('button', { name: 'Mark all as read' }).click();
  await expect(header).toHaveAccessibleName('Notifications');
  await page.getByRole('navigation', { name: 'Filter' }).getByRole('link', { name: 'Unread' }).click();
  await expect(page.getByText('No notifications to show.')).toBeVisible();
});

test('shows what happened to each delivery, and retries a failed one', async () => {
  const { page } = owner;
  await open(page, `${base}/notifications/history`);
  const table = page.getByRole('table', { name: 'Deliveries' });
  await expect(table.getByRole('row').filter({ hasText: 'Ama Boateng' }).filter({ hasText: 'Email' })).toContainText('Sent');
  await expect(table.getByRole('row').filter({ hasText: 'Yaw Bounce' }).filter({ hasText: 'SMS' })).toContainText('Channel not set up');
  await expect(page.locator('main')).not.toContainText('@browser-test.example');

  await field(page, 'Status').selectOption({ label: 'Failed' });
  await page.getByRole('button', { name: 'Apply filters' }).click();
  await expect(table.getByRole('row')).toHaveCount(2);
  await table.getByRole('link', { name: 'Details' }).click();
  await expect(page.getByRole('list', { name: 'Attempts' })).toContainText('permanent failure');
  await expect(page.getByText('Dear Yaw Bounce, Kofi Boateng was absent on 2026-09-07.')).toBeVisible();
  await expect(page.getByText('b***@browser-test.example')).toBeVisible();
  await page.getByRole('button', { name: 'Retry delivery' }).click();
  await expect(async () => {
    await page.reload();
    await expect(page.getByRole('list', { name: 'Attempts' }).getByRole('listitem')).toHaveCount(2, { timeout: 1000 });
  }).toPass({ timeout: 20_000 });
});

test('lets a person choose what they receive', async () => {
  const { page } = owner;
  await page.goto('/notifications/preferences');
  await page.getByLabel('Attendance by Email').uncheck();
  await page.getByRole('button', { name: 'Save preferences' }).click();
  await expect(page.getByText('Preferences saved.')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Attendance by Email')).not.toBeChecked();
  await expect(page.getByText('Push notifications are not set up on this system.')).toBeVisible();
});

test('records a guardian\'s choice, and follows an unsubscribe link without signing in', async ({ browser }) => {
  const { page } = owner;
  await open(page, `${base}/notifications`);
  await page.getByRole('link', { name: 'Contact preferences' }).click();
  await expect(page.getByRole('heading', { name: 'Contact preferences', level: 1 })).toBeVisible();
  const yaw = page.getByRole('listitem', { name: 'Yaw Bounce' });
  await yaw.getByLabel('Note (how they told you)').fill('Asked at the gate');
  await yaw.getByRole('button', { name: 'Stop SMS' }).click();
  await expect(yaw).toContainText('opted out (recorded by the school');
  await yaw.getByRole('button', { name: 'Show history' }).click();
  await expect(yaw.getByRole('list', { name: 'Preference history' })).toContainText('Asked at the gate');

  const sent = (await (await fetch(process.env.E2E_MAIL_URL!)).json()) as { to: string; text: string }[];
  const link = /http\S+\/unsubscribe\?token=\S+/.exec(sent.find((m) => m.to === 'ama@browser-test.example')!.text)![0];
  const guardian = await newActor(browser);
  await guardian.page.goto(link);
  await guardian.page.getByRole('button', { name: 'Unsubscribe' }).click();
  await expect(guardian.page.getByText('You will no longer receive emails')).toBeVisible();
  await guardian.page.goto('/unsubscribe?token=not-a-real-token-at-all-000000');
  await expect(guardian.page.getByText('This link is not valid')).toBeVisible();
  await guardian.context.close();

  await page.reload();
  const ama = page.getByRole('listitem', { name: 'Ama Boateng' });
  await expect(ama).toContainText('opted out (unsubscribe link');
  await ama.getByRole('button', { name: 'Allow Email again' }).click();
  await expect(ama.getByRole('alert')).toContainText('opted out themselves');
});

test('keeps administration from someone outside the school', async ({ browser }) => {
  const stranger = await newActor(browser);
  const t = tag();
  await signUp(stranger.page, 'Outside Person', `outside.${t}@browser-test.example`);
  await stranger.page.goto(`${base}/notifications/history`);
  await expect(stranger.page.getByRole('heading', { name: 'Delivery history' })).toHaveCount(0);
  await stranger.page.goto('/notifications');
  await expect(stranger.page.getByText('No notifications to show.')).toBeVisible();
  await stranger.context.close();
});
