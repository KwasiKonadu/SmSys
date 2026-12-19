import { expect, test } from '@playwright/test';
import { type Actor, approvedSchool, csrf, field, newActor, open, signUp, tag } from './support';

/**
 * A school administrator running student fees: configuring annual fees for groups of classes, assigning them to
 * enrolments in bulk, taking partial and full payments, printing receipts, reversing a payment, and reading
 * reports. Students and the academic setup are made through the API so these tests concern fees.
 */
test.describe.configure({ mode: 'serial' });

type Page = import('@playwright/test').Page;
let owner: Actor;
let platform: Actor;
let base = '';
let schoolId = '';
let yearId = '';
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

async function openProfile(page: Page, name: string) {
  await open(page, `${base}/students?scope=all&search=${encodeURIComponent(name.split(' ')[1])}`);
  await page.getByRole('table', { name: 'Student directory' }).filter({ visible: true }).getByRole('link', { name }).click();
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
  await page.waitForLoadState('networkidle');
}
const feeFor = (page: Page) => page.getByRole('list', { name: 'Fees by enrolment' }).filter({ visible: true }).getByRole('listitem', { name: 'Fee for 2026/2027' });
const paid = (page: Page, method: 'POST' | 'PATCH', suffix: string) => page.waitForResponse((r) => r.request().method() === method && r.url().endsWith(suffix));

test.beforeAll(async ({ browser }) => {
  const made = await approvedSchool(browser);
  owner = made.registrant;
  platform = made.platform;
  base = made.base;
  schoolId = base.split('/').pop()!;
  const year = await api('/academic-years', { name: '2026/2027', startDate: '2026-09-01', endDate: '2027-07-31' });
  await api(`/academic-years/${year.id}/activate`, {});
  yearId = year.id;
  const kind = await api('/structure/kinds', { name: 'Grade' });
  const unit = async (name: string, sortOrder: number) => (await api('/structure/units', { kindId: kind.id, name, sortOrder })).id as string;
  const [g1, , g3, g4] = [await unit('Grade 1', 1), await unit('Grade 2', 2), await unit('Grade 3', 3), await unit('Grade 4', 4)];
  const enrol = async (first: string, last: string, number: string, unitId: string) => {
    const s = await api('/students', { firstName: first, lastName: last, admissionNumber: number });
    await api(`/students/${s.id}/enrollments`, { academicYearId: year.id, unitId });
  };
  await enrol('Ama', 'Owusu', 'F-1', g1);
  await enrol('Kofi', 'Boateng', 'F-2', g4); // a class no fee is configured for
  await enrol('Esi', 'Adjei', 'F-3', g3);
});
test.afterAll(async () => {
  await owner?.context.close();
  await platform?.context.close();
});

test.describe('fee configuration', () => {
  test('is reachable from the school, and starts empty', async () => {
    const { page } = owner;
    await open(page, base);
    await page.getByRole('navigation', { name: 'School' }).getByRole('link', { name: 'Fees', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Fees', exact: true })).toBeVisible();
    await expect(page.getByText('No fees are configured yet.')).toBeVisible();
    await expect(page.getByRole('list', { name: 'Payment methods' })).toContainText('Mobile money');
  });

  test('creates fees for groups of the school\'s own classes, and says what is wrong', async () => {
    const { page } = owner;
    await open(page, `${base}/fees/new`);
    await page.getByRole('button', { name: 'Create fee' }).click();
    await expect(page.getByText('A name is required').first()).toBeVisible();

    await field(page, 'Academic year').selectOption(yearId);
    await field(page, 'Fee name').fill('Lower school');
    await field(page, 'Annual amount (GHS)').fill('12.345');
    await page.getByRole('checkbox', { name: 'Grade 1' }).check();
    await page.getByRole('checkbox', { name: 'Grade 2' }).check();
    await page.getByRole('button', { name: 'Create fee' }).click();
    await expect(page.getByText(/at most two decimals/)).toBeVisible();
    await field(page, 'Annual amount (GHS)').fill('1500');
    await Promise.all([paid(page, 'POST', '/fees/configurations'), page.getByRole('button', { name: 'Create fee' }).click()]);
    await expect(page.getByRole('table', { name: 'Fee configurations' })).toContainText('Lower school');

    // A second, differently shaped group; a class cannot be in two active groups.
    await open(page, `${base}/fees/new`);
    await field(page, 'Academic year').selectOption(yearId);
    await field(page, 'Fee name').fill('Upper school');
    await field(page, 'Annual amount (GHS)').fill('2500.50');
    await page.getByRole('checkbox', { name: 'Grade 2' }).check();
    await page.getByRole('checkbox', { name: 'Grade 3' }).check();
    await page.getByRole('button', { name: 'Create fee' }).click();
    await expect(page.getByRole('alert').filter({ hasText: /only one active fee group/ })).toBeVisible();
    await page.getByRole('checkbox', { name: 'Grade 2' }).uncheck();
    await Promise.all([paid(page, 'POST', '/fees/configurations'), page.getByRole('button', { name: 'Create fee' }).click()]);

    const table = page.getByRole('table', { name: 'Fee configurations' });
    const lower = table.getByRole('row').filter({ hasText: 'Lower school' });
    await expect(lower).toContainText('Grade 1, Grade 2');
    await expect(lower).toContainText('GHS 1,500.00');
    await expect(table.getByRole('row').filter({ hasText: 'Upper school' })).toContainText('GHS 2,500.50');
  });

  test('edits an unassigned fee, and adds a payment method', async () => {
    const { page } = owner;
    await open(page, `${base}/fees`);
    await page.getByRole('table', { name: 'Fee configurations' }).getByRole('link', { name: 'Upper school' }).click();
    await expect(page.getByRole('heading', { name: 'Upper school' })).toBeVisible();
    await page.waitForLoadState('networkidle');
    await field(page, 'Annual amount (GHS)').fill('2600');
    await Promise.all([paid(page, 'PATCH', ''), page.getByRole('button', { name: 'Save changes' }).click()]);
    await page.reload();
    await page.waitForLoadState('networkidle');
    await expect(field(page, 'Annual amount (GHS)')).toHaveValue('2600.00');

    await open(page, `${base}/fees`);
    await field(page, 'New payment method').fill('Cheque');
    await Promise.all([paid(page, 'POST', '/fees/payment-methods'), page.getByRole('button', { name: 'Add', exact: true }).click()]);
    await expect(page.getByRole('list', { name: 'Payment methods' })).toContainText('Cheque');
  });
});

test.describe('assigning fees', () => {
  test('previews who is charged what, and assigns the chosen enrolments after confirmation', async () => {
    const { page } = owner;
    await open(page, `${base}/fees/assign?year=${yearId}`);
    const table = page.getByRole('table', { name: 'Enrolments to assign' });
    await expect(table.getByRole('row').filter({ hasText: 'Ama Owusu' })).toContainText('GHS 1,500.00');
    await expect(table.getByRole('row').filter({ hasText: 'Esi Adjei' })).toContainText('GHS 2,600.00');
    await expect(table.getByRole('row').filter({ hasText: 'Kofi Boateng' })).toContainText('No fee is configured for this class');
    await expect(table.getByRole('checkbox', { name: 'Assign a fee to Kofi Boateng' })).toBeDisabled();

    await page.getByRole('button', { name: 'Review assignment' }).click();
    const confirm = page.getByRole('group', { name: 'Confirm assignment' });
    await expect(confirm).toContainText('2 enrolment(s)');
    await expect(confirm).toContainText('GHS 4,100.00');
    await Promise.all([paid(page, 'POST', '/fees/assignments/bulk'), confirm.getByRole('button', { name: 'Confirm and assign' }).click()]);
    await expect(page.getByText(/Assigned fees to 2 enrolment\(s\)/)).toBeVisible();

    await open(page, `${base}/fees/assign?year=${yearId}`);
    await expect(page.getByRole('table', { name: 'Enrolments to assign' }).getByRole('row').filter({ hasText: 'Ama Owusu' })).toHaveCount(0);
  });

  test('fixes an assigned fee\'s amount and classes', async () => {
    const { page } = owner;
    await open(page, `${base}/fees`);
    await page.getByRole('table', { name: 'Fee configurations' }).getByRole('link', { name: 'Upper school' }).click();
    await expect(page.getByText(/Its amount and classes are fixed/)).toBeVisible();
    await expect(field(page, 'Annual amount (GHS)')).toBeDisabled();
  });
});

test.describe('payments and receipts', () => {
  test('shows the fee on the student\'s profile, and takes a partial payment', async () => {
    const { page } = owner;
    await openProfile(page, 'Ama Owusu');
    const fee = feeFor(page);
    await expect(fee).toContainText('Unpaid');
    await expect(fee).toContainText('Lower school: GHS 1,500.00');
    await expect(fee).toContainText('outstanding GHS 1,500.00');

    await fee.getByRole('button', { name: 'Record payment for 2026/2027' }).click();
    const form = page.getByRole('form', { name: 'Record payment' });
    await field(page, 'Amount').fill('0');
    await form.getByRole('button', { name: 'Record payment' }).click();
    await expect(page.getByText(/greater than zero/).first()).toBeVisible();
    await field(page, 'Amount').fill('1600');
    await form.getByRole('button', { name: 'Record payment' }).click();
    await expect(page.getByRole('alert').filter({ hasText: /exceeds the outstanding balance of 1500.00/ })).toBeVisible();

    await field(page, 'Amount').fill('600');
    await field(page, 'Payment method').selectOption({ label: 'Mobile money' });
    await field(page, 'Reference number').fill('MM-4411');
    await field(page, 'Paid by').fill('Kwame Owusu');
    await Promise.all([paid(page, 'POST', '/payments'), form.getByRole('button', { name: 'Record payment' }).click()]);
    await expect(page.getByText(/Payment recorded/)).toBeVisible();
    await expect(fee).toContainText('Partly paid');
    await expect(fee).toContainText('outstanding GHS 900.00');
    await expect(page.getByRole('table', { name: 'Payments for 2026/2027' })).toContainText('RCT-000001');
  });

  test('takes the rest, and a fully paid fee offers no more payments', async () => {
    const { page } = owner;
    await openProfile(page, 'Ama Owusu');
    const fee = feeFor(page);
    await fee.getByRole('button', { name: 'Record payment for 2026/2027' }).click();
    const form = page.getByRole('form', { name: 'Record payment' });
    await field(page, 'Amount').fill('900');
    await field(page, 'Reference number').fill('BANK-77');
    await Promise.all([paid(page, 'POST', '/payments'), form.getByRole('button', { name: 'Record payment' }).click()]);
    await expect(fee).toContainText('Paid in full');
    await expect(fee.getByRole('button', { name: 'Record payment for 2026/2027' })).toHaveCount(0);
    await expect(page.getByRole('table', { name: 'Payments for 2026/2027' })).toContainText('RCT-000002');
    await expect(page.getByRole('list', { name: 'Fees by enrolment' }).filter({ visible: true })).toBeVisible();
  });

  test('shows a printable receipt that hides the rest of the page when printed', async () => {
    const { page } = owner;
    await openProfile(page, 'Ama Owusu');
    await page.getByRole('table', { name: 'Payments for 2026/2027' }).getByRole('link', { name: 'RCT-000001' }).click();
    const receipt = page.getByRole('article', { name: 'Receipt RCT-000001' });
    await expect(receipt).toBeVisible();
    for (const text of ['Ama Owusu', 'F-1', '2026/2027', 'Grade 1', 'Lower school', 'Mobile money', 'MM-4411', 'Kwame Owusu', 'GHS 600.00', 'GHS 900.00']) await expect(receipt).toContainText(text);
    await expect(page.getByRole('button', { name: 'Print receipt' })).toBeVisible();
    await page.emulateMedia({ media: 'print' });
    await expect(page.getByRole('button', { name: 'Print receipt' })).toBeHidden();
    await expect(page.getByRole('navigation', { name: 'School' })).toBeHidden();
    await expect(receipt).toBeVisible();
    await page.emulateMedia({ media: 'screen' });
  });
});

test.describe('reversal and correction', () => {
  test('requires a reason and a confirmation to reverse a payment, keeps its receipt, and takes a replacement', async () => {
    const { page } = owner;
    await openProfile(page, 'Ama Owusu');
    const fee = feeFor(page);
    await fee.getByRole('button', { name: 'Reverse payment RCT-000002' }).click();
    const form = page.getByRole('group', { name: 'Confirm reversal' });
    await expect(form).toContainText('cannot be undone');
    await form.getByRole('button', { name: 'Confirm reversal' }).click();
    await expect(page.getByText(/Reason|reason/).first()).toBeVisible();
    await expect(fee).toContainText('Paid in full'); // nothing happened yet
    await field(page, 'Reason for reversal').fill('Cheque bounced at the bank');
    await Promise.all([paid(page, 'POST', '/reverse'), form.getByRole('button', { name: 'Confirm reversal' }).click()]);
    await expect(page.getByText(/Payment reversed/)).toBeVisible();
    await expect(fee).toContainText('Partly paid');
    await expect(fee).toContainText('outstanding GHS 900.00');
    const row = page.getByRole('table', { name: 'Payments for 2026/2027' }).getByRole('row').filter({ hasText: 'RCT-000002' });
    await expect(row).toContainText('Reversed');
    await expect(row).toContainText('Cheque bounced at the bank');

    // The original receipt is kept and says so.
    await row.getByRole('link', { name: 'RCT-000002' }).click();
    await expect(page.getByRole('article', { name: 'Receipt RCT-000002' })).toContainText('GHS 900.00');
    await expect(page.getByRole('status').filter({ hasText: 'REVERSED' })).toBeVisible();
    await expect(page.getByText(/Reason: Cheque bounced at the bank/)).toBeVisible();

    // The replacement is a new payment with a new receipt number.
    await openProfile(page, 'Ama Owusu');
    await fee.getByRole('button', { name: 'Record payment for 2026/2027' }).click();
    await field(page, 'Amount').fill('900');
    await field(page, 'Reference number').fill('BANK-78');
    await Promise.all([paid(page, 'POST', '/payments'), page.getByRole('form', { name: 'Record payment' }).getByRole('button', { name: 'Record payment' }).click()]);
    await expect(fee).toContainText('Paid in full');
    await expect(page.getByRole('table', { name: 'Payments for 2026/2027' })).toContainText('RCT-000003');
  });

  test('corrects a fee given in error, keeping the original on record', async () => {
    const { page } = owner;
    await openProfile(page, 'Esi Adjei');
    const fee = feeFor(page);
    await expect(fee).toContainText('Upper school: GHS 2,600.00');
    await fee.getByRole('button', { name: 'Correct fee for 2026/2027' }).click();
    const form = page.getByRole('form', { name: 'Correct fee' });
    await field(page, 'Reason for the correction').fill('Student joined a different programme');
    await field(page, 'Withdraw the fee without a replacement').check();
    await Promise.all([paid(page, 'POST', '/correct'), form.getByRole('button', { name: 'Confirm correction' }).click()]);
    await expect(page.getByText(/The fee was withdrawn/)).toBeVisible();
    await expect(feeFor(page)).toContainText('No fee assigned');
    await Promise.all([paid(page, 'POST', '/assign'), feeFor(page).getByRole('button', { name: 'Assign fee for 2026/2027' }).click()]);
    await expect(feeFor(page)).toContainText('Unpaid');
    await expect(feeFor(page)).toContainText('Earlier fee assignments (1)');
  });
});

test.describe('reports and access', () => {
  test('reports totals from the underlying records, lists payments, and exports CSV', async () => {
    const { page } = owner;
    await open(page, `${base}/fees/reports?year=${yearId}`);
    const overall = page.getByRole('table', { name: 'Fees overall' });
    await expect(overall).toContainText('GHS 4,100.00'); // Ama 1,500 and Esi 2,600 assigned
    await expect(overall).toContainText('GHS 1,500.00'); // collected: 600 + 900 (the first 900 was reversed)
    await expect(overall).toContainText('GHS 2,600.00'); // outstanding
    await expect(page.getByRole('table', { name: 'Fees by fee group' })).toContainText('Lower school');
    await expect(page.getByRole('table', { name: 'Fees by class' })).toContainText('Grade 3');
    await expect(page.getByText(/1 payment\(s\) have been reversed/)).toBeVisible();

    await open(page, `${base}/fees/reports?year=${yearId}&status=UNPAID`);
    await expect(page.getByRole('table', { name: 'Student fees' })).toContainText('Esi Adjei');
    await expect(page.getByRole('table', { name: 'Student fees' })).not.toContainText('Ama Owusu');

    await open(page, `${base}/fees/payments`);
    const table = page.getByRole('table', { name: 'Payment history' });
    await expect(table.getByRole('row')).toHaveCount(4); // header and three payments
    await expect(table.getByRole('row').filter({ hasText: 'RCT-000002' })).toContainText('Reversed');
    await open(page, `${base}/fees/payments?state=reversed`);
    await expect(page.getByRole('table', { name: 'Payment history' }).getByRole('row')).toHaveCount(2);

    const csv = await page.request.get(`/api/schools/${schoolId}/fees/export?kind=payments`);
    expect(csv.status()).toBe(200);
    expect(csv.headers()['content-type']).toContain('text/csv');
    const text = await csv.text();
    expect(text).toContain('RCT-000003');
    expect(text).toContain('Cheque bounced at the bank');
    await open(page, `${base}/fees/payments`);
    await expect(page.getByRole('link', { name: 'Export CSV' })).toBeVisible();
  });

  test('keeps fee pages from anonymous visitors, other schools\' people and platform staff', async ({ browser }) => {
    const anonymous = await newActor(browser);
    await anonymous.page.goto(`${base}/fees`);
    await expect(anonymous.page).toHaveURL(/\/login/);
    expect((await anonymous.page.request.get(`/api/schools/${schoolId}/fees/payments`)).status()).toBe(401);
    await anonymous.context.close();

    const stranger = await newActor(browser);
    await signUp(stranger.page, 'Kofi Stranger', `stranger.${tag()}@browser-test.example`);
    await open(stranger.page, `${base}/fees/payments`);
    await expect(stranger.page.getByText(/could not be found|404/i).first()).toBeVisible();
    await expect(stranger.page.getByRole('heading', { name: 'Payments', exact: true })).toHaveCount(0);
    for (const path of ['fees/payments', 'fees/export', 'fees/reports/summary', 'fees/history']) expect((await stranger.page.request.get(`/api/schools/${schoolId}/${path}`)).status()).toBe(404);
    await stranger.context.close();

    await open(platform.page, `${base}/fees`);
    await expect(platform.page.getByText(/could not be found|404/i).first()).toBeVisible();
  });
});
