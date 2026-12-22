import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';

export const PASSWORD = 'Correct-Horse-Battery-9!';

/** Short unique text, so scenarios sharing one database never collide. */
export const tag = () => Math.random().toString(36).slice(2, 8);

export const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from('browser test document\n'.repeat(20))]);
export const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]);

export const adminLogin = () => ({
  email: process.env.E2E_ADMIN_EMAIL!,
  password: process.env.E2E_ADMIN_PASSWORD!,
});

export interface Actor {
  context: BrowserContext;
  page: Page;
}

/** A separate browser profile, so each person has their own cookies. */
export async function newActor(browser: Browser): Promise<Actor> {
  const context = await browser.newContext();
  return { context, page: await context.newPage() };
}

/** At a school's own sign-in page when `school` (its address) is given; otherwise the platform's. */
export async function signIn(page: Page, email: string, password: string, school?: string) {
  await page.goto(school ? `/${school}/login` : '/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: 'Account menu' })).toBeVisible();
}

export async function signInAsAdmin(page: Page) {
  const { email, password } = adminLogin();
  await signIn(page, email, password);
}

/** The newest link of a kind sent to an address, read from the stand-in email gateway. */
export async function emailedLink(email: string, path: '/verify-email' | '/reset-password') {
  let found: string | undefined;
  await expect
    .poll(async () => {
      const sent = (await (await fetch(process.env.E2E_MAIL_URL!)).json()) as { to: string; text: string }[];
      found = sent
        .filter((m) => m.to === email)
        .flatMap((m) => m.text.match(new RegExp(`http\\S+${path}(?:\\?school=[a-z0-9-]+)?#token=[A-Za-z0-9_-]+`)) ?? [])
        .at(-1);
      return found;
    })
    .toBeTruthy();
  return found!;
}

/** Follows the verification link, as someone already signed in does from their inbox. */
export async function verifyEmail(page: Page, email: string) {
  await page.goto(await emailedLink(email, '/verify-email'));
  await page.getByRole('button', { name: 'Confirm my email address' }).click();
  await expect(page.getByText('Your email address is verified.')).toBeVisible();
}

/** Creates an account through the registration page and verifies it. Ends signed in, on the registrations list. */
export async function signUp(page: Page, fullName: string, email: string, password = PASSWORD) {
  await page.goto('/register');
  await page.getByLabel('Your full name').fill(fullName);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password (12 characters or more)').fill(password);
  await page.getByLabel('Confirm password').fill(password);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('heading', { name: 'School registrations' })).toBeVisible();
  await verifyEmail(page, email);
  await page.goto('/registrations');
}

export interface School {
  name: string;
  identifier: string;
  registrantName: string;
  registrantEmail: string;
  adminName: string;
  adminEmail: string;
}

export function aSchool(overrides: Partial<School> = {}): School {
  const t = tag();
  return {
    name: `Browser Test Academy ${t}`,
    identifier: `GES/2026/${t.toUpperCase()}`,
    registrantName: 'Ama Registrant',
    registrantEmail: `ama.${t}@browser-test.example`,
    adminName: 'Kwame Administrator',
    adminEmail: `kwame.${t}@browser-test.example`,
    ...overrides,
  };
}

/** Starts a new registration from the list, and returns its address. */
export async function startRegistration(page: Page) {
  await page.goto('/registrations');
  await page.getByRole('button', { name: 'Register a school' }).click();
  await page.waitForURL(/\/registrations\/[0-9a-f-]{36}$/);
  return new URL(page.url()).pathname;
}

/** Fills in every registration field the form asks for. Does not save. */
export async function fillDetails(page: Page, school: School) {
  await page.getByLabel('School name', { exact: true }).fill(school.name);
  await page.getByLabel('School type').selectOption('basic');
  await page.getByLabel('Ownership (optional)').selectOption('private');
  await page.getByLabel('Region (optional)').fill('Greater Accra');
  await page.getByLabel('District (optional)').fill('Accra Metropolitan');
  await page.getByLabel('Town or community (optional)').fill('Accra');
  await page.getByLabel('Address (optional)', { exact: true }).fill('12 Ring Road');
  await page.getByLabel('School phone').fill('+233 24 000 0000');
  await page.locator('#registrantName').fill(school.registrantName);
  await page.locator('#registrantRole').fill('Proprietor');
  await page.locator('#registrantEmail').fill(school.registrantEmail);
  await page.locator('#registrantPhone').fill('+233 20 000 0000');
  await page.locator('#adminName').fill(school.adminName);
  await page.locator('#adminEmail').fill(school.adminEmail);
  if ((await page.locator('#identifier-0').count()) === 0) {
    await page.getByRole('button', { name: 'Add a registration number' }).click();
  }
  await page.locator('#scheme-0').selectOption('gh.ges');
  await page.locator('#identifier-0').fill(school.identifier);
}

export async function uploadDocument(page: Page, type: string, name: string, mimeType: string, buffer: Buffer) {
  await page.locator('#document-type').selectOption(type);
  await page.locator('#document-file').setInputFiles({ name, mimeType, buffer });
  await page.getByRole('button', { name: 'Upload' }).click();
  await expect(page.getByRole('link', { name })).toBeVisible();
}

export async function uploadRequiredDocuments(page: Page, prefix = 'doc') {
  await uploadDocument(page, 'school_registration_certificate', `${prefix}-certificate.pdf`, 'application/pdf', PDF);
  await uploadDocument(page, 'representative_id', `${prefix}-id.png`, 'image/png', PNG);
}

/** A registrant's complete submission: sign up, fill in, upload, submit. Returns the registration's path. */
export async function submitNewRegistration(page: Page, school: School) {
  await signUp(page, school.registrantName, school.registrantEmail);
  const path = await startRegistration(page);
  await fillDetails(page, school);
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.getByText('Saved.')).toBeVisible();
  await uploadRequiredDocuments(page);
  await page.getByRole('button', { name: 'Submit for verification' }).click();
  await expect(page.getByText('Submitted', { exact: true })).toBeVisible();
  return path;
}

/** The platform page for a registration, found through the search the way a person would. */
export async function openInPlatform(page: Page, schoolName: string) {
  await page.goto('/platform/schools');
  await page.getByLabel('Search').fill(schoolName);
  await page.getByLabel('Search').press('Enter');
  await page.getByRole('link', { name: schoolName }).click();
  await expect(page.getByRole('heading', { name: schoolName, level: 1 })).toBeVisible();
}

/** Starts the review, then accepts every document. Leaves the page on the registration. */
export async function reviewAndAcceptDocuments(page: Page) {
  await page.getByRole('button', { name: 'Start review' }).click();
  // Documents are optional, so nothing waits for them; any that were sent are still accepted here.
  await expect(page.getByText('It can be approved.')).toBeVisible();
  await openTab(page, 'Verification');
  const accept = page.getByRole('button', { name: 'Accept', exact: true, disabled: false });
  for (let left = await accept.count(); left > 0; left--) {
    await accept.first().click();
    await expect(accept).toHaveCount(left - 1);
  }
}

/** A tab on a profile page. */
export const openTab = (page: Page, name: string) => page.getByRole('tab', { name, exact: true }).filter({ visible: true }).click();

/** The page's own alerts, not the framework's route announcer, which is also an alert. */
export const alertOf = (page: Page) => page.locator('[role="alert"]:not(#__next-route-announcer__)');

/** A field by its label, ignoring copies of the page that Next keeps hidden after navigation. */
export const field = (page: Page, label: string, options: { exact?: boolean } = { exact: true }) =>
  page.getByLabel(label, options).filter({ visible: true });

/**
 * A school approved with its registrant as primary administrator, set up for use:
 * returns the registrant (signed in) and the school's base path, `/schools/<id>`.
 */
export async function approvedSchool(browser: Browser, overrides: Partial<School> = {}) {
  const t = tag();
  const email = `owner.${t}@browser-test.example`;
  const school = aSchool({ name: `Configured School ${t}`, registrantName: 'Efua Proprietor', registrantEmail: email, adminName: 'Efua Proprietor', adminEmail: email, ...overrides });
  const registrant = await newActor(browser);
  const platform = await newActor(browser);

  await submitNewRegistration(registrant.page, school);
  await signInAsAdmin(platform.page);
  await openInPlatform(platform.page, school.name);
  await reviewAndAcceptDocuments(platform.page);
  await platform.page.getByRole('button', { name: 'Approve…' }).click();
  await platform.page.getByRole('radio', { name: /The registrant: Efua Proprietor/ }).check();
  await platform.page.getByRole('button', { name: 'Approve and appoint' }).click();
  await expect(platform.page.getByText('now administers the school.')).toBeVisible();

  // Their school is their home.
  await registrant.page.goto('/');
  await expect(registrant.page.getByRole('heading', { name: 'School setup' })).toBeVisible();
  const base = schoolPath(registrant.page);
  return { school, registrant, platform, base };
}

/** Does what an administrator does to finish setup, through the screens. */
export async function finishSetupSteps(page: Page, base: string) {
  await open(page, `${base}/settings`);
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByText('Settings saved.')).toBeVisible();

  await open(page, `${base}/academic-years`);
  await field(page, 'Starts').fill('2026-09-01');
  await field(page, 'Ends').fill('2027-07-31');
  await page.getByRole('button', { name: 'Add academic year' }).click();
  await page.getByRole('link', { name: '2026/2027' }).click();
  await field(page, 'Period name').fill('Term 1');
  await field(page, 'Starts').last().fill('2026-09-01');
  await field(page, 'Ends').last().fill('2026-12-15');
  await page.getByRole('button', { name: 'Add period' }).click();
  await expect(page.getByRole('list', { name: 'Periods' }).getByText('Term 1')).toBeVisible();
  await page.getByRole('button', { name: 'Activate' }).click();
  await expect(page.getByText('Active', { exact: true }).first()).toBeVisible();

  await open(page, `${base}/structure`);
  await page.getByRole('button', { name: 'Add tier', exact: true }).click();
  await page.getByLabel('Tier name').fill('Grade');
  await page.getByLabel('Repeat every year').uncheck();
  await page.getByRole('button', { name: 'Save tier' }).click();
  await page.getByRole('button', { name: 'Add grade', exact: true }).click();
  await page.getByLabel('Grade name').fill('Grade 1');
  await page.getByRole('button', { name: 'Save grade' }).click();
  await expect(page.getByRole('table', { name: 'Grades' }).getByRole('cell', { name: 'Grade 1', exact: true })).toBeVisible();
}

/** Opens a school from the home page, the way its administrator would, and returns its base path. */
export async function openSchool(page: Page, schoolName: string) {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'School setup' })).toBeVisible();
  await expect(page.getByText(schoolName).filter({ visible: true }).first()).toBeVisible();
  return schoolPath(page);
}

/**
 * The school's base path for this page, written `/schools/<address>`: the form the API takes, and one the
 * web app redirects to `/<address>`.
 */
const schoolPath = (page: Page) => `/schools/${new URL(page.url()).pathname.split('/')[1]}`;

/** The signed-in person's CSRF token, for requests made outside the page's own forms. */
export async function csrf(page: Page) {
  return (await (await page.request.get('/api/auth/me')).json()).csrfToken as string;
}

/** Opens a page and waits until it is interactive: forms typed into before hydration lose their input. */
export async function open(page: Page, path: string) {
  await page.goto(path);
  await page.waitForLoadState('networkidle');
}
