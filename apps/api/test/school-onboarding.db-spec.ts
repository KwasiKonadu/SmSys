/** Real HTTP and database: a platform administrator adds a school in one step, and it is addressed by its slug. */
import type { NestExpressApplication } from '@nestjs/platform-express';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AccountMail } from '../src/auth/account-mail.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { captureMail } from './support/mail.js';
import { as, people, verified } from './support/onboarding.js';
import { connectMigrator, createTestApp, Fixtures, login, ORIGIN, PASSWORD, truncateAll } from './support/test-app.js';

describe('school onboarding and addresses', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let migrator: pg.Client;
  let fixtures: Fixtures;
  const mail = captureMail();

  beforeAll(async () => {
    app = await createTestApp({}, [], mail.install);
    prisma = app.get(PrismaService);
    migrator = await connectMigrator();
  });
  beforeEach(async () => {
    await app.get(AccountMail).settled();
    await truncateAll(migrator);
    mail.sent.length = 0;
    fixtures = new Fixtures(prisma);
  });
  afterAll(async () => {
    await migrator?.end();
    await app?.close();
  });

  const school = (overrides: Record<string, unknown> = {}) => ({
    name: "St. Mary's School", schoolType: 'basic', countryCode: 'GH', schoolPhone: '+233 20 000 0000',
    adminFirstName: 'Ama', adminLastName: 'Mensah', adminEmail: 'ama@stmarys.test', ...overrides,
  });
  const get = (path: string) => request(app.getHttpServer()).get(path).set('Origin', ORIGIN);

  it('creates the school and invites its administrator, who reaches it by its address once verified', async () => {
    const { admin } = await people(app, fixtures);
    const made = (await admin.client.post('/platform/schools').send(school()).expect(201)).body;
    expect(made).toMatchObject({ slug: 'st-marys-school', primaryAdministrator: { state: 'invited', email: 'ama@stmarys.test' } });

    const listed = (await admin.client.get('/platform/schools?q=mary').expect(200)).body;
    expect(listed.stats).toEqual({ total: 1, active: 0, inactive: 1, newThisMonth: 1 });
    expect(listed.items[0]).toMatchObject({ slug: 'st-marys-school', phone: '+233 20 000 0000', administrator: { name: 'Ama Mensah', accepted: false } });

    const token = made.primaryAdministrator.invitationToken;
    const invited = await request(app.getHttpServer()).post('/invitations/inspect').set('Origin', ORIGIN).send({ token }).expect(200);
    expect(invited.body.schoolSlug).toBe('st-marys-school');
    await request(app.getHttpServer()).post('/invitations/activate').set('Origin', ORIGIN).send({ token, password: PASSWORD }).expect(201);

    let head = as(app, await login(app, 'ama@stmarys.test'));
    expect((await head.get('/schools/st-marys-school/overview').expect(403)).body.code).toBe('EMAIL_NOT_VERIFIED');
    await verified(app, 'ama@stmarys.test');
    head = as(app, await login(app, 'ama@stmarys.test'));
    const bySlug = (await head.get('/schools/st-marys-school/overview').expect(200)).body;
    const byId = (await head.get(`/schools/${made.schoolId}/overview`).expect(200)).body;
    expect(bySlug).toMatchObject({ id: made.schoolId, slug: 'st-marys-school' });
    expect(byId.id).toBe(bySlug.id);
    await head.get('/schools/st-marys-school/members').expect(200);
  });

  it('lets the administrator straight in, and opens the school, when no email can be sent', async () => {
    const quiet = await createTestApp();
    try {
      const { admin } = await people(quiet, fixtures);
      const made = (await admin.client.post('/platform/schools').send(school({ schoolType: undefined, schoolPhone: undefined })).expect(201)).body;
      await request(quiet.getHttpServer()).post('/invitations/activate').set('Origin', ORIGIN).send({ token: made.primaryAdministrator.invitationToken, password: PASSWORD }).expect(201);
      const head = as(quiet, await login(quiet, 'ama@stmarys.test'));
      const overview = (await head.get(`/schools/${made.slug}/overview`).expect(200)).body;
      expect(overview.status).toBe('OPERATIONAL');
      await head.get(`/schools/${made.slug}/members`).expect(200);
    } finally {
      await quiet.close();
    }
  });

  it('numbers a repeated name, refuses a taken or reserved address, and leaves nothing behind when it refuses', async () => {
    const { admin } = await people(app, fixtures);
    await admin.client.post('/platform/schools').send(school({ slug: 'st-marys' })).expect(201);

    await admin.client.post('/platform/schools').send(school({ adminEmail: 'x@stmarys.test' })).expect(409); // same name, same country
    expect((await admin.client.post('/platform/schools').send(school({ name: 'Other School', slug: 'st-marys' })).expect(409)).body.code).toBe('SLUG_TAKEN');
    for (const slug of ['login', 'platform', 'Bad Slug!', 'a', '01a289d8-ce2f-739e-b0c4-82b7522e936a']) {
      await admin.client.post('/platform/schools').send(school({ name: 'Other School', slug })).expect(400);
    }
    expect(await prisma.school.count()).toBe(1);
    expect(await prisma.schoolRegistration.count()).toBe(1);

    await fixtures.school('Hill View');
    const second = (await admin.client.post('/platform/schools').send(school({ name: 'St Marys', countryCode: 'NG' })).expect(201)).body;
    expect(second.slug).toBe('st-marys-2');
  });

  it('is for platform administrators only, and an address gives no access by itself', async () => {
    const { admin, registrant } = await people(app, fixtures);
    await registrant.client.post('/platform/schools').send(school()).expect(403);
    await registrant.client.get('/platform/schools').expect(403);
    const made = (await admin.client.post('/platform/schools').send(school()).expect(201)).body;
    await registrant.client.patch(`/platform/schools/${made.schoolId}/slug`).send({ slug: 'mine' }).expect(403);
    await registrant.client.get('/schools/st-marys-school/overview').expect(404);
    await admin.client.get('/schools/st-marys-school/overview').expect(404); // not a member
    await registrant.client.get('/schools/no-such-school/overview').expect(404);
  });

  it('shows the sign-in page only the name and branding, and follows a renamed address', async () => {
    const { admin } = await people(app, fixtures);
    const made = (await admin.client.post('/platform/schools').send(school()).expect(201)).body;
    expect((await get('/public/schools/st-marys-school').expect(200)).body).toEqual({ slug: 'st-marys-school', name: "St. Mary's School", shortName: null, primaryColor: null, logoVersion: null });
    await get('/public/schools/st-marys-school/logo').expect(404);
    await get('/public/schools/nowhere').expect(404);

    await admin.client.patch(`/platform/schools/${made.schoolId}/slug`).send({ slug: 'st-marys' }).expect(200);
    await get('/public/schools/st-marys').expect(200);
    await get('/public/schools/st-marys-school').expect(404);
    expect(await prisma.auditEvent.count({ where: { schoolId: made.schoolId, type: 'SCHOOL_PROFILE_UPDATED' } })).toBe(1);
  });
});
