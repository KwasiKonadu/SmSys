import { expect, test } from '@playwright/test';
import { aSchool, alertOf, newActor, PASSWORD, signIn, signUp, tag } from './support';

test.describe('anonymous visitors', () => {
  test('are sent to sign in from every protected screen, and can open the public ones', async ({ page }) => {
    for (const path of ['/', '/registrations', '/platform', '/platform/schools', '/platform/schools/new']) {
      await page.goto(path);
      await expect(page).toHaveURL(/\/login/);
      await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    }
    for (const [path, heading] of [
      ['/login', 'Sign in'],
      ['/register', 'Register your school'],
      ['/invitation', 'School invitation'],
    ]) {
      await page.goto(path);
      await expect(page.getByRole('heading', { name: heading })).toBeVisible();
    }
  });

  test('cannot reach platform or registration data through the API either', async ({ page }) => {
    await page.goto('/login');
    for (const path of ['/api/platform/dashboard', '/api/platform/registrations', '/api/registrations', '/api/auth/me']) {
      expect((await page.request.get(path)).status(), path).toBe(401);
    }
    const post = await page.request.post('/api/registrations', { data: {} });
    expect([401, 403]).toContain(post.status());
  });

  test('are told an invitation is not valid', async ({ page }) => {
    await page.goto('/invitation');
    await expect(page.getByText('This invitation is not valid')).toBeVisible();
    await page.goto('/invitation?token=' + 'x'.repeat(43));
    await expect(page.getByText('This invitation is not valid')).toBeVisible();
  });
});

test.describe('sign in', () => {
  test('validates the form and reports a wrong password without saying which part was wrong', async ({ page }) => {
    await page.goto('/login');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByText('Enter your email address')).toBeVisible();
    await expect(page.getByText('Enter your password')).toBeVisible();

    await page.getByLabel('Email').fill('not-an-email');
    await page.getByLabel('Password').fill('whatever');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByText('Enter a valid email address')).toBeVisible();

    await page.getByLabel('Email').fill('nobody@browser-test.example');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(alertOf(page)).toHaveText('Invalid email or password.');
  });

  test('shows progress while signing in, and a clear message when the server cannot be reached', async ({ page }) => {
    await page.goto('/login');
    await page.route('**/api/auth/login', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 700));
      await route.continue();
    });
    await page.getByLabel('Email').fill('nobody@browser-test.example');
    await page.getByLabel('Password').fill('whatever-password');
    await page.getByRole('button', { name: 'Sign in' }).click();
    const busy = page.getByRole('button', { name: 'Signing in…' });
    await expect(busy).toBeVisible();
    await expect(busy).toBeDisabled();
    await expect(alertOf(page)).toBeVisible();

    await page.unroute('**/api/auth/login');
    await page.route('**/api/auth/login', (route) => route.abort());
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(alertOf(page)).toContainText('Could not reach the server');
  });
});

test.describe('creating an account to register a school', () => {
  test('explains each problem, then signs the person in', async ({ page }) => {
    await page.goto('/register');
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByText('Enter your full name')).toBeVisible();
    await expect(page.getByText('Enter a valid email address')).toBeVisible();
    await expect(page.getByText('Use at least 12 characters')).toBeVisible();

    const email = `new.${tag()}@browser-test.example`;
    await page.getByLabel('Your full name').fill('New Person');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password (12 characters or more)').fill(PASSWORD);
    await page.getByLabel('Confirm password').fill(PASSWORD + 'x');
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByText('The passwords do not match')).toBeVisible();

    await page.getByLabel('Confirm password').fill(PASSWORD);
    await page.route('**/api/onboarding/accounts', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 700));
      await route.continue();
    });
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByRole('button', { name: 'Creating account…' })).toBeDisabled();
    await expect(page.getByRole('heading', { name: 'School registrations' })).toBeVisible();
    await expect(page.getByText('You have not registered a school yet.')).toBeVisible();
  });

  test('refuses an email that already has an account', async ({ browser }) => {
    const email = `taken.${tag()}@browser-test.example`;
    const first = await newActor(browser);
    await signUp(first.page, 'First Person', email);
    await first.context.close();

    const second = await newActor(browser);
    await second.page.goto('/register');
    await second.page.getByLabel('Your full name').fill('Second Person');
    await second.page.getByLabel('Email').fill(email);
    await second.page.getByLabel('Password (12 characters or more)').fill(PASSWORD);
    await second.page.getByLabel('Confirm password').fill(PASSWORD);
    await second.page.getByRole('button', { name: 'Create account' }).click();
    await expect(alertOf(second.page)).toContainText('already exists');
    await second.context.close();
  });

  test('a signed-in person is taken away from the sign-in and sign-up pages', async ({ page }) => {
    await signUp(page, 'Signed In Person', `in.${tag()}@browser-test.example`);
    await page.goto('/register');
    await expect(page).toHaveURL(/\/registrations$/);
    await page.goto('/login');
    await expect(page).toHaveURL(/\/$/);
  });
});

test.describe('platform screens for people who are not platform administrators', () => {
  test('show nothing, and offer no link to them', async ({ page }) => {
    const school = aSchool();
    await signUp(page, school.registrantName, school.registrantEmail);
    await expect(page.getByRole('link', { name: 'Platform administration' })).toHaveCount(0);

    for (const path of ['/platform', '/platform/schools', '/platform/schools/new']) {
      await page.goto(path);
      await expect(page.getByRole('heading', { name: 'Not available' })).toBeVisible();
      await expect(page.getByRole('navigation', { name: 'Platform' })).toHaveCount(0);
    }
    for (const path of ['/api/platform/dashboard', '/api/platform/registrations']) {
      expect((await page.request.get(path)).status(), path).toBe(403);
    }
  });

  test('cannot open anyone else’s registration, or a made-up one', async ({ browser }) => {
    const owner = await newActor(browser);
    const school = aSchool();
    await signUp(owner.page, school.registrantName, school.registrantEmail);
    await owner.page.getByRole('button', { name: 'Register a school' }).click();
    await owner.page.waitForURL(/\/registrations\/[0-9a-f-]{36}$/);
    const path = new URL(owner.page.url()).pathname;

    const stranger = await newActor(browser);
    await signUp(stranger.page, 'Stranger', `stranger.${tag()}@browser-test.example`);
    const response = await stranger.page.goto(path);
    await expect(stranger.page.getByRole('heading', { name: 'Untitled registration' })).toHaveCount(0);
    await expect(stranger.page.getByText(/could not be found|404/i).first()).toBeVisible();
    expect((await stranger.page.request.get(`/api${path}`)).status()).toBe(404);
    void response;

    await stranger.page.goto('/registrations/00000000-0000-0000-0000-000000000000');
    await expect(stranger.page.getByText(/could not be found|404/i).first()).toBeVisible();
    await owner.context.close();
    await stranger.context.close();
  });

  test('a platform administrator sees the platform area, and its navigation', async ({ page }) => {
    await signIn(page, process.env.E2E_ADMIN_EMAIL!, process.env.E2E_ADMIN_PASSWORD!);
    await page.getByRole('link', { name: 'Platform administration' }).click();
    await expect(page.getByRole('heading', { name: 'Schools', level: 1 })).toBeVisible();
    const nav = page.getByRole('navigation', { name: 'Platform' });
    await expect(nav.getByRole('link', { name: 'Schools' })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Registrations' })).toBeVisible();
    await nav.getByRole('link', { name: 'Registrations' }).click();
    await expect(page.getByRole('heading', { name: 'Schools and registrations' })).toBeVisible();
    await page.goto('/platform/schools/new');
    await expect(page.getByRole('heading', { name: 'Register a school', level: 1 })).toBeVisible();
  });
});
