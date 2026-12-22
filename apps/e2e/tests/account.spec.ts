import { expect, type Browser, type Page, test } from '@playwright/test';
import { alertOf, approvedSchool, emailedLink, field, open, PASSWORD, signIn, signUp, tag, verifyEmail } from './support';

const NEW_PASSWORD = 'Another-Long-Password-7!';

/** Nothing on the page may be wider than the screen. */
async function fitsTheScreen(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
}

async function sized(browser: Browser, viewport: { width: number; height: number }) {
  const context = await browser.newContext({ viewport, hasTouch: viewport.width < 500 });
  return { context, page: await context.newPage() };
}

for (const [device, viewport] of [['desktop', { width: 1280, height: 800 }], ['phone', { width: 390, height: 844 }]] as const) {
  test.describe(`on a ${device}`, () => {
    test('signs up, verifies the address, signs out and resets a forgotten password', async ({ browser }) => {
      const { context, page } = await sized(browser, viewport);
      const email = `recover.${tag()}@browser-test.example`;
      await signUp(page, 'Recovering Person', email);
      await open(page, '/account');
      await expect(page.getByText('Verified.', { exact: true })).toBeVisible();
      await fitsTheScreen(page);
      await page.getByRole('button', { name: 'Account menu' }).click();
      await page.getByRole('button', { name: 'Sign out' }).click();
      // Recovery is for people with no session at all, so wait until there is none.
      await expect(page).toHaveURL(/\/login/);
      await context.clearCookies();

      await open(page, '/login');
      await page.getByRole('link', { name: 'Forgot your password?' }).click();
      await field(page, 'Email').fill(email);
      await page.getByRole('button', { name: 'Send the link' }).click();
      await expect(page.getByText('If an account exists for that address')).toBeVisible();
      await fitsTheScreen(page);

      // An address with no account is told exactly the same.
      await open(page, '/forgot-password');
      await field(page, 'Email').fill(`nobody.${tag()}@browser-test.example`);
      await page.getByRole('button', { name: 'Send the link' }).click();
      await expect(page.getByText('If an account exists for that address')).toBeVisible();

      const link = await emailedLink(email, '/reset-password');
      await open(page, link);
      // The secret is not left in the address bar.
      await expect(page).toHaveURL(/\/reset-password$/);
      await field(page, 'New password (12 characters or more)').fill('short');
      await page.getByRole('button', { name: 'Change password' }).click();
      await expect(page.getByText('Use at least 12 characters')).toBeVisible();
      await field(page, 'New password (12 characters or more)').fill(NEW_PASSWORD);
      await field(page, 'Confirm new password').fill(NEW_PASSWORD + 'x');
      await page.getByRole('button', { name: 'Change password' }).click();
      await expect(page.getByText('The passwords do not match')).toBeVisible();
      await field(page, 'Confirm new password').fill(NEW_PASSWORD);
      await fitsTheScreen(page);
      await page.getByRole('button', { name: 'Change password' }).click();
      await expect(page.getByText('Your password was changed. Sign in with the new one.')).toBeVisible();

      await field(page, 'Email').fill(email);
      await field(page, 'Password').fill(PASSWORD);
      await page.getByRole('button', { name: 'Sign in' }).click();
      await expect(alertOf(page)).toContainText('Invalid email or password.');
      await signIn(page, email, NEW_PASSWORD);

      // The link has been used.
      await page.context().clearCookies();
      await page.goto('about:blank');
      await open(page, link);
      await field(page, 'New password (12 characters or more)').fill(PASSWORD);
      await field(page, 'Confirm new password').fill(PASSWORD);
      await page.getByRole('button', { name: 'Change password' }).click();
      await expect(page.getByText('This link is not valid, has already been used, or has expired.')).toBeVisible();
      await context.close();
    });

    test('keeps a verification link through signing in, and changes an email address', async ({ browser }) => {
      const { context, page } = await sized(browser, viewport);
      const email = `change.${tag()}@browser-test.example`;
      const moved = `moved.${tag()}@browser-test.example`;
      await signUp(page, 'Moving Person', email);

      await open(page, '/account');
      await field(page, 'New email address').fill(moved);
      await field(page, 'Your password').fill('not the password at all');
      await page.getByRole('button', { name: 'Change email address' }).click();
      await expect(page.getByText('The password is not correct.')).toBeVisible();
      await field(page, 'Your password').fill(PASSWORD);
      await page.getByRole('button', { name: 'Change email address' }).click();
      await expect(page.getByText('Your email address was changed.')).toBeVisible();

      // Opened before signing in: the page asks, then carries on.
      await expect(page).toHaveURL(/\/login/);
      await context.clearCookies();
      await open(page, await emailedLink(moved, '/verify-email'));
      await expect(page.getByText('Sign in with the account this email was sent to')).toBeVisible();
      await fitsTheScreen(page);
      await page.getByRole('link', { name: 'Sign in' }).click();
      await field(page, 'Email').fill(moved);
      await field(page, 'Password').fill(PASSWORD);
      await page.getByRole('button', { name: 'Sign in' }).click();
      await page.getByRole('button', { name: 'Confirm my email address' }).click();
      await expect(page.getByText('Your email address is verified.')).toBeVisible();
      await context.close();
    });
  });
}

test('the primary administrator hands the school over to a colleague who accepts on a phone', async ({ browser }) => {
  const { registrant, platform, base, school } = await approvedSchool(browser);
  const owner = registrant.page;
  const colleague = await sized(browser, { width: 390, height: 844 });
  const email = `deputy.${tag()}@browser-test.example`;

  await open(owner, `${base}/members`);
  await field(owner, 'Full name').fill('Deputy Head');
  await field(owner, 'Email address').fill(email);
  await field(owner, 'Role').selectOption({ label: 'Teacher' });
  await owner.getByRole('button', { name: 'Create invitation' }).click();
  await colleague.page.goto(await owner.getByLabel('Invitation link').inputValue());
  await field(colleague.page, 'Choose a password (12 characters or more)').fill(PASSWORD);
  await field(colleague.page, 'Confirm password').fill(PASSWORD);
  await colleague.page.getByRole('button', { name: 'Create my account and join the school' }).click();
  await expect(colleague.page.getByRole('button', { name: 'Account menu' })).toBeVisible();

  // Not offered the school until they have verified their address.
  await open(owner, `${base}/members`);
  await expect(field(owner, 'Transfer administration to').locator('option', { hasText: email })).toHaveCount(0);
  await verifyEmail(colleague.page, email);

  await open(owner, `${base}/members`);
  await field(owner, 'Transfer administration to').selectOption({ label: `Deputy Head (${email})` });
  await owner.getByRole('checkbox', { name: /keeps the administrator role/ }).uncheck();
  await owner.getByRole('button', { name: 'Offer the transfer' }).click();
  await expect(owner.getByText('Waiting for Deputy Head to accept')).toBeVisible();
  await owner.getByRole('button', { name: 'Cancel the transfer' }).click();
  await field(owner, 'Transfer administration to').selectOption({ label: `Deputy Head (${email})` });
  await owner.getByRole('checkbox', { name: /keeps the administrator role/ }).uncheck();
  await owner.getByRole('button', { name: 'Offer the transfer' }).click();
  await expect(owner.getByText('Waiting for Deputy Head to accept')).toBeVisible();

  await open(colleague.page, '/account');
  await expect(colleague.page.getByRole('list', { name: 'Administrator transfers' })).toContainText(school.name);
  await fitsTheScreen(colleague.page);
  await colleague.page.getByRole('button', { name: 'Accept' }).click();
  await expect(colleague.page.getByRole('list', { name: 'Administrator transfers' })).toHaveCount(0);

  await open(colleague.page, `${base}/members`);
  await expect(colleague.page.getByRole('listitem').filter({ hasText: email }).filter({ visible: true })).toContainText('Primary administrator');
  await fitsTheScreen(colleague.page);
  // The previous administrator chose not to keep the role.
  await open(owner, `${base}/members`);
  // Holding no role, they are now shown nothing of the school.
  await expect(owner.getByRole('heading', { name: 'This page could not be found.' })).toBeVisible();
  expect((await owner.request.get(`/api${base}/members`)).status()).toBe(403);

  for (const actor of [registrant, platform, colleague]) await actor.context.close();
});

test('a school’s administrator signs out to the school’s own page and recovers the password there', async ({ browser }) => {
  const { school, registrant } = await approvedSchool(browser);
  const { page, context } = registrant;
  const slug = new URL(page.url()).pathname.split('/')[1];
  const email = school.registrantEmail;
  const password = 'A-New-School-Password-6!';

  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(new RegExp(`/${slug}/login`));

  await page.getByRole('link', { name: 'Forgot your password?' }).click();
  await field(page, 'Email').fill(email);
  await page.getByRole('button', { name: 'Send the link' }).click();
  await expect(page.getByText('If an account exists for that address')).toBeVisible();
  await open(page, await emailedLink(email, '/reset-password'));
  await field(page, 'New password (12 characters or more)').fill(password);
  await field(page, 'Confirm new password').fill(password);
  await page.getByRole('button', { name: 'Change password' }).click();
  await expect(page).toHaveURL(new RegExp(`/${slug}/login\\?reason=reset`));

  // The platform's own sign-in page does not know a school's account.
  await context.clearCookies();
  await open(page, '/login');
  await field(page, 'Email').fill(email);
  await field(page, 'Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(alertOf(page)).toContainText('Invalid email or password.');
  await signIn(page, email, password, slug);
  await expect(page).toHaveURL(new RegExp(`/${slug}$`));
});
