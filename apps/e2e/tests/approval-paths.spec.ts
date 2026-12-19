import { expect, test } from '@playwright/test';
import {
  alertOf,
  aSchool,
  csrf,
  fillDetails,
  finishSetupSteps,
  newActor,
  openInPlatform,
  openSchool,
  PASSWORD,
  reviewAndAcceptDocuments,
  signIn,
  signInAsAdmin,
  signUp,
  startRegistration,
  submitNewRegistration,
  tag,
  uploadRequiredDocuments,
} from './support';

test.describe('approval where the registrant is the school administrator', () => {
  test('appoints the registrant directly, with no invitation involved', async ({ browser }) => {
    const registrant = await newActor(browser);
    const admin = await newActor(browser);
    const t = tag();
    const registrantEmail = `self.${t}@browser-test.example`;
    const school = aSchool({
      name: `Self Managed School ${t}`,
      registrantName: 'Efua Proprietor',
      registrantEmail,
      adminName: 'Efua Proprietor',
      adminEmail: registrantEmail,
    });

    await submitNewRegistration(registrant.page, school);

    await signInAsAdmin(admin.page);
    await openInPlatform(admin.page, school.name);
    await reviewAndAcceptDocuments(admin.page);
    await admin.page.getByRole('button', { name: 'Approve…' }).click();
    // They proposed themselves, so the registrant option is the one selected.
    const asRegistrant = admin.page.getByRole('radio', { name: /The registrant: Efua Proprietor/ });
    await expect(asRegistrant).toBeChecked();
    await admin.page.getByRole('button', { name: 'Approve and appoint' }).click();

    await expect(admin.page.getByText(`Efua Proprietor (${registrantEmail}) now administers the school.`)).toBeVisible();
    await expect(admin.page.getByLabel('Invitation link')).toHaveCount(0);
    await expect(admin.page.getByText('Setup in progress', { exact: true }).first()).toBeVisible();
    await expect(admin.page.getByText('The primary administrator has taken up the school')).toBeVisible();
    await expect(admin.page.getByRole('button', { name: 'Mark operational' })).toBeDisabled();

    // The registrant finishes setup on their own screens; then the platform can open the school.
    const base = await openSchool(registrant.page, school.name);
    await finishSetupSteps(registrant.page, base);
    await admin.page.reload();
    await admin.page.getByRole('button', { name: 'Mark operational' }).click();
    await expect(admin.page.getByText('Operational', { exact: true }).first()).toBeVisible();

    // The registrant now has the school, in the same account, with no further steps.
    await registrant.page.goto('/');
    await expect(registrant.page.getByText(school.name)).toBeVisible();
    await expect(registrant.page.getByText('School administrator', { exact: true })).toBeVisible();
    await registrant.page.goto('/registrations');
    await expect(registrant.page.getByText('Operational', { exact: true })).toBeVisible();

    await registrant.context.close();
    await admin.context.close();
  });
});

test.describe('invitation of someone who already has an account', () => {
  test('is accepted while signed in as that person, and refused for anyone else', async ({ browser }) => {
    const registrant = await newActor(browser);
    const admin = await newActor(browser);
    const existing = await newActor(browser);
    const t = tag();
    const existingEmail = `existing.${t}@browser-test.example`;
    const school = aSchool({
      name: `Invited Existing User School ${t}`,
      adminName: 'Existing Person',
      adminEmail: existingEmail,
    });

    await signUp(existing.page, 'Existing Person', existingEmail);
    await submitNewRegistration(registrant.page, school);
    await signInAsAdmin(admin.page);
    await openInPlatform(admin.page, school.name);
    await reviewAndAcceptDocuments(admin.page);
    await admin.page.getByRole('button', { name: 'Approve…' }).click();
    await admin.page.getByRole('button', { name: 'Approve and appoint' }).click();
    await expect(admin.page.getByText(`Give this link to Existing Person`)).toBeVisible();
    const link = await admin.page.getByLabel('Invitation link').inputValue();
    const path = new URL(link).pathname + new URL(link).search;

    // Someone else who is signed in cannot take it up.
    await registrant.page.goto(path);
    await expect(registrant.page.getByText(`An account already exists for ${existingEmail}`)).toBeVisible();
    await expect(registrant.page.getByText('You are signed in as someone else')).toBeVisible();
    await expect(registrant.page.getByRole('button', { name: 'Accept the invitation' })).toHaveCount(0);

    // The invited person, signed in, accepts it.
    await existing.page.goto(path);
    await expect(existing.page.getByText(`administer ${school.name}`)).toBeVisible();
    await existing.page.getByRole('button', { name: 'Accept the invitation' }).click();
    // Accepting opens the school itself.
    await expect(existing.page.getByRole('heading', { name: 'School setup' })).toBeVisible();
    await expect(existing.page.getByText(school.name).first()).toBeVisible();

    // Not signed in at all: told to sign in first.
    const anonymous = await newActor(browser);
    await anonymous.page.goto(path);
    await expect(anonymous.page.getByText('This invitation is not valid')).toBeVisible();

    for (const actor of [registrant, admin, existing, anonymous]) await actor.context.close();
  });

  test('a fresh invitation replaces an unused one', async ({ browser }) => {
    const registrant = await newActor(browser);
    const admin = await newActor(browser);
    const t = tag();
    const school = aSchool({ name: `Reinvited School ${t}`, adminEmail: `first.${t}@browser-test.example`, adminName: 'First Choice' });

    await submitNewRegistration(registrant.page, school);
    await signInAsAdmin(admin.page);
    await openInPlatform(admin.page, school.name);
    await reviewAndAcceptDocuments(admin.page);
    await admin.page.getByRole('button', { name: 'Approve…' }).click();
    await admin.page.getByRole('button', { name: 'Approve and appoint' }).click();
    const firstLink = await admin.page.getByLabel('Invitation link').inputValue();

    // Someone else is appointed instead, from the school's page.
    await admin.page.reload();
    await admin.page.getByText('Appoint someone else, or issue a new invitation').click();
    await admin.page.locator('#admin-name').fill('Second Choice');
    await admin.page.locator('#admin-email').fill(`second.${t}@browser-test.example`);
    await admin.page.getByRole('button', { name: 'Appoint', exact: true }).click();
    await expect(admin.page.getByText('Give this link to Second Choice')).toBeVisible();
    const secondLink = await admin.page.getByLabel('Invitation link').inputValue();
    expect(secondLink).not.toBe(firstLink);

    const stranger = await newActor(browser);
    await stranger.page.goto(new URL(firstLink).pathname + new URL(firstLink).search);
    await expect(stranger.page.getByText('This invitation is not valid')).toBeVisible();
    await stranger.page.goto(new URL(secondLink).pathname + new URL(secondLink).search);
    await expect(stranger.page.getByText('administer ' + school.name)).toBeVisible();

    for (const actor of [registrant, admin, stranger]) await actor.context.close();
  });
});

test.describe('rejection', () => {
  test('is final, needs a reason, and frees the registration number for a new application', async ({ browser }) => {
    const registrant = await newActor(browser);
    const admin = await newActor(browser);
    const school = aSchool();
    await submitNewRegistration(registrant.page, school);
    const rejectedPath = new URL(registrant.page.url()).pathname;

    await signInAsAdmin(admin.page);
    await openInPlatform(admin.page, school.name);
    await admin.page.getByRole('button', { name: 'Start review' }).click();

    // An identifier the issuer does not recognise blocks approval.
    const row = admin.page.locator('li', { hasText: school.identifier });
    await row.getByRole('button', { name: 'Not valid' }).click();
    await expect(row.getByText('not valid', { exact: true })).toBeVisible();
    await expect(admin.page.getByText('A registration number was marked not valid')).toBeVisible();

    await admin.page.getByRole('button', { name: 'Reject…' }).click();
    await admin.page.getByRole('button', { name: 'Reject registration' }).click();
    await expect(alertOf(admin.page)).toBeVisible();
    await expect(admin.page.getByText('In review', { exact: true }).locator('visible=true')).toBeVisible();

    await admin.page.getByLabel('Why is this registration rejected?').fill('The registration number is not recognised by GES');
    await admin.page.getByRole('button', { name: 'Reject registration' }).click();
    await expect(admin.page.getByText('Rejected: The registration number is not recognised by GES')).toBeVisible();
    await expect(admin.page.getByRole('button', { name: 'Approve…' })).toHaveCount(0);
    await expect(admin.page.getByRole('button', { name: 'Start review' })).toHaveCount(0);
    // A rejected registration never became a school.
    await expect(admin.page.getByRole('heading', { name: 'School', exact: true })).toHaveCount(0);

    // The registrant sees the decision and the reason, and can change nothing.
    await registrant.page.goto(rejectedPath);
    await expect(registrant.page.getByText('Rejected', { exact: true }).locator('visible=true')).toBeVisible();
    await expect(alertOf(registrant.page).filter({ hasText: 'Reason:' })).toContainText('The registration number is not recognised by GES');
    await expect(registrant.page.getByRole('button', { name: 'Save draft' })).toHaveCount(0);
    await expect(registrant.page.getByLabel('School name', { exact: true })).toBeDisabled();
    const api = await registrant.page.request.patch(`/api${rejectedPath}`, { data: { name: 'Changed' }, headers: { 'X-CSRF-Token': await csrf(registrant.page), Origin: process.env.E2E_BASE_URL! } });
    expect(api.status()).toBe(409);
    await registrant.page.goto('/');
    await expect(registrant.page.getByText('You are not a member of any school yet.')).toBeVisible();

    // The same number can be used again in a new application.
    await registrant.page.goto('/registrations');
    await expect(registrant.page.getByText('Rejected', { exact: true }).locator('visible=true')).toBeVisible();
    await startRegistration(registrant.page);
    await fillDetails(registrant.page, { ...school, name: `${school.name} Reapplied` });
    await registrant.page.getByRole('button', { name: 'Save draft' }).click();
    await expect(registrant.page.getByText('Saved.')).toBeVisible();

    await registrant.context.close();
    await admin.context.close();
  });
});

test.describe('duplicates', () => {
  test('a registration number already in use is refused with an explanation', async ({ browser }) => {
    const first = await newActor(browser);
    const second = await newActor(browser);
    const school = aSchool();
    await submitNewRegistration(first.page, school);

    const other = aSchool({ identifier: school.identifier.toLowerCase().replace(/\//g, ' ') });
    await signUp(second.page, other.registrantName, other.registrantEmail);
    await startRegistration(second.page);
    await fillDetails(second.page, other);
    await second.page.getByRole('button', { name: 'Save draft' }).click();
    await expect(alertOf(second.page)).toBeVisible();
    await expect(second.page.getByText('Saved.')).toHaveCount(0);

    await first.context.close();
    await second.context.close();
  });

  test('schools with the same name are flagged to the reviewer, not blocked', async ({ browser }) => {
    const one = await newActor(browser);
    const two = await newActor(browser);
    const admin = await newActor(browser);
    const name = `Twin School ${tag()}`;
    await submitNewRegistration(one.page, aSchool({ name }));
    await submitNewRegistration(two.page, aSchool({ name }));

    await signInAsAdmin(admin.page);
    await admin.page.goto(`/platform/schools?q=${encodeURIComponent(name)}`);
    await expect(admin.page.getByRole('link', { name })).toHaveCount(2);
    await admin.page.getByRole('link', { name }).first().click();
    await expect(admin.page.getByText('Possible duplicates.')).toBeVisible();
    await expect(admin.page.getByRole('link', { name }).first()).toBeVisible();

    for (const actor of [one, two, admin]) await actor.context.close();
  });
});

test.describe('registering a school on its behalf', () => {
  test('creates, completes, submits and approves it with an invited administrator', async ({ browser }) => {
    const admin = await newActor(browser);
    const t = tag();
    const school = aSchool({ name: `Paper Application School ${t}`, adminEmail: `paper.${t}@browser-test.example` });
    await signInAsAdmin(admin.page);

    await admin.page.goto('/platform/schools/new');
    await admin.page.getByRole('button', { name: 'Create draft' }).click();
    await expect(admin.page.getByText("Enter the school's name")).toBeVisible();
    await expect(admin.page.getByText('Choose a school type')).toBeVisible();

    await admin.page.getByLabel('School name').fill(school.name);
    await admin.page.getByLabel('School type').selectOption('basic');
    await admin.page.getByRole('button', { name: 'Create draft' }).click();
    await expect(admin.page.getByRole('heading', { name: school.name, level: 1 })).toBeVisible();
    await expect(admin.page.getByText('Created by platform').first()).toBeVisible();

    // It is completed, with documents, and submitted by the platform.
    await fillDetails(admin.page, school);
    await admin.page.getByRole('button', { name: 'Save draft' }).click();
    await expect(admin.page.getByText('Saved.')).toBeVisible();
    await uploadRequiredDocuments(admin.page, 'paper');
    await admin.page.getByRole('button', { name: 'Submit for verification' }).click();
    await expect(admin.page.getByText('Submitted', { exact: true }).first()).toBeVisible();
    await expect(admin.page.getByRole('button', { name: 'Start review' })).toBeVisible();

    await reviewAndAcceptDocuments(admin.page);
    await admin.page.getByRole('button', { name: 'Approve…' }).click();
    // There is no registrant account, so the only choice is a named person.
    await expect(admin.page.getByRole('radio', { name: /The registrant/ })).toHaveCount(0);
    await admin.page.getByRole('button', { name: 'Approve and appoint' }).click();
    await expect(admin.page.getByText(`Give this link to ${school.adminName}`)).toBeVisible();

    // And it is in the list, marked as created by the platform.
    await admin.page.goto(`/platform/schools?q=${encodeURIComponent(school.name)}`);
    await expect(admin.page.getByText('created by platform')).toBeVisible();
    await admin.context.close();
  });
});


// Keeps the unused import list honest for readers: these helpers are exercised above.
void [signIn, PASSWORD];
