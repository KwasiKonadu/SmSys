import { expect, type Page, test } from '@playwright/test';
import { signInAsAdmin, verifyEmail } from './support';

const PASSWORD = 'Browser-Test-Password-42!';
const VIEWPORTS = [
  { label: 'on a desktop', size: { width: 1280, height: 800 } },
  { label: 'on a phone', size: { width: 390, height: 844 } },
];

async function fitsTheScreen(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
}

for (const [index, { label, size }] of VIEWPORTS.entries()) {
  test(`a platform administrator adds a school in one step, and its head signs in at its address ${label}`, async ({ browser }) => {
    const admin = await browser.newContext({ viewport: size });
    const page = await admin.newPage();
    const name = `Onboarded Academy ${index}`;
    const slug = `onboarded-academy-${index}`;
    const email = `onboarded.head.${index}@browser-test.example`;

    await signInAsAdmin(page);
    await expect(page).toHaveURL(/\/platform$/);
    await page.getByRole('button', { name: 'Onboard school' }).click();
    const panel = page.getByRole('dialog', { name: 'Onboard school' });
    await panel.getByRole('button', { name: 'Add school' }).click();
    await expect(panel.getByText('Enter the school\'s name')).toBeVisible();
    await panel.getByLabel('School name').fill(name);
    await expect(panel.getByText(`Sign-in page: /${slug}/login`)).toBeVisible();
    await panel.getByLabel('School type').selectOption({ index: 1 });
    await panel.getByLabel('School phone').fill('+233 20 000 0000');
    await panel.getByLabel('First name').fill('Akua');
    await panel.getByLabel('Last name').fill('Head');
    await panel.getByLabel('Email').fill(email);
    await panel.getByRole('button', { name: 'Add school' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
    // The link can be fetched again from the list.
    await page.getByRole('button', { name: `Actions for ${name}` }).click();
    await page.getByRole('button', { name: 'Get invitation link' }).filter({ visible: true }).click();
    const link = await page.getByLabel('Invitation link for Akua Head').inputValue();
    await page.getByRole('dialog').filter({ visible: true }).getByRole('button', { name: 'Close' }).click();
    await expect(page.getByRole('table', { name: 'Schools' }).getByRole('row').filter({ hasText: name })).toContainText('Not yet accepted');
    await fitsTheScreen(page);

    const headContext = await browser.newContext({ viewport: size });
    const head = await headContext.newPage();
    await head.goto(link);
    await head.getByLabel(/Choose a password/).fill(PASSWORD);
    await head.getByLabel(/Confirm/).fill(PASSWORD);
    await head.getByRole('button', { name: 'Create my account and take up the school' }).click();
    // Straight in: no second sign-in and, with email available in this run, only the address left to verify.
    await expect(head.getByRole('button', { name: 'Account menu' })).toBeVisible();
    await verifyEmail(head, email);
    await head.goto(`/${slug}`);
    await expect(head.getByRole('navigation', { name: 'School' })).toBeVisible();
    await expect(head.getByText('Operational', { exact: true })).toBeVisible();

    // Signed out, anything under the school's address leads to its own sign-in page.
    await headContext.clearCookies();
    await head.goto(`/${slug}/students`);
    await expect(head).toHaveURL(new RegExp(`/${slug}/login\\?next=`));
    await expect(head.getByRole('heading', { name })).toBeVisible();
    await fitsTheScreen(head);
    await head.getByLabel('Email').fill(email);
    await head.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await head.getByRole('button', { name: 'Sign in' }).click();
    await expect(head).toHaveURL(new RegExp(`/${slug}/students$`));

    await admin.close();
    await headContext.close();
  });
}
