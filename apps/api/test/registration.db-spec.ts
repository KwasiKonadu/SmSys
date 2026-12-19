import type { NestExpressApplication } from '@nestjs/platform-express';
import type pg from 'pg';
import request from 'supertest';
import { PrismaService } from '../src/prisma/prisma.service.js';
import {
  ALL_PLATFORM_PERMISSIONS,
  as,
  details,
  PDF,
  PNG,
  people,
  submittedRegistration,
  uploadRequired,
} from './support/onboarding.js';
import { connectMigrator, createTestApp, Fixtures, login, ORIGIN, PASSWORD, truncateAll } from './support/test-app.js';

describe('School registration', () => {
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

  describe('accounts for registrants', () => {
    const signUp = (body: Record<string, unknown>) =>
      request(app.getHttpServer()).post('/onboarding/accounts').set('Origin', ORIGIN).send(body);

    it('creates an account with no roles and no school, which can then sign in', async () => {
      const response = await signUp({ fullName: 'New Person', email: ' New.Person@Example.test ', password: PASSWORD }).expect(201);
      expect(response.body.user).toMatchObject({ fullName: 'New Person', email: 'new.person@example.test' });
      expect(JSON.stringify(response.body)).not.toMatch(/hash|argon/i);

      const session = await login(app, 'new.person@example.test');
      const access = await as(app, session).get('/auth/me/access').expect(200);
      expect(access.body).toMatchObject({ platform: { roles: [], permissions: [] }, schools: [] });
      expect(await prisma.auditEvent.count({ where: { type: 'ACCOUNT_CREATED' } })).toBe(1);
    });

    it('refuses an address that already has an account, and a weak password', async () => {
      await fixtures.user({ email: 'taken@example.test' });
      const taken = await signUp({ fullName: 'Someone', email: 'taken@example.test', password: PASSWORD }).expect(409);
      expect(taken.body.code).toBe('ACCOUNT_EXISTS');
      await signUp({ fullName: 'Someone', email: 'x@example.test', password: 'short' }).expect(400);
      await signUp({ fullName: 'Someone', email: 'bad', password: PASSWORD }).expect(400);
      await signUp({ fullName: 'Someone', email: 'y@example.test', password: PASSWORD, roles: ['platform_admin'] }).expect(400);
    });

    it('limits sign-ups per client address', async () => {
      const limited = await createTestApp({ SIGNUPS_PER_HOUR: 3 });
      try {
        const send = (email: string) =>
          request(limited.getHttpServer())
            .post('/onboarding/accounts')
            .set('Origin', ORIGIN)
            .send({ fullName: 'Person', email, password: PASSWORD });
        for (let i = 0; i < 3; i++) await send(`p${i}@example.test`).expect(201);
        await send('p9@example.test').expect(429);
      } finally {
        await limited.close();
      }
    });

    it('stores a hashed password and nothing the account holder could escalate', async () => {
      await signUp({ fullName: 'Plain', email: 'plain@example.test', password: PASSWORD }).expect(201);
      const user = await prisma.user.findUniqueOrThrow({ where: { email: 'plain@example.test' } });
      expect(user.passwordHash).toMatch(/^\$argon2id\$/);
      expect(user.status).toBe('ACTIVE');
      expect(user.emailVerifiedAt).toBeNull();
      expect(await prisma.platformRoleAssignment.count({ where: { userId: user.id } })).toBe(0);
      expect(await prisma.schoolMembership.count({ where: { userId: user.id } })).toBe(0);
    });
  });

  describe('drafts', () => {
    it('saves an incomplete draft and keeps adding to it', async () => {
      const { registrant } = await people(app, fixtures);
      const created = await registrant.client.post('/registrations').send({ name: 'Half Done School' }).expect(201);
      expect(created.body).toMatchObject({ status: 'DRAFT', name: 'Half Done School', editable: true, countryCode: 'GH' });
      // The registrant's own details are filled in from their account.
      expect(created.body.registrantEmail).toBe('ama@example.test');
      expect(created.body.missing.length).toBeGreaterThan(3);

      const patched = await registrant.client
        .patch(`/registrations/${created.body.id}`)
        .send({ region: 'Ashanti', identifiers: [{ scheme: 'gh.tin', value: 'C0012345678' }] })
        .expect(200);
      expect(patched.body).toMatchObject({ name: 'Half Done School', region: 'Ashanti' });
      expect(patched.body.identifiers).toMatchObject([{ scheme: 'gh.tin', value: 'C0012345678', status: 'UNVERIFIED' }]);
      // Drafts are the registrant's scratch space: edits are not individually audited.
      expect(await prisma.auditEvent.count({ where: { type: 'REGISTRATION_UPDATED' } })).toBe(0);
      expect(await prisma.auditEvent.count({ where: { type: 'REGISTRATION_CREATED' } })).toBe(1);
    });

    it.each([
      ['an unknown field', { status: 'APPROVED' }],
      ['an unknown school type', { schoolType: 'spaceship' }],
      ['a malformed phone number', { schoolPhone: 'call me' }],
      ['a malformed email', { schoolEmail: 'nope' }],
      ['a future founding year', { yearEstablished: 3000 }],
      ['a script as a name', { name: 'x' }],
      ['a lower-case country that is not two letters', { countryCode: 'GHA' }],
      ['a non-http website', { website: 'javascript:alert(1)' }],
      ['an identifier scheme for another country', { countryCode: 'NG', identifiers: [{ scheme: 'gh.ges', value: 'A1' }] }],
      ['an unknown identifier scheme', { identifiers: [{ scheme: 'made.up', value: 'A1' }] }],
      ['the same identifier scheme twice', { identifiers: [{ scheme: 'gh.ges', value: 'A1' }, { scheme: 'gh.ges', value: 'B2' }] }],
      ['an identifier with no letters or digits', { identifiers: [{ scheme: 'gh.ges', value: '---' }] }],
      ['a too-short reason for having no identifier', { noIdentifierReason: 'none' }],
    ])('refuses %s', async (_label, body) => {
      const { registrant } = await people(app, fixtures);
      const id = (await registrant.client.post('/registrations').send({}).expect(201)).body.id;
      await registrant.client.patch(`/registrations/${id}`).send(body).expect(400);
    });

    it('clears a field with an empty string and normalises the country code', async () => {
      const { registrant } = await people(app, fixtures);
      const id = (await registrant.client.post('/registrations').send({ name: 'Clear Me School', town: 'Tema' }).expect(201)).body.id;
      const patched = await registrant.client.patch(`/registrations/${id}`).send({ town: '  ', countryCode: 'gh' }).expect(200);
      expect(patched.body.town).toBeNull();
      expect(patched.body.countryCode).toBe('GH');
    });

    it('requires a signed-in user and the CSRF protections that apply to every unsafe request', async () => {
      const { registrant } = await people(app, fixtures);
      await request(app.getHttpServer()).get('/registrations').expect(401);
      await request(app.getHttpServer()).post('/registrations').set('Origin', ORIGIN).send({}).expect(401);
      await request(app.getHttpServer())
        .post('/registrations')
        .set('Origin', ORIGIN)
        .set('Cookie', registrant.session.header)
        .send({})
        .expect(403); // no CSRF token
      await request(app.getHttpServer())
        .post('/registrations')
        .set('Cookie', registrant.session.header)
        .set('X-CSRF-Token', registrant.session.csrfToken)
        .send({})
        .expect(403); // no origin
    });
  });

  describe('duplicates and conflicts', () => {
    it('refuses a second registration of the same school by the same registrant, however it is spelled', async () => {
      const { registrant } = await people(app, fixtures);
      await registrant.client.post('/registrations').send({ name: "St. Mary's  Academy" }).expect(201);

      const duplicate = await registrant.client.post('/registrations').send({ name: 'st marys academy' }).expect(409);
      expect(duplicate.body.code).toBe('DUPLICATE_REGISTRATION');
      // A different country is a different school.
      await registrant.client.post('/registrations').send({ name: "St. Mary's Academy", countryCode: 'NG' }).expect(201);
    });

    it('allows different registrants to register the same name, and shows reviewers the overlap', async () => {
      const { admin, registrant, other } = await people(app, fixtures);
      const first = await submittedRegistration(registrant.client);
      const second = await submittedRegistration(other.client, {
        registrantEmail: 'kofi@example.test',
        adminEmail: 'kofi@example.test',
        identifiers: [{ scheme: 'gh.tin', value: 'C99' }],
      });

      const detail = await admin.client.get(`/platform/registrations/${second}`).expect(200);
      expect(detail.body.possibleDuplicates).toEqual([
        expect.objectContaining({ id: first, because: ['same name'] }),
      ]);
    });

    it('refuses an identifier that is already part of another live registration', async () => {
      const { registrant, other } = await people(app, fixtures);
      await registrant.client.post('/registrations').send(details()).expect(201);

      const clash = await other.client
        .post('/registrations')
        .send({ name: 'Another School', identifiers: [{ scheme: 'gh.ges', value: ' ges 2024 0042 ' }] })
        .expect(409);
      expect(clash.body.code).toBe('DUPLICATE_IDENTIFIER');
      // Nothing from the failed attempt was kept.
      expect(await prisma.schoolRegistration.count()).toBe(1);
    });

    it('lets only one of two simultaneous claims on an identifier win', async () => {
      const { registrant, other } = await people(app, fixtures);
      const a = (await registrant.client.post('/registrations').send({ name: 'School A' }).expect(201)).body.id;
      const b = (await other.client.post('/registrations').send({ name: 'School B' }).expect(201)).body.id;
      const claim = { identifiers: [{ scheme: 'gh.tin', value: 'C1234567890' }] };

      const results = await Promise.all([
        registrant.client.patch(`/registrations/${a}`).send(claim),
        other.client.patch(`/registrations/${b}`).send(claim),
      ]);

      expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([200, 409]);
      expect(await prisma.registrationIdentifier.count({ where: { valueKey: 'C1234567890' } })).toBe(1);
    });

    it('does not ask for a registration number or a reason for having none', async () => {
      const { registrant } = await people(app, fixtures);
      const { identifiers: _omit, ...rest } = details();
      const id = (await registrant.client.post('/registrations').send(rest).expect(201)).body.id;
      const read = await registrant.client.get(`/registrations/${id}`).expect(200);
      expect(read.body.missing).not.toContain('identifiers');
    });
  });

  describe('documents', () => {
    async function draft() {
      const world = await people(app, fixtures);
      const id = (await world.registrant.client.post('/registrations').send(details()).expect(201)).body.id as string;
      return { ...world, id, base: `/registrations/${id}` };
    }

    it('stores, lists and returns a document with its recorded details', async () => {
      const { registrant, base } = await draft();
      const uploaded = await registrant.client.upload(`${base}/documents`, 'school_registration_certificate', PDF, 'application/pdf', 'certificate.pdf').expect(201);
      expect(uploaded.body).toMatchObject({
        type: 'school_registration_certificate',
        fileName: 'certificate.pdf',
        contentType: 'application/pdf',
        sizeBytes: PDF.length,
        reviewStatus: 'PENDING',
        uploadedByUserId: registrant.user.id,
      });
      expect(uploaded.body.data).toBeUndefined();
      expect(uploaded.body.uploadedAt).toBeTruthy();

      const list = await registrant.client.get(`${base}`).expect(200);
      expect(list.body.documents).toHaveLength(1);
      expect(JSON.stringify(list.body)).not.toContain('data"');

      const download = await registrant.client
        .get(`${base}/documents/${uploaded.body.id}/content`)
        .buffer(true)
        .parse((res, done) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => done(null, Buffer.concat(chunks)));
        })
        .expect(200);
      expect(download.headers['content-type']).toMatch(/application\/pdf/);
      expect(download.headers['content-disposition']).toMatch(/^attachment; filename="certificate.pdf"/);
      expect(download.headers['x-content-type-options']).toBe('nosniff');
      expect(Buffer.compare(download.body as Buffer, PDF)).toBe(0);
      expect(await prisma.auditEvent.findFirst({ where: { type: 'DOCUMENT_UPLOADED' } })).toMatchObject({
        actorUserId: registrant.user.id,
        metadata: expect.objectContaining({ documentType: 'school_registration_certificate', sizeBytes: PDF.length }),
      });
    });

    it.each([
      ['an unsupported content type', 'text/html', Buffer.from('<script>alert(1)</script>'), 415],
      ['a file that is not what it claims', 'application/pdf', Buffer.from('MZ this is an executable'), 415],
      ['a PNG declared as PDF', 'application/pdf', PNG, 415],
      ['an empty file', 'application/pdf', Buffer.alloc(0), 400],
    ])('refuses %s', async (_label, contentType, bytes, status) => {
      const { registrant, base } = await draft();
      await registrant.client.upload(`${base}/documents`, 'other', bytes, contentType).expect(status);
      expect(await prisma.registrationDocument.count()).toBe(0);
    });

    it('refuses a file over the size limit', async () => {
      const { registrant, base } = await draft();
      const big = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(5 * 1024 * 1024 + 1)]);
      await registrant.client.upload(`${base}/documents`, 'other', big).expect(413);
    });

    it('refuses an unknown document type', async () => {
      const { registrant, base } = await draft();
      await registrant.client.upload(`${base}/documents`, 'passport_of_the_moon', PDF).expect(400);
    });

    it('keeps only the base name of a hostile file name', async () => {
      const { registrant, base } = await draft();
      const response = await registrant.client
        .upload(`${base}/documents`, 'other', PDF, 'application/pdf', '../../etc/pass"wd\u0000.pdf')
        .expect(201);
      expect(response.body.fileName).toBe('passwd.pdf');
    });

    it('limits the number of documents', async () => {
      const { registrant, base } = await draft();
      for (let i = 0; i < 20; i++) await registrant.client.upload(`${base}/documents`, 'other', PDF).expect(201);
      const refused = await registrant.client.upload(`${base}/documents`, 'other', PDF).expect(409);
      expect(refused.body.code).toBe('TOO_MANY_DOCUMENTS');
    });

    it('withdraws a document without deleting it', async () => {
      const { registrant, base } = await draft();
      const doc = (await registrant.client.upload(`${base}/documents`, 'other', PDF).expect(201)).body;
      await registrant.client.delete(`${base}/documents/${doc.id}`).expect(204);

      expect((await registrant.client.get(base).expect(200)).body.documents).toEqual([]);
      await registrant.client.get(`${base}/documents/${doc.id}/content`).expect(404);
      const stored = await prisma.registrationDocument.findUniqueOrThrow({ where: { id: doc.id } });
      expect(stored.removedAt).not.toBeNull();
      expect(stored.sizeBytes).toBe(PDF.length);
      expect(await prisma.auditEvent.count({ where: { type: 'DOCUMENT_REMOVED' } })).toBe(1);
    });

    it("never shows one registrant's registration or documents to another", async () => {
      const { registrant, other, admin, base } = await draft();
      const doc = (await registrant.client.upload(`${base}/documents`, 'other', PDF).expect(201)).body;

      await other.client.get(base).expect(404);
      await other.client.patch(base).send({ name: 'Hijacked' }).expect(404);
      await other.client.post(`${base}/submit`).expect(404);
      await other.client.get(`${base}/documents/${doc.id}/content`).expect(404);
      await other.client.upload(`${base}/documents`, 'other', PDF).expect(404);
      await other.client.delete(`${base}/documents/${doc.id}`).expect(404);
      expect((await other.client.get('/registrations').expect(200)).body).toEqual([]);
      // Even a platform administrator uses the platform routes, not the registrant's.
      await admin.client.get(base).expect(404);
    });
  });

  describe('submission', () => {
    it('lists exactly what is missing from an incomplete registration', async () => {
      const { registrant } = await people(app, fixtures);
      const id = (await registrant.client.post('/registrations').send({ name: 'Bare School' }).expect(201)).body.id;

      const refused = await registrant.client.post(`/registrations/${id}/submit`).expect(422);

      expect(refused.body.code).toBe('INCOMPLETE');
      expect(refused.body.missing).toEqual(
        expect.arrayContaining(['schoolType', 'schoolPhone', 'adminName', 'adminEmail']),
      );
      expect((await prisma.schoolRegistration.findUniqueOrThrow({ where: { id } })).status).toBe('DRAFT');
    });

    it('submits with only the essential details: no documents, address or registration number', async () => {
      const { registrant } = await people(app, fixtures);
      const all = details();
      const essentials = Object.fromEntries(
        (['name', 'schoolType', 'countryCode', 'schoolPhone', 'registrantName', 'registrantEmail', 'adminName', 'adminEmail'] as const).map((k) => [k, all[k]]),
      );
      const id = (await registrant.client.post('/registrations').send({ countryCode: 'GH', ...essentials }).expect(201)).body.id;
      await registrant.client.post(`/registrations/${id}/submit`).expect(200);
    });

    it('submits a complete registration, records the submission, and locks it for the registrant', async () => {
      const { registrant } = await people(app, fixtures);
      const id = await submittedRegistration(registrant.client);

      const view = (await registrant.client.get(`/registrations/${id}`).expect(200)).body;
      expect(view).toMatchObject({ status: 'SUBMITTED', editable: false });
      expect(view.submissions).toMatchObject([{ number: 1, outcome: 'PENDING' }]);
      const [submission] = await prisma.registrationSubmission.findMany({ where: { registrationId: id } });
      expect(submission.snapshot).toMatchObject({
        details: { name: 'Accra Bright Academy', countryCode: 'GH' },
        identifiers: [{ scheme: 'gh.ges' }],
        documents: expect.arrayContaining([expect.objectContaining({ type: 'representative_id' })]),
      });

      await registrant.client.patch(`/registrations/${id}`).send({ name: 'Changed After Submit' }).expect(409);
      await registrant.client.post(`/registrations/${id}/submit`).expect(409);
      await registrant.client.upload(`/registrations/${id}/documents`, 'other', PDF).expect(409);
      expect(await prisma.auditEvent.count({ where: { type: 'REGISTRATION_SUBMITTED', registrationId: id } })).toBe(1);
    });

    it('accepts only one of two simultaneous submissions', async () => {
      const { registrant } = await people(app, fixtures);
      const id = (await registrant.client.post('/registrations').send(details()).expect(201)).body.id;
      await uploadRequired(registrant.client, `/registrations/${id}`);

      const results = await Promise.all([
        registrant.client.post(`/registrations/${id}/submit`),
        registrant.client.post(`/registrations/${id}/submit`),
        registrant.client.post(`/registrations/${id}/submit`),
      ]);

      expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([200, 409, 409]);
      expect(await prisma.registrationSubmission.count({ where: { registrationId: id } })).toBe(1);
    });
  });

  describe('a platform administrator creating a registration for a school', () => {
    it('creates, completes and submits it without a registrant account', async () => {
      const { admin } = await people(app, fixtures);
      const created = await admin.client.post('/platform/registrations').send(details()).expect(201);
      expect(created.body).toMatchObject({ status: 'DRAFT', createdByPlatform: true, registrantAccount: null });
      const base = `/platform/registrations/${created.body.id}`;

      // A draft the platform made is visible to the platform.
      expect((await admin.client.get('/platform/registrations').expect(200)).body.items).toHaveLength(1);
      await admin.client.upload(`${base}/documents`, 'school_registration_certificate', PDF).expect(201);
      await admin.client.upload(`${base}/documents`, 'representative_id', PNG, 'image/png').expect(201);
      const submitted = await admin.client.post(`${base}/submit`).expect(200);

      expect(submitted.body.status).toBe('SUBMITTED');
      const created_ = await prisma.auditEvent.findFirstOrThrow({ where: { type: 'REGISTRATION_CREATED' } });
      expect(created_.actorUserId).toBe(admin.user.id);
    });

    it('guards against duplicates among platform-created registrations too', async () => {
      const { admin } = await people(app, fixtures);
      await admin.client.post('/platform/registrations').send({ name: 'Same School' }).expect(201);
      await admin.client.post('/platform/registrations').send({ name: 'same  school!' }).expect(409);
    });
  });

  describe('platform permissions', () => {
    it('keeps every platform route closed to anyone without its permission', async () => {
      const { registrant, admin, person } = await people(app, fixtures);
      const id = await submittedRegistration(registrant.client);
      const doc = (await prisma.registrationDocument.findFirstOrThrow()).id;
      const readOnly = await person('reader@platform.test', 'Reader', ['platform.registrations.read', 'platform.dashboard.read']);
      const reviewer = await person('reviewer@platform.test', 'Reviewer', ['platform.registrations.read', 'platform.registrations.review']);

      const routes: [string, 'get' | 'post' | 'patch' | 'delete', string, object?][] = [
        ['platform.dashboard.read', 'get', '/platform/dashboard'],
        ['platform.registrations.read', 'get', '/platform/registrations'],
        ['platform.registrations.read', 'get', `/platform/registrations/${id}`],
        ['platform.registrations.read', 'get', `/platform/registrations/${id}/history`],
        ['platform.registrations.read', 'get', `/platform/registrations/${id}/documents/${doc}/content`],
        ['platform.registrations.manage', 'post', '/platform/registrations', {}],
        ['platform.registrations.manage', 'patch', `/platform/registrations/${id}`, { name: 'Edited School' }],
        ['platform.registrations.manage', 'post', `/platform/registrations/${id}/submit`],
        ['platform.registrations.review', 'post', `/platform/registrations/${id}/start-review`],
        ['platform.registrations.review', 'post', `/platform/registrations/${id}/return`, { reason: 'Please correct the details.' }],
        ['platform.registrations.review', 'post', `/platform/registrations/${id}/reject`, { reason: 'Not a real school at all.' }],
        ['platform.registrations.review', 'post', `/platform/registrations/${id}/documents/${doc}/review`, { status: 'ACCEPTED' }],
        ['platform.registrations.approve', 'post', `/platform/registrations/${id}/approve`, { primaryAdministrator: { kind: 'registrant' } }],
        ['platform.schools.manage', 'post', `/platform/schools/${id}/suspend`, { reason: 'Some good reason here.' }],
        ['platform.registrations.approve', 'post', `/platform/schools/${id}/primary-administrator`, { kind: 'registrant' }],
      ];

      // For each route: someone who holds every platform permission except the
      // one it needs is refused, and the administrator is not.
      const holders = new Map<string, Awaited<ReturnType<typeof person>>>();
      const allExcept = async (permission: string) => {
        if (!holders.has(permission)) {
          holders.set(
            permission,
            await person(`no-${permission}@platform.test`, 'Almost Admin', ALL_PLATFORM_PERMISSIONS.filter((p) => p !== permission)),
          );
        }
        return holders.get(permission)!;
      };

      for (const [permission, method, path, body] of routes) {
        const send = (client: typeof admin.client) => client[method](path).send(body ?? {});
        expect((await send(as(app))).status, `${method} ${path} anonymous`).toBe(401);
        expect((await send(registrant.client)).status, `${method} ${path} registrant`).toBe(403);
        expect((await send((await allExcept(permission)).client)).status, `${method} ${path} without ${permission}`).toBe(403);
      }
      // The right permission opens it (administrator holds all of them).
      expect((await admin.client.get('/platform/dashboard').expect(200)).body.registrations).toBeDefined();
      expect((await readOnly.client.get(`/platform/registrations/${id}`)).status).toBe(200);
      expect((await readOnly.client.post(`/platform/registrations/${id}/start-review`)).status).toBe(403);
      expect((await reviewer.client.post(`/platform/registrations/${id}/approve`).send({ primaryAdministrator: { kind: 'registrant' } })).status).toBe(403);
    });

    it('does not treat a school permission as a platform permission', async () => {
      const { person } = await people(app, fixtures);
      const school = await fixtures.school('Some School');
      const member = await person('member@school.test', 'Member');
      await fixtures.schoolMember(member.user.id, school.id, ['school.roles.read', 'school.members.read', 'school.profile.read']);

      await member.client.get('/platform/dashboard').expect(403);
      await member.client.get('/platform/registrations').expect(403);
    });
  });
});
