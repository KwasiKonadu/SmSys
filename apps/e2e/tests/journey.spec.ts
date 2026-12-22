import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import {
  openTab,
  type Actor,
  alertOf,
  aSchool,
  csrf,
  fillDetails,
  newActor,
  openInPlatform,
  PASSWORD,
  PDF,
  PNG,
  reviewAndAcceptDocuments,
 
  signInAsAdmin,
  finishSetupSteps,
  openSchool,
  signUp,
  startRegistration,
  uploadDocument,
  uploadRequiredDocuments, verifyEmail
} from './support';

/**
 * One school from first sign-up to suspension, with three people in three
 * separate browser profiles: the registrant, a platform administrator, and the
 * school administrator the platform invites.
 */
test.describe.configure({ mode: 'serial' });

const school = aSchool();
let registrant: Actor;
let admin: Actor;
let invitee: Actor;
let registrationPath = '';
let registrationId = '';
let invitationLink = '';

test.beforeAll(async ({ browser }) => {
  registrant = await newActor(browser);
  admin = await newActor(browser);
  invitee = await newActor(browser);
});
test.afterAll(async () => {
  await Promise.all([registrant, admin, invitee].map((actor) => actor?.context.close()));
});

test.describe('registrant: drafting', () => {
  test('creates an account and starts a draft', async () => {
    const { page } = registrant;
    await signUp(page, school.registrantName, school.registrantEmail);
    registrationPath = await startRegistration(page);
    registrationId = registrationPath.split('/').pop()!;
    await expect(page.getByRole('heading', { name: 'Untitled registration', level: 1 })).toBeVisible();
    await expect(page.getByText('Draft', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Submit for verification' })).toBeVisible();
  });

  test('saves a partly filled draft, and it is there after a reload', async () => {
    const { page } = registrant;
    await page.getByLabel('School name', { exact: true }).fill(school.name);
    await page.getByLabel('School type').selectOption('basic');
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(page.getByText('Saved.')).toBeVisible();
    await page.reload();
    await expect(page.getByRole('heading', { name: school.name, level: 1 })).toBeVisible();
    await expect(page.getByLabel('School type')).toHaveValue('basic');
  });

  test('shows the server’s complaint next to the field it concerns', async () => {
    const { page } = registrant;
    await page.getByLabel('School phone').fill('call me');
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(page.getByText('Enter a valid phone number')).toBeVisible();
    await expect(alertOf(page)).toContainText('Check the highlighted fields.');
    await expect(page.getByLabel('School phone')).toHaveAttribute('aria-invalid', 'true');
  });

  test('shows progress while saving', async () => {
    const { page } = registrant;
    await fillDetails(page, school);
    await page.route('**/api/registrations/*', async (route) => {
      if (route.request().method() === 'PATCH') await new Promise((resolve) => setTimeout(resolve, 700));
      await route.continue();
    });
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(page.getByRole('button', { name: 'Saving…' })).toBeDisabled();
    await expect(page.getByText('Saved.')).toBeVisible();
    await page.unroute('**/api/registrations/*');
  });

  test('lists exactly what is still needed when submitting too early', async () => {
    const { page } = registrant;
    const phone = page.getByLabel('School phone');
    const kept = await phone.inputValue();
    await phone.fill('');
    await page.getByRole('button', { name: 'Submit for verification' }).click();
    const notice = page.getByText('This registration is not complete yet. Still needed:');
    await expect(notice).toBeVisible();
    await expect(page.getByRole('listitem').filter({ hasText: 'School phone' })).toBeVisible();
    // Documents are optional, so none is asked for.
    await expect(page.getByText(/^Document: /)).toHaveCount(0);
    await phone.fill(kept);
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(page.getByText('Saved', { exact: false }).first()).toBeVisible();
    await expect(page.getByText('Draft', { exact: true })).toBeVisible();
  });
});

test.describe('registrant: documents', () => {
  test('checks the choice and the file before uploading', async () => {
    const { page } = registrant;
    await page.getByRole('button', { name: 'Upload' }).click();
    await expect(page.getByText('Choose what kind of document this is')).toBeVisible();

    await page.locator('#document-type').selectOption('other');
    await page.getByRole('button', { name: 'Upload' }).click();
    await expect(page.getByText('Choose a file')).toBeVisible();

    await page.locator('#document-file').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
    await page.getByRole('button', { name: 'Upload' }).click();
    await expect(page.getByText('Upload a PDF, PNG or JPEG file')).toBeVisible();
  });

  test('the server refuses a file that is not what it claims to be', async () => {
    const { page } = registrant;
    await page.locator('#document-type').selectOption('other');
    await page.locator('#document-file').setInputFiles({ name: 'fake.png', mimeType: 'image/png', buffer: Buffer.from('<html>not an image</html>') });
    await page.getByRole('button', { name: 'Upload' }).click();
    await expect(page.getByText('The file does not match its declared type')).toBeVisible();
    await expect(page.getByRole('link', { name: 'fake.png' })).toHaveCount(0);
  });

  test('uploads supporting documents and shows their progress', async () => {
    const { page } = registrant;
    await page.route('**/api/registrations/*/documents?*', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 600));
      await route.continue();
    });
    await page.locator('#document-type').selectOption('school_registration_certificate');
    await page.locator('#document-file').setInputFiles({ name: 'doc-certificate.pdf', mimeType: 'application/pdf', buffer: PDF });
    await page.getByRole('button', { name: 'Upload' }).click();
    await expect(page.getByRole('button', { name: 'Uploading…' })).toBeDisabled();
    await expect(page.getByRole('link', { name: 'doc-certificate.pdf' })).toBeVisible();
    await page.unroute('**/api/registrations/*/documents?*');

    await uploadDocument(page, 'representative_id', 'doc-id.png', 'image/png', PNG);
    await expect(page.getByRole('link', { name: 'doc-id.png' })).toBeVisible();
    await expect(page.getByText('Documents are optional.')).toBeVisible();
  });

  test('gets the same bytes back when downloading', async () => {
    const { page } = registrant;
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('link', { name: 'doc-certificate.pdf' }).click(),
    ]);
    expect(download.suggestedFilename()).toBe('doc-certificate.pdf');
    expect(Buffer.compare(await readFile((await download.path())!), PDF)).toBe(0);
  });

  test('submits, after which the registration can no longer be edited', async () => {
    const { page } = registrant;
    await page.getByRole('button', { name: 'Submit for verification' }).click();
    await expect(page.getByText('Submitted', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save draft' })).toHaveCount(0);
    await expect(page.getByLabel('School name', { exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Upload' })).toHaveCount(0);
    await expect(page.getByText('Verification history')).toBeVisible();
  });
});

test.describe('platform administrator: review', () => {
  test('signs in and sees the submission on the dashboard', async () => {
    const { page } = admin;
    await signInAsAdmin(page);
    await page.getByRole('link', { name: 'Platform administration' }).click();
    await expect(page.getByRole('heading', { name: 'Schools', level: 1 })).toBeVisible();
    // The review queue is on the administrator's home page.
    await page.getByRole('link', { name: 'Home' }).click();
    await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible();
    const waiting = page.getByRole('link', { name: /Awaiting review/ });
    await expect(waiting).toBeVisible();
    await expect(page.getByText(`Longest waiting:`)).toBeVisible();
    await waiting.click();
    await expect(page).toHaveURL(/stage=SUBMITTED/);
    await expect(page.getByRole('link', { name: school.name })).toBeVisible();
  });

  test('searches and filters the list', async () => {
    const { page } = admin;
    await page.goto('/platform/schools');
    await page.getByLabel('Search').fill(school.identifier);
    await page.getByLabel('Search').press('Enter');
    await expect(page.getByRole('link', { name: school.name })).toBeVisible();

    await page.getByLabel('Search').fill('no school has this name');
    await page.getByLabel('Search').press('Enter');
    await expect(page.getByText('Nothing matches.')).toBeVisible();

    await page.goto(`/platform/schools?q=${encodeURIComponent(school.name)}&stage=REJECTED`);
    await expect(page.getByText('Nothing matches.')).toBeVisible();
    await page.goto(`/platform/schools?q=${encodeURIComponent(school.name)}&stage=SUBMITTED&country=GH&schoolType=basic`);
    await expect(page.getByRole('link', { name: school.name })).toBeVisible();
  });

  test('starts the review and is told nothing holds approval back', async () => {
    const { page } = admin;
    await openInPlatform(page, school.name);
    await expect(page.getByRole('heading', { name: 'Decision' })).toBeVisible();
    await page.getByRole('button', { name: 'Start review' }).click();
    await expect(page.getByText('It can be approved.')).toBeVisible();
    await expect(page.getByText('In review', { exact: true }).first()).toBeVisible();
  });

  test('checks the registration number', async () => {
    const { page } = admin;
    await openTab(page, 'Verification');
    const row = page.locator('li', { hasText: school.identifier });
    await row.getByRole('button', { name: 'Verified' }).click();
    await expect(row.getByText('verified', { exact: true })).toBeVisible();
    await expect(row.getByText(/Checked .* by Platform Admin/)).toBeVisible();
  });

  test('decides on each document, and must say why when rejecting', async () => {
    const { page } = admin;
    const certificate = page.locator('li', { hasText: 'doc-certificate.pdf' });
    await certificate.getByRole('button', { name: 'Accept', exact: true }).click();
    await expect(certificate.getByText('accepted', { exact: true })).toBeVisible();

    const id = page.locator('li', { hasText: 'doc-id.png' });
    await id.getByRole('button', { name: 'Reject', exact: true }).click();
    await id.getByRole('button', { name: 'Confirm rejection' }).click();
    await expect(page.getByText('Say what is wrong with a rejected document')).toBeVisible();
    await expect(id.getByText('rejected', { exact: true })).toHaveCount(0);

    await id.getByLabel('Why is this document rejected?').fill('The photo is too blurred to read');
    await id.getByRole('button', { name: 'Confirm rejection' }).click();
    await expect(id.getByText('rejected', { exact: true })).toBeVisible();
    await expect(id.getByText(/The photo is too blurred to read/)).toBeVisible();
    await expect(id.getByText(/\(Platform Admin\)/)).toBeVisible();
  });

  test('downloads a submitted document through the application', async () => {
    const { page } = admin;
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('link', { name: 'doc-certificate.pdf' }).click(),
    ]);
    expect(Buffer.compare(await readFile((await download.path())!), PDF)).toBe(0);
  });

  test('returns the registration for correction, and must give a reason', async () => {
    const { page } = admin;
    await page.getByRole('button', { name: 'Return for correction…' }).click();
    await page.getByRole('button', { name: 'Return to registrant' }).click();
    await expect(alertOf(page)).toBeVisible();

    await page.getByLabel('What must the registrant correct?').fill('Please upload a clearer photo of your ID');
    await page.getByRole('button', { name: 'Return to registrant' }).click();
    await expect(page.getByText(/Returned to the registrant for correction: Please upload a clearer photo of your ID/)).toBeVisible();
  });
});

test.describe('registrant: correction and resubmission', () => {
  test('sees what to correct, replaces the document and resubmits', async () => {
    const { page } = registrant;
    await page.goto(registrationPath);
    const notice = page.getByRole('status').filter({ hasText: 'Corrections needed:' });
    await expect(notice).toContainText('Please upload a clearer photo of your ID');
    await expect(page.getByText('Returned for correction', { exact: true })).toBeVisible();

    // The platform's note about the document is visible, and the form is editable again.
    const id = page.locator('li', { hasText: 'doc-id.png' });
    await expect(id.getByText(/The photo is too blurred to read/)).toBeVisible();
    await expect(page.getByLabel('School name', { exact: true })).toBeEnabled();
    await id.getByRole('button', { name: 'Remove' }).click();
    await expect(page.getByRole('link', { name: 'doc-id.png' })).toHaveCount(0);

    await uploadDocument(page, 'representative_id', 'doc-id-clear.png', 'image/png', Buffer.concat([PNG, Buffer.from('clearer')]));
    await page.getByRole('button', { name: 'Resubmit for verification' }).click();
    await expect(page.getByText('Submitted', { exact: true })).toBeVisible();
    await expect(page.getByText(/Submission 1, .*returned/)).toBeVisible();
    await expect(page.getByText(/Submission 2, .*waiting for a decision/)).toBeVisible();
  });
});

test.describe('platform administrator: approval with an invited administrator', () => {
  test('reviews the corrected submission and approves it', async () => {
    const { page } = admin;
    await openInPlatform(page, school.name);
    await openTab(page, 'History');
    await expect(page.getByRole('heading', { name: 'Submissions' })).toBeVisible();
    await openTab(page, 'Overview');
    await reviewAndAcceptDocuments(page);

    await page.getByRole('button', { name: 'Approve…' }).click();
    // The registration proposed someone other than the registrant, so that is the default.
    await expect(page.getByLabel('Full name').first()).toHaveValue(school.adminName);
    await expect(page.getByLabel('Email').first()).toHaveValue(school.adminEmail);
    await page.getByRole('button', { name: 'Approve and appoint' }).click();

    await expect(page.getByText(`Give this link to ${school.adminName}`)).toBeVisible();
    invitationLink = await page.getByLabel('Invitation link').inputValue();
    expect(invitationLink).toMatch(/\/invitation\?token=[A-Za-z0-9_-]{40,}$/);
    await expect(page.getByRole('heading', { name: school.name, level: 1 })).toBeVisible();
    await expect(page.getByText('Approved', { exact: true }).first()).toBeVisible();
  });

  test('shows the link only once', async () => {
    const { page } = admin;
    await page.reload();
    await expect(page.getByLabel('Invitation link')).toHaveCount(0);
    const token = new URL(invitationLink).searchParams.get('token')!;
    expect(await page.content()).not.toContain(token);
    await openTab(page, 'Administration');
    await expect(page.getByText(`Invited: ${school.adminName}`)).toBeVisible();
    await expect(page.getByText('Nobody has taken up the school yet.')).toBeVisible();
  });

  test('the registrant was not made a member of the school', async () => {
    const { page } = registrant;
    await page.goto('/');
    await expect(page.getByText('You are not a member of any school yet.')).toBeVisible();
  });
});

test.describe('invited administrator', () => {
  test('checks the password before creating the account', async () => {
    const { page } = invitee;
    await page.goto(new URL(invitationLink).pathname + new URL(invitationLink).search);
    await expect(page.getByText(`administer ${school.name}`)).toBeVisible();
    // The secret is not left in the address bar or the history.
    await expect(page).toHaveURL(/\/invitation$/);

    await page.getByLabel('Choose a password (12 characters or more)').fill('short');
    await page.getByLabel('Confirm password').fill('short');
    await page.getByRole('button', { name: 'Create my account and take up the school' }).click();
    await expect(page.getByText('Use at least 12 characters')).toBeVisible();

    await page.getByLabel('Choose a password (12 characters or more)').fill(PASSWORD);
    await page.getByLabel('Confirm password').fill(PASSWORD + '!');
    await page.getByRole('button', { name: 'Create my account and take up the school' }).click();
    await expect(page.getByText('The passwords do not match')).toBeVisible();
  });

  test('creates the account, signs in and reaches the school', async () => {
    const { page } = invitee;
    await page.getByLabel('Confirm password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Create my account and take up the school' }).click();
    // Setting the password signs them in; in this run email works, so the address is still to be verified.
    await expect(page.getByRole('heading', { name: `Welcome, ${school.adminName}` })).toBeVisible();
    await expect(page.getByText('Your email address is not verified.')).toBeVisible();
    await verifyEmail(page, school.adminEmail);
    // Once verified, their school is their home.
    await openSchool(page, school.name);
  });

  test('cannot use the same invitation again', async () => {
    const { page } = invitee;
    const other = await page.context().browser()!.newContext();
    const second = await other.newPage();
    await second.goto(new URL(invitationLink).pathname + new URL(invitationLink).search);
    await expect(second.getByText('This invitation is not valid')).toBeVisible();
    await other.close();
  });

  test('has no access to platform administration', async () => {
    const { page } = invitee;
    await expect(page.getByRole('link', { name: 'Platform administration' })).toHaveCount(0);
    await page.goto('/platform');
    await expect(page.getByRole('heading', { name: 'Not available' })).toBeVisible();
    expect((await page.request.get('/api/platform/dashboard')).status()).toBe(403);
    await page.goto(`/platform/schools/${registrationId}`);
    await expect(page.getByRole('heading', { name: 'Not available' })).toBeVisible();
    expect((await page.request.get(`/api/platform/registrations/${registrationId}`)).status()).toBe(403);
  });
});

test.describe('platform administrator: school lifecycle', () => {
  test('sees the school in setup with its administrator, and cannot open it while required setup is missing', async () => {
    const { page } = admin;
    await page.goto(`/platform/schools/${registrationId}`);
    await expect(page.getByText('Setup in progress', { exact: true }).first()).toBeVisible();
    await openTab(page, 'Administration');
    await expect(page.getByText(`${school.adminName} (${school.adminEmail})`).filter({ visible: true }).first()).toBeVisible();
    await expect(page.getByText('The primary administrator has taken up the school')).toBeVisible();
    await expect(page.getByText('School profile confirmed')).toBeVisible();
    await expect(page.getByText('Subjects are set up')).toBeVisible();
    await expect(page.getByText('Recommended', { exact: true })).toBeVisible();

    await expect(page.getByRole('button', { name: 'Mark operational' })).toBeDisabled();
    const detail = await (await page.request.get(`/api/platform/registrations/${registrationId}`)).json();
    const refused = await page.request.post(`/api/platform/schools/${detail.school.id}/operational`, {
      data: {},
      headers: { 'X-CSRF-Token': await csrf(page), Origin: process.env.E2E_BASE_URL! },
    });
    expect(refused.status()).toBe(409);
    expect((await refused.json()).code).toBe('SETUP_INCOMPLETE');
  });

  test('the school administrator finishes setup, then the platform marks the school operational', async () => {
    const base = await openSchool(invitee.page, school.name);
    await finishSetupSteps(invitee.page, base);
    await invitee.page.goto(`${base}?setup`);
    await expect(invitee.page.getByText('Everything required is done. The school can be opened.')).toBeVisible();

    const { page } = admin;
    await page.goto(`/platform/schools/${registrationId}`);
    await openTab(page, 'Administration');
    await page.getByRole('button', { name: 'Mark operational' }).click();
    await expect(page.getByText('Operational', { exact: true }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Mark operational' })).toHaveCount(0);
  });

  test('suspends the school, and must say why', async () => {
    const { page } = admin;
    await page.getByRole('button', { name: 'Suspend…' }).click();
    await page.getByRole('button', { name: 'Suspend school' }).click();
    await expect(alertOf(page)).toBeVisible();

    await page.getByLabel('Why is the school being suspended?').fill('Verification documents are being queried');
    await page.getByRole('button', { name: 'Suspend school' }).click();
    await expect(page.getByText(/Suspended: Verification documents are being queried/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Reactivate…' })).toBeVisible();
  });

  test('a suspended school is closed to its administrator, with the reason shown', async () => {
    const { page } = invitee;
    await page.goto('/');
    await expect(page.getByText(/Suspended: access is closed/)).toBeVisible();

    const access = await (await page.request.get('/api/auth/me/access')).json();
    const schoolId = access.schools[0].school.id as string;
    expect(access.schools[0].school.status).toBe('SUSPENDED');
    const overview = await page.request.get(`/api/schools/${schoolId}/overview`);
    expect(overview.status()).toBe(403);
    expect(await overview.json()).toMatchObject({ code: 'SCHOOL_SUSPENDED' });
  });

  test('reactivation restores access without recreating anything', async () => {
    const { page } = admin;
    await page.getByRole('button', { name: 'Reactivate…' }).click();
    await page.getByRole('button', { name: 'Reactivate school' }).click();
    await expect(page.getByText('Operational', { exact: true }).first()).toBeVisible();
    await expect(page.getByText(/Suspended: Verification/)).toHaveCount(0);

    const member = invitee.page;
    await member.goto('/');
    await expect(member.getByText(school.name).filter({ visible: true }).first()).toBeVisible();
    await expect(member.getByText(/Suspended: access is closed/)).toHaveCount(0);
    const access = await (await member.request.get('/api/auth/me/access')).json();
    expect((await member.request.get(`/api/schools/${access.schools[0].school.id}/overview`)).status()).toBe(200);
  });

  test('keeps a complete history, with who did what', async () => {
    const { page } = admin;
    await page.goto(`/platform/schools/${registrationId}`);
    await openTab(page, 'History');
    const history = page.locator('section', { has: page.getByRole('heading', { name: 'History' }) });
    for (const [what, who] of [
      ['Registration started', 'Ama Registrant'],
      ['Submitted for verification', 'Ama Registrant'],
      ['Document uploaded', 'Ama Registrant'],
      ['Review started', 'Platform Admin'],
      ['Document reviewed', 'Platform Admin'],
      ['Returned for correction', 'Platform Admin'],
      ['Approved', 'Platform Admin'],
      ['Primary administrator appointed', 'Platform Admin'],
      ['Primary administrator took up the school', school.adminName],
      ['School status changed', 'Platform Admin'],
    ]) {
      await expect(history.locator('li', { hasText: what }).filter({ hasText: `by ${who}` }).first(), `${what} by ${who}`).toBeVisible();
    }
    await expect(history.getByText('suspended').first()).toBeVisible();
  });

  test('the platform dashboard now counts the operational school', async () => {
    const { page } = admin;
    await page.goto('/');
    const operational = page.getByRole('link', { name: /Operational/ });
    await expect(operational).toBeVisible();
    await operational.click();
    await expect(page.getByRole('link', { name: school.name })).toBeVisible();
  });
});

test('signing out ends the session', async () => {
  const { page } = invitee;
  await page.goto('/');
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login/);
  await page.goto('/');
  await expect(page).toHaveURL(/\/login/);
  expect((await page.request.get('/api/auth/me')).status()).toBe(401);
});
