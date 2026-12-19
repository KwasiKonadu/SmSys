import { permissionCatalog } from '../src/access/permission-catalog.js';
import { captureMail } from './support/mail.js';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type pg from 'pg';
import request from 'supertest';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { as, details, PDF, people, readyForDecision, submittedRegistration, verified } from './support/onboarding.js';
import { connectMigrator, createTestApp, Fixtures, login, ORIGIN, PASSWORD, truncateAll } from './support/test-app.js';

describe('Verification, approval and the primary administrator', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let fixtures: Fixtures;
  let migrator: pg.Client;

  beforeAll(async () => {
    app = await createTestApp({}, [], captureMail().install);
    prisma = app.get(PrismaService);
    fixtures = new Fixtures(prisma);
    migrator = await connectMigrator();
  });
  beforeEach(() => truncateAll(migrator));
  afterAll(async () => {
    await migrator?.end();
    await app?.close();
  });

  const events = (type: string) => prisma.auditEvent.findMany({ where: { type: type as never }, orderBy: { occurredAt: 'asc' } });

  describe('verification', () => {
    it('is started by a reviewer, and only for a submitted registration', async () => {
      const { admin, registrant } = await people(app, fixtures);
      const draft = (await registrant.client.post('/registrations').send(details({ name: 'Draft Only School', identifiers: [{ scheme: 'gh.tin', value: 'C5551' }] })).expect(201)).body.id;
      const id = await submittedRegistration(registrant.client, { name: 'Another School Entirely' });

      // A registrant's unsubmitted draft cannot be taken into review, and is not in the platform's list.
      await admin.client.post(`/platform/registrations/${draft}/start-review`).expect(409);
      expect((await admin.client.get('/platform/registrations').expect(200)).body.items.map((i: { id: string }) => i.id)).not.toContain(draft);
      const started = await admin.client.post(`/platform/registrations/${id}/start-review`).expect(200);

      expect(started.body.status).toBe('IN_REVIEW');
      expect(started.body.reviewer).toMatchObject({ id: admin.user.id, fullName: 'Platform Admin' });
      await admin.client.post(`/platform/registrations/${id}/start-review`).expect(409);
      expect((await events('REGISTRATION_REVIEW_STARTED'))[0]).toMatchObject({ actorUserId: admin.user.id, registrationId: id });
    });

    it('reviews documents and identifiers only while in review, recording who and when', async () => {
      const { admin, registrant } = await people(app, fixtures);
      const id = await submittedRegistration(registrant.client);
      const detail = (await admin.client.get(`/platform/registrations/${id}`).expect(200)).body;
      const [document] = detail.documents;
      const [identifier] = detail.identifiers;

      await admin.client.post(`/platform/registrations/${id}/documents/${document.id}/review`).send({ status: 'ACCEPTED' }).expect(409);
      await admin.client.post(`/platform/registrations/${id}/identifiers/${identifier.id}/verify`).send({ status: 'VERIFIED' }).expect(409);

      await admin.client.post(`/platform/registrations/${id}/start-review`).expect(200);
      const reviewed = await admin.client
        .post(`/platform/registrations/${id}/documents/${document.id}/review`)
        .send({ status: 'REJECTED', note: 'The scan is unreadable.' })
        .expect(200);
      expect(reviewed.body.documents.find((d: { id: string }) => d.id === document.id)).toMatchObject({
        reviewStatus: 'REJECTED',
        reviewNote: 'The scan is unreadable.',
        reviewedBy: 'Platform Admin',
        uploadedBy: 'Ama Mensah',
      });
      const verified = await admin.client
        .post(`/platform/registrations/${id}/identifiers/${identifier.id}/verify`)
        .send({ status: 'VERIFIED', note: 'Matches the GES register.' })
        .expect(200);
      expect(verified.body.identifiers[0]).toMatchObject({ status: 'VERIFIED', verifiedBy: 'Platform Admin' });
      expect(verified.body.identifiers[0].verifiedAt).toBeTruthy();

      await admin.client.post(`/platform/registrations/${id}/documents/${document.id}/review`).send({ status: 'REJECTED' }).expect(400); // a reason is needed
      await admin.client.post(`/platform/registrations/${id}/documents/${document.id}/review`).send({ status: 'MAYBE' }).expect(400);
      await admin.client.post(`/platform/registrations/${id}/identifiers/${document.id}/verify`).send({ status: 'VERIFIED' }).expect(404);
      expect(await events('DOCUMENT_REVIEWED')).toHaveLength(1);
      expect(await events('REGISTRATION_IDENTIFIER_VERIFIED')).toHaveLength(1);
    });

    it('lets the reviewer correct registration details, and records the material change', async () => {
      const { admin, registrant } = await people(app, fixtures);
      const id = await submittedRegistration(registrant.client);
      await admin.client.post(`/platform/registrations/${id}/start-review`).expect(200);

      await admin.client
        .patch(`/platform/registrations/${id}`)
        .send({ name: 'Accra Bright Academy Ltd', registrantPhone: '+233 20 111 2222', region: 'Eastern' })
        .expect(200);

      const [event] = await events('REGISTRATION_UPDATED');
      expect(event.actorUserId).toBe(admin.user.id);
      expect(event.metadata).toMatchObject({
        by: 'platform',
        changes: {
          name: { from: 'Accra Bright Academy', to: 'Accra Bright Academy Ltd' },
          region: { from: 'Greater Accra', to: 'Eastern' },
          registrantPhone: true, // recorded as changed, but the phone number itself is not copied into the log
        },
      });
      expect(JSON.stringify(event.metadata)).not.toContain('111 2222');
    });

    it('verifying an identifier again after it changes starts from unverified', async () => {
      const { admin, registrant } = await people(app, fixtures);
      const id = await submittedRegistration(registrant.client);
      await admin.client.post(`/platform/registrations/${id}/start-review`).expect(200);
      const [identifier] = (await admin.client.get(`/platform/registrations/${id}`).expect(200)).body.identifiers;
      await admin.client.post(`/platform/registrations/${id}/identifiers/${identifier.id}/verify`).send({ status: 'VERIFIED' }).expect(200);

      const edited = await admin.client
        .patch(`/platform/registrations/${id}`)
        .send({ identifiers: [{ scheme: 'gh.ges', value: 'GES/2024/9999' }] })
        .expect(200);

      expect(edited.body.identifiers[0]).toMatchObject({ value: 'GES/2024/9999', status: 'UNVERIFIED', verifiedBy: null });
    });
  });

  describe('return, correction and resubmission', () => {
    it('returns with a reason, lets the registrant correct and resubmit, and keeps every round', async () => {
      const { admin, registrant } = await people(app, fixtures);
      const id = await submittedRegistration(registrant.client);
      await admin.client.post(`/platform/registrations/${id}/start-review`).expect(200);

      await admin.client.post(`/platform/registrations/${id}/return`).send({ reason: 'short' }).expect(400);
      const returned = await admin.client
        .post(`/platform/registrations/${id}/return`)
        .send({ reason: 'The district does not match the address given.' })
        .expect(200);
      expect(returned.body.status).toBe('RETURNED');

      const view = (await registrant.client.get(`/registrations/${id}`).expect(200)).body;
      expect(view).toMatchObject({ status: 'RETURNED', editable: true, decisionReason: 'The district does not match the address given.' });
      expect(view.submissions).toMatchObject([{ number: 1, outcome: 'RETURNED', decisionReason: 'The district does not match the address given.' }]);

      await registrant.client.patch(`/registrations/${id}`).send({ district: 'Ga East' }).expect(200);
      const resubmitted = await registrant.client.post(`/registrations/${id}/submit`).expect(200);
      expect(resubmitted.body.status).toBe('SUBMITTED');
      expect(resubmitted.body.decisionReason).toBeNull();
      expect(resubmitted.body.submissions).toMatchObject([
        { number: 1, outcome: 'RETURNED' },
        { number: 2, outcome: 'PENDING' },
      ]);

      const snapshots = await prisma.registrationSubmission.findMany({ where: { registrationId: id }, orderBy: { number: 'asc' } });
      expect((snapshots[0].snapshot as { details: { district: string } }).details.district).toBe('Accra Metropolitan');
      expect((snapshots[1].snapshot as { details: { district: string } }).details.district).toBe('Ga East');

      // The registrant's edit of a returned registration is recorded.
      const [update] = await events('REGISTRATION_UPDATED');
      expect(update).toMatchObject({ actorUserId: registrant.user.id });
      expect(update.metadata).toMatchObject({ changes: { district: { from: 'Accra Metropolitan', to: 'Ga East' } } });
    });

    it('can be reviewed and approved after a resubmission', async () => {
      const { admin, registrant } = await people(app, fixtures);
      const id = await submittedRegistration(registrant.client);
      await admin.client.post(`/platform/registrations/${id}/start-review`).expect(200);
      await admin.client.post(`/platform/registrations/${id}/return`).send({ reason: 'Please add the town as well.' }).expect(200);
      await registrant.client.post(`/registrations/${id}/submit`).expect(200);

      await readyForDecision(admin.client, id);
      await admin.client.post(`/platform/registrations/${id}/approve`).send({ primaryAdministrator: { kind: 'registrant' } }).expect(200);

      const submissions = await prisma.registrationSubmission.findMany({ where: { registrationId: id }, orderBy: { number: 'asc' } });
      expect(submissions.map((s) => s.outcome)).toEqual(['RETURNED', 'APPROVED']);
      // Announced for notification, with the change that caused it.
      expect(await prisma.notificationEvent.findMany({ where: { type: 'school.registration_approved' } })).toHaveLength(1);
    });
  });

  describe('rejection', () => {
    it('is final, gives a reason, and frees the name and identifiers for a new registration', async () => {
      const { admin, registrant, other } = await people(app, fixtures);
      const id = await submittedRegistration(registrant.client);
      await admin.client.post(`/platform/registrations/${id}/start-review`).expect(200);
      const rejected = await admin.client
        .post(`/platform/registrations/${id}/reject`)
        .send({ reason: 'The registration certificate is forged.' })
        .expect(200);
      expect(rejected.body).toMatchObject({ status: 'REJECTED', decisionReason: 'The registration certificate is forged.' });

      const view = (await registrant.client.get(`/registrations/${id}`).expect(200)).body;
      expect(view).toMatchObject({ status: 'REJECTED', editable: false });
      await registrant.client.patch(`/registrations/${id}`).send({ name: 'Try Again' }).expect(409);
      await registrant.client.post(`/registrations/${id}/submit`).expect(409);
      await admin.client.post(`/platform/registrations/${id}/return`).send({ reason: 'Changed my mind about it.' }).expect(409);
      await admin.client.post(`/platform/registrations/${id}/approve`).send({ primaryAdministrator: { kind: 'registrant' } }).expect(409);

      // The same school can be registered afresh, by anyone, with the same identifier.
      await registrant.client.post('/registrations').send(details()).expect(201);
      await other.client.post('/registrations').send({ name: 'Honest School', identifiers: [{ scheme: 'gh.ges', value: 'GES/2024/0042' }] }).expect(409);
      expect((await prisma.registrationIdentifier.findFirstOrThrow({ where: { registrationId: id } })).releasedAt).not.toBeNull();
      expect(await prisma.school.count()).toBe(0);
    });

    it('lets only one of two simultaneous decisions win', async () => {
      const { admin, registrant, person } = await people(app, fixtures);
      const second = await person('second@platform.test', 'Second Reviewer', ['platform.registrations.review']);
      const id = await submittedRegistration(registrant.client);
      await admin.client.post(`/platform/registrations/${id}/start-review`).expect(200);

      const results = await Promise.all([
        admin.client.post(`/platform/registrations/${id}/reject`).send({ reason: 'Rejected by the first reviewer.' }),
        second.client.post(`/platform/registrations/${id}/return`).send({ reason: 'Returned by the second reviewer.' }),
      ]);

      expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([200, 409]);
      const closed = await prisma.registrationSubmission.findMany({ where: { registrationId: id, outcome: { not: 'PENDING' } } });
      expect(closed).toHaveLength(1);
    });
  });

  describe('approval', () => {
    it('is refused outside review and while an identifier is rejected', async () => {
      const { admin, registrant } = await people(app, fixtures);
      const id = await submittedRegistration(registrant.client);

      // Not yet in review.
      let blocked = await admin.client.post(`/platform/registrations/${id}/approve`).send({ primaryAdministrator: { kind: 'registrant' } }).expect(409);
      expect(blocked.body).toMatchObject({ code: 'APPROVAL_BLOCKED', blockers: expect.arrayContaining(['status']) });

      await admin.client.post(`/platform/registrations/${id}/start-review`).expect(200);
      const detail = (await admin.client.get(`/platform/registrations/${id}`).expect(200)).body;
      // Documents are optional, so unreviewed ones do not hold approval back.
      expect(detail.approvalBlockers).toEqual([]);

      await admin.client.post(`/platform/registrations/${id}/identifiers/${detail.identifiers[0].id}/verify`).send({ status: 'REJECTED', note: 'No such number.' }).expect(200);
      blocked = await admin.client.post(`/platform/registrations/${id}/approve`).send({ primaryAdministrator: { kind: 'registrant' } }).expect(409);
      expect(blocked.body.blockers).toEqual(['identifiers.rejected']);

      expect(await prisma.school.count()).toBe(0);
      expect((await prisma.schoolRegistration.findUniqueOrThrow({ where: { id } })).status).toBe('IN_REVIEW');
    });

    it('creates the school, the administrator role and the registrant as primary administrator, in one step', async () => {
      const { admin, registrant } = await people(app, fixtures);
      const id = await submittedRegistration(registrant.client);
      await readyForDecision(admin.client, id);

      const approved = await admin.client
        .post(`/platform/registrations/${id}/approve`)
        .send({ primaryAdministrator: { kind: 'registrant' }, note: 'Documents verified in person.' })
        .expect(200);

      const schoolId: string = approved.body.schoolId;
      expect(approved.body.primaryAdministrator).toMatchObject({ state: 'active', email: 'ama@example.test' });
      expect(approved.body.primaryAdministrator.invitationToken).toBeUndefined();
      expect(approved.body.registration).toMatchObject({ status: 'APPROVED', schoolId, decisionReason: 'Documents verified in person.' });

      // The school exists and, with its administrator in place, is in setup.
      const school = await prisma.school.findUniqueOrThrow({ where: { id: schoolId } });
      expect(school).toMatchObject({ name: 'Accra Bright Academy', status: 'SETUP_IN_PROGRESS', primaryAdministratorUserId: registrant.user.id });

      // The registrant's existing account now holds the school, with the existing role model.
      const membership = await prisma.schoolMembership.findUniqueOrThrow({
        where: { userId_schoolId: { userId: registrant.user.id, schoolId } },
        include: { roleAssignments: { include: { schoolRole: { include: { permissions: true } } } } },
      });
      expect(membership.status).toBe('ACTIVE');
      expect(membership.roleAssignments.map((a) => a.schoolRole.key)).toEqual(['school_admin']);
      expect(membership.roleAssignments[0].schoolRole.permissions.map((p) => p.permission).sort()).toEqual(
        permissionCatalog.list('SCHOOL').map((p) => p.key).sort(),
      );
      expect(await prisma.user.count({ where: { email: 'ama@example.test' } })).toBe(1); // no duplicate account

      // And can use the school straight away.
      const overview = await registrant.client.get(`/schools/${schoolId}/overview`).expect(200);
      expect(overview.body).toMatchObject({ name: 'Accra Bright Academy', status: 'SETUP_IN_PROGRESS', setup: { complete: false } });
      await registrant.client.get(`/schools/${schoolId}/members`).expect(200);

      // Everything is attributed.
      const approval = (await events('REGISTRATION_APPROVED'))[0];
      expect(approval).toMatchObject({ actorUserId: admin.user.id, registrationId: id, schoolId });
      expect((await events('PRIMARY_ADMIN_APPOINTED'))[0]).toMatchObject({ actorUserId: admin.user.id, userId: registrant.user.id, schoolId });
      expect((await events('SCHOOL_STATUS_CHANGED'))[0].metadata).toMatchObject({ from: 'APPROVED', to: 'SETUP_IN_PROGRESS' });
    });

    it('approves nothing when any part fails', async () => {
      const { admin } = await people(app, fixtures);
      // A platform-created registration has no registrant account to appoint.
      const created = await admin.client.post('/platform/registrations').send(details()).expect(201);
      const id: string = created.body.id;
      await admin.client.upload(`/platform/registrations/${id}/documents`, 'school_registration_certificate', PDF).expect(201);
      await admin.client.upload(`/platform/registrations/${id}/documents`, 'representative_id', PDF).expect(201);
      await admin.client.post(`/platform/registrations/${id}/submit`).expect(200);
      await readyForDecision(admin.client, id);

      const refused = await admin.client.post(`/platform/registrations/${id}/approve`).send({ primaryAdministrator: { kind: 'registrant' } }).expect(400);

      expect(refused.body.code).toBe('NO_REGISTRANT_ACCOUNT');
      // The school, the role, the status change, the submission outcome and the audit event were all rolled back.
      expect(await prisma.school.count()).toBe(0);
      expect(await prisma.schoolRole.count()).toBe(0);
      expect(await events('REGISTRATION_APPROVED')).toHaveLength(0);
      expect(await prisma.registrationSubmission.count({ where: { outcome: 'APPROVED' } })).toBe(0);
      const registration = await prisma.schoolRegistration.findUniqueOrThrow({ where: { id } });
      expect(registration).toMatchObject({ status: 'IN_REVIEW', schoolId: null });
      // Announced for notification, with the change that caused it.
      expect(await prisma.notificationEvent.findMany({ where: { type: 'school.registration_approved' } })).toHaveLength(0);
    });

    it('creates one school when approved twice at once', async () => {
      const { admin, registrant } = await people(app, fixtures);
      const id = await submittedRegistration(registrant.client);
      await readyForDecision(admin.client, id);

      const results = await Promise.all([1, 2, 3].map(() =>
        admin.client.post(`/platform/registrations/${id}/approve`).send({ primaryAdministrator: { kind: 'registrant' } }),
      ));

      expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([200, 409, 409]);
      expect(await prisma.school.count()).toBe(1);
      expect(await prisma.schoolMembership.count()).toBe(1);
    });

    it('validates the administrator choice', async () => {
      const { admin, registrant } = await people(app, fixtures);
      const id = await submittedRegistration(registrant.client);
      await readyForDecision(admin.client, id);

      for (const primaryAdministrator of [undefined, {}, { kind: 'someone' }, { kind: 'person', fullName: 'X' }, { kind: 'person', fullName: 'Valid Name', email: 'nope' }, { kind: 'registrant', extra: 1 }]) {
        await admin.client.post(`/platform/registrations/${id}/approve`).send({ primaryAdministrator }).expect(400);
      }
    });
  });

  describe('appointing someone other than the registrant', () => {
    async function approvedWithInvitation(email = 'head@school.test', fullName = 'Efua Head') {
      const world = await people(app, fixtures);
      const id = await submittedRegistration(world.registrant.client);
      await readyForDecision(world.admin.client, id);
      const approved = await world.admin.client
        .post(`/platform/registrations/${id}/approve`)
        .send({ primaryAdministrator: { kind: 'person', fullName, email } })
        .expect(200);
      return { ...world, id, schoolId: approved.body.schoolId as string, token: approved.body.primaryAdministrator.invitationToken as string, approved };
    }
    const post = (path: string, body: object) => request(app.getHttpServer()).post(path).set('Origin', ORIGIN).send(body);

    it('gives the platform administrator a one-time token and nobody access yet', async () => {
      const { approved, schoolId, registrant, token } = await approvedWithInvitation();

      expect(approved.body.primaryAdministrator).toMatchObject({ state: 'invited', email: 'head@school.test' });
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      const school = await prisma.school.findUniqueOrThrow({ where: { id: schoolId } });
      expect(school).toMatchObject({ status: 'APPROVED', primaryAdministratorUserId: null });
      expect(await prisma.schoolMembership.count()).toBe(0);
      // The registrant, not appointed, keeps their account and registration, with no school access.
      await registrant.client.get(`/schools/${schoolId}/overview`).expect(404);
      expect((await registrant.client.get(`/registrations/${(await prisma.schoolRegistration.findFirstOrThrow()).id}`).expect(200)).body.status).toBe('APPROVED');
      expect((await registrant.client.get('/auth/me/access').expect(200)).body.schools).toEqual([]);

      // Only a hash of the token is stored, and the token appears nowhere in the audit trail.
      const invitation = await prisma.schoolInvitation.findFirstOrThrow();
      expect(invitation.tokenHash).not.toContain(token);
      expect(JSON.stringify(await prisma.auditEvent.findMany())).not.toContain(token);
    });

    it('lets a new person set a password and take up the school, once', async () => {
      const { token, schoolId, admin } = await approvedWithInvitation();

      const inspected = await post('/invitations/inspect', { token }).expect(200);
      expect(inspected.body).toMatchObject({ schoolName: 'Accra Bright Academy', email: 'head@school.test', accountExists: false });
      await post('/invitations/activate', { token, password: 'short' }).expect(400);
      expect(await prisma.user.count({ where: { email: 'head@school.test' } })).toBe(0);

      await post('/invitations/activate', { token, password: PASSWORD }).expect(201);

      const user = await prisma.user.findUniqueOrThrow({ where: { email: 'head@school.test' } });
      expect(user).toMatchObject({ fullName: 'Efua Head', status: 'ACTIVE' });
      // The token was handed over by a person, so it proves nothing about the address.
      expect(user.emailVerifiedAt).toBeNull();
      const school = await prisma.school.findUniqueOrThrow({ where: { id: schoolId } });
      expect(school).toMatchObject({ status: 'SETUP_IN_PROGRESS', primaryAdministratorUserId: user.id });

      const head = as(app, await login(app, 'head@school.test'));
      expect((await head.get('/auth/me/access').expect(200)).body.schools[0]).toMatchObject({
        school: { id: schoolId },
        roles: [{ key: 'school_admin' }],
      });
      expect((await head.get(`/schools/${schoolId}/overview`).expect(403)).body.code).toBe('EMAIL_NOT_VERIFIED');
      await verified(app, 'head@school.test');
      await head.get(`/schools/${schoolId}/overview`).expect(200);

      // The token cannot be used again, by anyone.
      await post('/invitations/activate', { token, password: PASSWORD }).expect(404);
      await post('/invitations/inspect', { token }).expect(404);
      await head.post('/invitations/accept').send({ token }).expect(404);
      expect((await prisma.auditEvent.findMany({ where: { type: 'PRIMARY_ADMIN_ACCEPTED' } }))).toHaveLength(1);
      expect(admin.user.id).toBeTruthy();
    });

    it('does not let someone who registered the invitee\'s email address first take their place', async () => {
      const { token, schoolId } = await approvedWithInvitation();
      // An attacker creates an account with the invitee's address before the invitee does.
      await post('/onboarding/accounts', { fullName: 'Impostor', email: 'head@school.test', password: PASSWORD }).expect(201);
      const impostor = as(app, await login(app, 'head@school.test'));

      // Having the account is not enough: no membership, no access, no way in without the token.
      await impostor.get(`/schools/${schoolId}/overview`).expect(404);
      expect((await impostor.get('/auth/me/access').expect(200)).body.schools).toEqual([]);
      await impostor.post('/invitations/accept').send({ token: 'x'.repeat(43) }).expect(404);
      // The real invitee, holding the token, is told to sign in rather than get a second account.
      await post('/invitations/activate', { token, password: PASSWORD }).expect(409);
      expect(await prisma.schoolMembership.count()).toBe(0);
    });

    it('lets an existing account holder accept, but only the invited account', async () => {
      const { token, schoolId, other } = await approvedWithInvitation('kofi@example.test', 'Kofi Other');

      expect((await post('/invitations/inspect', { token }).expect(200)).body.accountExists).toBe(true);
      await other.client.post('/invitations/accept').send({ token: 'nope'.repeat(10) }).expect(404);
      const outsider = await fixtures.user({ email: 'outsider@example.test' });
      expect(outsider.id).toBeTruthy();
      await as(app, await login(app, 'outsider@example.test')).post('/invitations/accept').send({ token }).expect(404); // not the invited account
      await post('/invitations/accept', { token }).expect(401);

      await other.client.post('/invitations/accept').send({ token }).expect(200);

      await other.client.get(`/schools/${schoolId}/overview`).expect(200);
      expect(await prisma.user.count({ where: { email: 'kofi@example.test' } })).toBe(1);
      expect((await prisma.school.findUniqueOrThrow({ where: { id: schoolId } })).primaryAdministratorUserId).toBe(other.user.id);
    });

    it('refuses an expired token', async () => {
      const { token } = await approvedWithInvitation();
      await migrator.query(`UPDATE school_invitations SET expires_at = now() - interval '1 minute'`);

      await post('/invitations/inspect', { token }).expect(404);
      await post('/invitations/activate', { token, password: PASSWORD }).expect(404);
      expect(await prisma.user.count({ where: { email: 'head@school.test' } })).toBe(0);
    });

    it('replaces a pending invitation when another person is appointed', async () => {
      const { token, schoolId, admin } = await approvedWithInvitation();

      const second = await admin.client
        .post(`/platform/schools/${schoolId}/primary-administrator`)
        .send({ kind: 'person', fullName: 'Yaw Deputy', email: 'yaw@school.test' })
        .expect(201);

      await post('/invitations/inspect', { token }).expect(404); // the first is revoked
      await post('/invitations/activate', { token: second.body.invitationToken, password: PASSWORD }).expect(201);
      expect((await prisma.school.findUniqueOrThrow({ where: { id: schoolId } })).primaryAdministratorUserId).toBe(
        (await prisma.user.findUniqueOrThrow({ where: { email: 'yaw@school.test' } })).id,
      );
      // Once someone holds the school, appointment is refused: that is user management, a later stage.
      const again = await admin.client.post(`/platform/schools/${schoolId}/primary-administrator`).send({ kind: 'person', fullName: 'Third Person', email: 'third@school.test' }).expect(409);
      expect(again.body.code).toBe('ADMINISTRATOR_ALREADY_APPOINTED');
    });

    it('treats naming the registrant\'s own email as appointing the registrant', async () => {
      const { admin, registrant } = await people(app, fixtures);
      const id = await submittedRegistration(registrant.client);
      await readyForDecision(admin.client, id);

      const approved = await admin.client
        .post(`/platform/registrations/${id}/approve`)
        .send({ primaryAdministrator: { kind: 'person', fullName: 'Ama M', email: ' AMA@example.test ' } })
        .expect(200);

      expect(approved.body.primaryAdministrator.state).toBe('active');
      expect(await prisma.schoolInvitation.count()).toBe(0);
    });

    it('records who invited whom', async () => {
      const { admin, schoolId } = await approvedWithInvitation();
      const [event] = await events('PRIMARY_ADMIN_APPOINTED');
      expect(event).toMatchObject({ actorUserId: admin.user.id, schoolId });
      expect(event.metadata).toMatchObject({ method: 'invitation', status: 'invited' });
    });
  });

  describe('history', () => {
    it('shows the whole lifecycle, in order, with who did each thing', async () => {
      const { admin, registrant } = await people(app, fixtures);
      const id = await submittedRegistration(registrant.client);
      await admin.client.post(`/platform/registrations/${id}/start-review`).expect(200);
      await admin.client.post(`/platform/registrations/${id}/return`).send({ reason: 'Please confirm the district.' }).expect(200);
      await registrant.client.post(`/registrations/${id}/submit`).expect(200);
      await readyForDecision(admin.client, id);
      const { body } = await admin.client.post(`/platform/registrations/${id}/approve`).send({ primaryAdministrator: { kind: 'registrant' } }).expect(200);
      await admin.client.post(`/platform/schools/${body.schoolId}/suspend`).send({ reason: 'Fees dispute under investigation.' }).expect(200);

      const history = (await admin.client.get(`/platform/registrations/${id}/history`).expect(200)).body;

      const types = history.events.map((e: { type: string }) => e.type);
      expect(types.slice(0, 6)).toEqual([
        'REGISTRATION_CREATED', 'DOCUMENT_UPLOADED', 'DOCUMENT_UPLOADED', 'REGISTRATION_SUBMITTED', 'REGISTRATION_REVIEW_STARTED', 'REGISTRATION_RETURNED',
      ]);
      expect(types).toEqual(expect.arrayContaining(['REGISTRATION_APPROVED', 'PRIMARY_ADMIN_APPOINTED', 'SCHOOL_STATUS_CHANGED']));
      expect(types.at(-1)).toBe('SCHOOL_STATUS_CHANGED');
      const returned = history.events.find((e: { type: string }) => e.type === 'REGISTRATION_RETURNED');
      expect(returned).toMatchObject({ actor: { fullName: 'Platform Admin' }, metadata: { reason: 'Please confirm the district.' } });
      expect(history.events.find((e: { type: string }) => e.type === 'REGISTRATION_SUBMITTED').actor.fullName).toBe('Ama Mensah');
      expect(history.submissions.map((s: { outcome: string }) => s.outcome)).toEqual(['RETURNED', 'APPROVED']);
      const times = history.events.map((e: { occurredAt: string }) => Date.parse(e.occurredAt));
      expect([...times].sort((a, b) => a - b)).toEqual(times);
      // The log cannot be edited by the application.
      await expect(prisma.$executeRawUnsafe('DELETE FROM audit_events')).rejects.toThrow(/permission denied/);
    });
  });
});
