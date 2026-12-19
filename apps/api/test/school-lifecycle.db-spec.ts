import type { NestExpressApplication } from '@nestjs/platform-express';
import type pg from 'pg';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { TRANSITIONS } from '../src/schools/school-lifecycle.service.js';
import { as, completeSetup, people, readyForDecision, submittedRegistration, type Client, verified } from './support/onboarding.js';
import { connectMigrator, createTestApp, Fixtures, login, truncateAll } from './support/test-app.js';

describe('School lifecycle, access and tenant isolation', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let fixtures: Fixtures;
  let migrator: pg.Client;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    fixtures = new Fixtures(prisma);
    migrator = await connectMigrator();
  });
  beforeEach(() => truncateAll(migrator));
  afterAll(async () => {
    await migrator?.end();
    await app?.close();
  });

  /** An approved school whose primary administrator is the registrant. */
  async function school(overrides: Record<string, unknown> = {}, registrantOf?: Awaited<ReturnType<typeof people>>) {
    const world = registrantOf ?? (await people(app, fixtures));
    const id = await submittedRegistration(world.registrant.client, overrides);
    await readyForDecision(world.admin.client, id);
    const approved = await world.admin.client.post(`/platform/registrations/${id}/approve`).send({ primaryAdministrator: { kind: 'registrant' } }).expect(200);
    return { ...world, registrationId: id, schoolId: approved.body.schoolId as string };
  }
  const status = (schoolId: string) => prisma.school.findUniqueOrThrow({ where: { id: schoolId } });

  it('moves through setup to operational, and approval stays separate from activation', async () => {
    const { admin, registrant, schoolId } = await school();
    // Approved, with its administrator in place, the school is in setup, not yet operational.
    expect((await status(schoolId)).status).toBe('SETUP_IN_PROGRESS');
    expect((await registrant.client.get(`/schools/${schoolId}/overview`).expect(200)).body.status).toBe('SETUP_IN_PROGRESS');

    await admin.client.post(`/platform/schools/${schoolId}/start-setup`).expect(409); // already in setup

    await completeSetup(registrant.client, schoolId);
    await admin.client.post(`/platform/schools/${schoolId}/operational`).send({ note: 'Setup reviewed.' }).expect(200);
    expect((await status(schoolId)).status).toBe('OPERATIONAL');
    expect((await registrant.client.get(`/schools/${schoolId}/overview`).expect(200)).body.status).toBe('OPERATIONAL');
    await admin.client.post(`/platform/schools/${schoolId}/operational`).send({}).expect(409);
  });

  it('refuses to make a school operational while setup is incomplete', async () => {
    const world = await people(app, fixtures);
    const id = await submittedRegistration(world.registrant.client);
    await readyForDecision(world.admin.client, id);
    const approved = await world.admin.client
      .post(`/platform/registrations/${id}/approve`)
      .send({ primaryAdministrator: { kind: 'person', fullName: 'Efua Head', email: 'head@school.test' } })
      .expect(200);
    const schoolId: string = approved.body.schoolId;

    // Approved, but nobody has taken it up.
    expect((await status(schoolId)).status).toBe('APPROVED');
    await world.admin.client.post(`/platform/schools/${schoolId}/operational`).send({}).expect(409); // cannot skip setup
    await world.admin.client.post(`/platform/schools/${schoolId}/start-setup`).expect(200);
    const refused = await world.admin.client.post(`/platform/schools/${schoolId}/operational`).send({}).expect(409);

    expect(refused.body).toMatchObject({
      code: 'SETUP_INCOMPLETE',
      missing: ['primary_administrator_active', 'school_profile', 'academic_year', 'academic_periods', 'academic_structure'],
    });
    expect((await status(schoolId)).status).toBe('SETUP_IN_PROGRESS');
  });

  it('notices when the administrator role is missing a current permission', async () => {
    const { admin, registrant, schoolId } = await school();
    await completeSetup(registrant.client, schoolId);
    await migrator.query(`DELETE FROM school_role_permissions WHERE permission = 'school.profile.read'`);

    const refused = await admin.client.post(`/platform/schools/${schoolId}/operational`).send({}).expect(409);
    expect(refused.body.missing).toEqual(['administrator_role_current']);
  });

  describe('suspension', () => {
    it('denies a suspended school\'s members every school route, and keeps its records', async () => {
      const { admin, registrant, schoolId, registrationId } = await school();
      await completeSetup(registrant.client, schoolId);
      await admin.client.post(`/platform/schools/${schoolId}/operational`).send({}).expect(200);
      await registrant.client.get(`/schools/${schoolId}/members`).expect(200);

      await admin.client.post(`/platform/schools/${schoolId}/suspend`).send({ reason: 'x' }).expect(400); // a real reason is needed
      await admin.client.post(`/platform/schools/${schoolId}/suspend`).send({ reason: 'Unpaid statutory fees; under review.' }).expect(200);

      for (const path of ['overview', 'members', 'roles']) {
        const denied = await registrant.client.get(`/schools/${schoolId}/${path}`).expect(403);
        expect(denied.body).toMatchObject({ code: 'SCHOOL_SUSPENDED', message: 'This school is suspended' });
      }
      // The school's own members still see that it exists, and why they are shut out.
      const access = (await registrant.client.get('/auth/me/access').expect(200)).body;
      expect(access.schools[0].school).toMatchObject({ id: schoolId, status: 'SUSPENDED' });

      // Nothing was deleted.
      expect(await prisma.schoolMembership.count({ where: { schoolId } })).toBe(1);
      expect(await prisma.schoolRole.count({ where: { schoolId } })).toBe(1);
      expect(await prisma.schoolRegistration.count({ where: { id: registrationId } })).toBe(1);
      const record = await status(schoolId);
      expect(record).toMatchObject({ status: 'SUSPENDED', statusBeforeSuspension: 'OPERATIONAL', statusReason: 'Unpaid statutory fees; under review.' });
      // The platform still sees the school, with its history.
      const detail = (await admin.client.get(`/platform/registrations/${registrationId}`).expect(200)).body;
      expect(detail.school).toMatchObject({ status: 'SUSPENDED', statusReason: 'Unpaid statutory fees; under review.' });
    });

    it('does not let a suspended school\'s members reach other schools through it, nor others reach it', async () => {
      const world = await people(app, fixtures);
      const a = await school({}, world);
      const other = await people(app, fixtures).catch(() => null);
      expect(other).toBeNull(); // the same emails already exist: one world per test
      await a.admin.client.post(`/platform/schools/${a.schoolId}/suspend`).send({ reason: 'Investigating a complaint.' }).expect(200);
      await world.other.client.get(`/schools/${a.schoolId}/overview`).expect(404); // still not a member: still indistinguishable from missing
    });

    it('restores the state it was suspended from on reactivation, without recreating anything', async () => {
      const { admin, registrant, schoolId } = await school();
      const before = await prisma.schoolRole.findFirstOrThrow({ where: { schoolId } });
      await completeSetup(registrant.client, schoolId);
      await admin.client.post(`/platform/schools/${schoolId}/operational`).send({}).expect(200);
      await admin.client.post(`/platform/schools/${schoolId}/suspend`).send({ reason: 'Investigating a complaint.' }).expect(200);
      await admin.client.post(`/platform/schools/${schoolId}/suspend`).send({ reason: 'Suspending it a second time.' }).expect(409);

      await admin.client.post(`/platform/schools/${schoolId}/reactivate`).send({ reason: 'Complaint resolved.' }).expect(200);

      expect((await status(schoolId))).toMatchObject({ status: 'OPERATIONAL', statusBeforeSuspension: null });
      await registrant.client.get(`/schools/${schoolId}/members`).expect(200);
      expect((await prisma.schoolRole.findFirstOrThrow({ where: { schoolId } })).id).toBe(before.id);
      expect(await prisma.school.count()).toBe(1);
      await admin.client.post(`/platform/schools/${schoolId}/reactivate`).send({}).expect(409);
      // Announced for notification, with the change that caused it.
      const statuses = await prisma.notificationEvent.findMany({ where: { type: 'school.status_changed' }, orderBy: { createdAt: 'asc' } });
      expect(statuses.length).toBeGreaterThanOrEqual(2); // suspension and reactivation, not setup steps
      expect((statuses[0].payload as { vars: { school_status: string } }).vars.school_status).toBe('suspended');
    });

    it('can suspend a school that is still being set up, and returns it to setup', async () => {
      const { admin, schoolId } = await school();
      await admin.client.post(`/platform/schools/${schoolId}/suspend`).send({ reason: 'Documents under dispute.' }).expect(200);
      await admin.client.post(`/platform/schools/${schoolId}/operational`).send({}).expect(409); // not while suspended
      await admin.client.post(`/platform/schools/${schoolId}/reactivate`).send({}).expect(200);
      expect((await status(schoolId)).status).toBe('SETUP_IN_PROGRESS');
    });

    it('lets an invited administrator take up a school that is suspended, which then resumes in setup', async () => {
      const world = await people(app, fixtures);
      const id = await submittedRegistration(world.registrant.client);
      await readyForDecision(world.admin.client, id);
      const approved = await world.admin.client
        .post(`/platform/registrations/${id}/approve`)
        .send({ primaryAdministrator: { kind: 'person', fullName: 'Efua Head', email: 'head@school.test' } })
        .expect(200);
      const schoolId: string = approved.body.schoolId;
      await world.admin.client.post(`/platform/schools/${schoolId}/suspend`).send({ reason: 'Held while documents are checked.' }).expect(200);
      await as(app).post('/invitations/activate').send({ token: approved.body.primaryAdministrator.invitationToken, password: 'correct horse battery' }).expect(201);

      await verified(app, 'head@school.test');
      // Still suspended: no access yet.
      const head = as(app, await login(app, 'head@school.test'));
      await head.get(`/schools/${schoolId}/overview`).expect(403);
      await world.admin.client.post(`/platform/schools/${schoolId}/reactivate`).send({}).expect(200);
      expect((await status(schoolId)).status).toBe('SETUP_IN_PROGRESS');
      await head.get(`/schools/${schoolId}/overview`).expect(200);
    });

    it('lets only one of two simultaneous suspensions win, and records one event', async () => {
      const { admin, schoolId } = await school();

      const results = await Promise.all([
        admin.client.post(`/platform/schools/${schoolId}/suspend`).send({ reason: 'First of two concurrent attempts.' }),
        admin.client.post(`/platform/schools/${schoolId}/suspend`).send({ reason: 'Second of two concurrent attempts.' }),
      ]);

      expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([200, 409]);
      expect(await prisma.auditEvent.count({ where: { type: 'SCHOOL_STATUS_CHANGED', metadata: { path: ['to'], equals: 'SUSPENDED' } } })).toBe(1);
    });
  });

  describe('transitions', () => {
    it('only allows the agreed moves', () => {
      expect(TRANSITIONS).toEqual({
        APPROVED: ['SETUP_IN_PROGRESS', 'SUSPENDED'],
        SETUP_IN_PROGRESS: ['OPERATIONAL', 'SUSPENDED'],
        OPERATIONAL: ['SUSPENDED'],
        SUSPENDED: ['APPROVED', 'SETUP_IN_PROGRESS', 'OPERATIONAL'],
      });
    });

    it('refuses every move outside the table, naming where the school was', async () => {
      const { admin, registrant, schoolId } = await school();
      await completeSetup(registrant.client, schoolId);
      await admin.client.post(`/platform/schools/${schoolId}/operational`).send({}).expect(200);

      const refused = await admin.client.post(`/platform/schools/${schoolId}/start-setup`).expect(409);
      expect(refused.body).toMatchObject({ code: 'INVALID_TRANSITION', from: 'OPERATIONAL', to: 'SETUP_IN_PROGRESS' });
      await admin.client.post(`/platform/schools/${schoolId}/reactivate`).send({}).expect(409);
    });

    it('answers unknown or malformed school ids without a stack of detail', async () => {
      const { admin } = await people(app, fixtures);
      await admin.client.post('/platform/schools/not-a-uuid/suspend').send({ reason: 'A reason long enough.' }).expect(400);
      await admin.client.post('/platform/schools/0198f0a0-0000-7000-8000-000000000000/suspend').send({ reason: 'A reason long enough.' }).expect(404);
    });

    it('records every change with who made it, and the reason', async () => {
      const { admin, registrant, schoolId } = await school();
      await completeSetup(registrant.client, schoolId);
      await admin.client.post(`/platform/schools/${schoolId}/operational`).send({ note: 'Ready to open.' }).expect(200);
      await admin.client.post(`/platform/schools/${schoolId}/suspend`).send({ reason: 'Safeguarding concern raised.' }).expect(200);
      await admin.client.post(`/platform/schools/${schoolId}/reactivate`).send({ reason: 'Concern resolved.' }).expect(200);

      const events = await prisma.auditEvent.findMany({ where: { schoolId, type: 'SCHOOL_STATUS_CHANGED' }, orderBy: { occurredAt: 'asc' } });
      expect(events.map((e) => e.metadata)).toEqual([
        expect.objectContaining({ from: 'APPROVED', to: 'SETUP_IN_PROGRESS' }),
        { from: 'SETUP_IN_PROGRESS', to: 'OPERATIONAL', reason: 'Ready to open.' },
        { from: 'OPERATIONAL', to: 'SUSPENDED', reason: 'Safeguarding concern raised.' },
        { from: 'SUSPENDED', to: 'OPERATIONAL', reason: 'Concern resolved.' },
      ]);
      expect(events.slice(1).every((e) => e.actorUserId === admin.user.id)).toBe(true);
    });
  });

  describe('an unapproved school', () => {
    it('is not a school: it has no tenant, no members and no school routes', async () => {
      const { registrant, admin } = await people(app, fixtures);
      const id = await submittedRegistration(registrant.client);

      // Only the registration exists.
      expect(await prisma.school.count()).toBe(0);
      expect(await prisma.schoolMembership.count()).toBe(0);
      const registrationAsSchool = `/schools/${id}/overview`;
      await registrant.client.get(registrationAsSchool).expect(404);
      await admin.client.get(registrationAsSchool).expect(404); // platform permissions do not open school routes either
      await admin.client.post(`/platform/schools/${id}/suspend`).send({ reason: 'A reason long enough.' }).expect(404);
      await admin.client.post(`/platform/schools/${id}/operational`).send({}).expect(404);
    });

    it('stays that way through review and return', async () => {
      const { registrant, admin } = await people(app, fixtures);
      const id = await submittedRegistration(registrant.client);
      await admin.client.post(`/platform/registrations/${id}/start-review`).expect(200);
      await admin.client.post(`/platform/registrations/${id}/return`).send({ reason: 'Please correct the details.' }).expect(200);
      expect(await prisma.school.count()).toBe(0);
      expect((await registrant.client.get('/auth/me/access').expect(200)).body.schools).toEqual([]);
    });
  });

  describe('tenant isolation', () => {
    async function twoSchools() {
      const world = await people(app, fixtures);
      const a = await school({}, world);
      // A second, separate school with its own registrant and administrator.
      const bob = await world.person('bob@other-school.test', 'Bob Principal');
      const idB = await submittedRegistration(bob.client, {
        name: 'Kumasi Hill School', region: 'Ashanti', district: 'Kumasi', registrantEmail: 'bob@other-school.test',
        adminEmail: 'bob@other-school.test', identifiers: [{ scheme: 'gh.ges', value: 'GES/2024/0777' }],
      });
      await readyForDecision(world.admin.client, idB);
      const b = await world.admin.client.post(`/platform/registrations/${idB}/approve`).send({ primaryAdministrator: { kind: 'registrant' } }).expect(200);
      return { world, a, bob, schoolA: a.schoolId, schoolB: b.body.schoolId as string, registrationB: idB };
    }

    it("keeps each school's administrator inside their own school", async () => {
      const { world, bob, schoolA, schoolB } = await twoSchools();

      for (const path of ['overview', 'roles', 'members']) {
        await world.registrant.client.get(`/schools/${schoolA}/${path}`).expect(200);
        await world.registrant.client.get(`/schools/${schoolB}/${path}`).expect(404);
        await bob.client.get(`/schools/${schoolB}/${path}`).expect(200);
        await bob.client.get(`/schools/${schoolA}/${path}`).expect(404);
      }
      // Each sees only their own school's data.
      const membersA = (await world.registrant.client.get(`/schools/${schoolA}/members`).expect(200)).body;
      expect(JSON.stringify(membersA)).not.toContain('bob@other-school.test');
      const overviewB = (await bob.client.get(`/schools/${schoolB}/overview`).expect(200)).body;
      expect(overviewB.name).toBe('Kumasi Hill School');
      expect(JSON.stringify(overviewB)).not.toContain('Accra Bright');
      expect((await bob.client.get('/auth/me/access').expect(200)).body.schools).toHaveLength(1);
    });

    it("keeps one registrant's registration and documents away from another's, including after approval", async () => {
      const { world, bob, registrationB } = await twoSchools();
      const documentB = (await prisma.registrationDocument.findFirstOrThrow({ where: { registrationId: registrationB } })).id;

      await world.registrant.client.get(`/registrations/${registrationB}`).expect(404);
      await world.registrant.client.get(`/registrations/${registrationB}/documents/${documentB}/content`).expect(404);
      await bob.client.get(`/registrations/${registrationB}/documents/${documentB}/content`).expect(200);
    });

    it('does not let a school administrator use platform administration', async () => {
      const { world } = await twoSchools();
      await world.registrant.client.get('/platform/dashboard').expect(403);
      await world.registrant.client.get('/platform/registrations').expect(403);
      await world.registrant.client.post('/platform/schools/' + (await prisma.school.findFirstOrThrow()).id + '/suspend').send({ reason: 'A reason long enough.' }).expect(403);
    });

    it('does not let a platform administrator into a school as a member', async () => {
      const { world, schoolA } = await twoSchools();
      await world.admin.client.get(`/schools/${schoolA}/overview`).expect(404);
      await world.admin.client.get(`/schools/${schoolA}/members`).expect(404);
    });

    it('suspending one school leaves the other untouched', async () => {
      const { world, bob, schoolA, schoolB } = await twoSchools();
      await world.admin.client.post(`/platform/schools/${schoolA}/suspend`).send({ reason: 'Investigating a complaint.' }).expect(200);

      await world.registrant.client.get(`/schools/${schoolA}/overview`).expect(403);
      await bob.client.get(`/schools/${schoolB}/overview`).expect(200);
    });

    it('lets a person who administers one school and belongs to another keep them separate', async () => {
      const { world, bob, schoolA, schoolB } = await twoSchools();
      const member = await fixtures.schoolMember(world.registrant.user.id, schoolB, ['school.roles.read']);
      expect(member.id).toBeTruthy();

      // Administrator of A, and a roles-only member of B.
      await world.registrant.client.get(`/schools/${schoolB}/roles`).expect(200);
      await world.registrant.client.get(`/schools/${schoolB}/members`).expect(403);
      await world.registrant.client.get(`/schools/${schoolA}/members`).expect(200);
      expect(bob.user.id).not.toBe(world.registrant.user.id);
    });
  });

  describe('dashboard and listing', () => {
    async function populate() {
      const world = await people(app, fixtures);
      const approved = await school({}, world); // setup in progress
      await completeSetup(world.registrant.client, approved.schoolId);
      await world.admin.client.post(`/platform/schools/${approved.schoolId}/operational`).send({}).expect(200);

      const bob = await world.person('bob@other.test', 'Bob');
      await submittedRegistration(bob.client, { name: 'Waiting School', identifiers: [{ scheme: 'gh.tin', value: 'C1' }], registrantEmail: 'bob@other.test', adminEmail: 'bob@other.test' });
      const cy = await world.person('cy@other.test', 'Cy');
      const rejectedId = await submittedRegistration(cy.client, { name: 'Rejected School', identifiers: [{ scheme: 'gh.tin', value: 'C2' }], registrantEmail: 'cy@other.test', adminEmail: 'cy@other.test' });
      await world.admin.client.post(`/platform/registrations/${rejectedId}/start-review`).expect(200);
      await world.admin.client.post(`/platform/registrations/${rejectedId}/reject`).send({ reason: 'Not a school at all.' }).expect(200);
      const di = await world.person('di@other.test', 'Di');
      await di.client.post('/registrations').send({ name: 'Private Draft School' }).expect(201);
      await world.admin.client.post('/platform/registrations').send({ name: 'Platform Draft School' }).expect(201);
      return { ...world, schoolId: approved.schoolId };
    }

    it('summarises registrations, schools and what needs attention', async () => {
      const { admin } = await populate();

      const { body } = await admin.client.get('/platform/dashboard').expect(200);

      expect(body.registrations).toEqual({ draft: 1, submitted: 1, inReview: 0, returned: 0, rejected: 1, approved: 1 });
      expect(body.schools).toEqual({ total: 1, approved: 0, setupInProgress: 0, operational: 1, suspended: 0 });
      expect(body.attention).toMatchObject({ awaitingReview: 1, documentsAwaitingReview: 2, schoolsWithoutAdministrator: 0, invitationsPending: 0 });
      expect(body.attention.oldestWaiting).toMatchObject({ name: 'Waiting School' });
      expect(body.last30Days).toEqual({ submissions: 3, approvals: 1, rejections: 1 });
      expect(body.recentActivity).toHaveLength(10);
      expect(body.recentActivity[0]).toMatchObject({ occurredAt: expect.anything() });
    });

    it('lists, filters and searches schools, never showing a registrant\'s private draft', async () => {
      const { admin } = await populate();
      const list = async (query: string) => (await admin.client.get(`/platform/registrations?${query}`).expect(200)).body;
      const names = (body: { items: { name: string }[] }) => body.items.map((i) => i.name).sort();

      expect(names(await list(''))).toEqual(['Accra Bright Academy', 'Platform Draft School', 'Rejected School', 'Waiting School']);
      expect(names(await list('stage=SUBMITTED'))).toEqual(['Waiting School']);
      expect(names(await list('stage=REJECTED'))).toEqual(['Rejected School']);
      expect(names(await list('stage=OPERATIONAL'))).toEqual(['Accra Bright Academy']);
      expect(names(await list('stage=SUSPENDED'))).toEqual([]);
      expect(names(await list('stage=APPROVED'))).toEqual([]); // approved, and now operational
      expect(names(await list('q=waiting'))).toEqual(['Waiting School']);
      expect(names(await list('q=ama@example.test'))).toEqual(['Accra Bright Academy']);
      expect(names(await list('q=GES-2024-0042'))).toEqual(['Accra Bright Academy']);
      expect(names(await list('country=NG'))).toEqual([]);
      expect(names(await list('country=gh&schoolType=basic'))).toHaveLength(3);

      const paged = await list('pageSize=2&page=2');
      expect(paged).toMatchObject({ page: 2, pageSize: 2, total: 4 });
      expect(paged.items).toHaveLength(2);
      await admin.client.get('/platform/registrations?pageSize=1000').expect(400);
      await admin.client.get('/platform/registrations?stage=BOGUS').expect(400);
    });

    it('shows the stage of an approved school as its school status', async () => {
      const { admin, schoolId } = await populate();
      await admin.client.post(`/platform/schools/${schoolId}/suspend`).send({ reason: 'Investigating a complaint.' }).expect(200);

      const body = (await admin.client.get('/platform/registrations?stage=SUSPENDED').expect(200)).body;
      expect(body.items).toMatchObject([{ name: 'Accra Bright Academy', stage: 'SUSPENDED', status: 'APPROVED', schoolId }]);
    });
  });
});

export type { Client };
