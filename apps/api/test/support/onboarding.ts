import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { PrismaService } from '../../src/prisma/prisma.service.js';
import { permissionCatalog } from '../../src/access/permission-catalog.js';
import '../../src/access/permissions/index.js';
import { type Fixtures, login, ORIGIN, type Session } from './test-app.js';

export const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from('test document\n'.repeat(20))]);
export const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);

export const ALL_PLATFORM_PERMISSIONS = permissionCatalog.list('PLATFORM').map((p) => p.key);

/** A valid, complete set of registration details. */
export const details = (overrides: Record<string, unknown> = {}) => ({
  name: 'Accra Bright Academy',
  schoolType: 'basic',
  ownershipType: 'private',
  countryCode: 'GH',
  region: 'Greater Accra',
  district: 'Accra Metropolitan',
  town: 'Accra',
  addressLine: '12 Ring Road',
  schoolPhone: '+233 24 000 0000',
  registrantName: 'Ama Mensah',
  registrantEmail: 'ama@example.test',
  registrantPhone: '+233 20 000 0000',
  registrantRole: 'Proprietor',
  adminName: 'Ama Mensah',
  adminEmail: 'ama@example.test',
  identifiers: [{ scheme: 'gh.ges', value: 'GES/2024/0042' }],
  ...overrides,
});

/** HTTP calls as one signed-in user, with the headers the guards require. */
export function as(app: NestExpressApplication, session?: Session) {
  const server = app.getHttpServer();
  const unsafe = (req: request.Test) => {
    req.set('Origin', ORIGIN);
    return session ? req.set('Cookie', session.header).set('X-CSRF-Token', session.csrfToken) : req;
  };
  return {
    get: (path: string) => {
      const req = request(server).get(path);
      return session ? req.set('Cookie', session.header) : req;
    },
    post: (path: string) => unsafe(request(server).post(path)),
    patch: (path: string) => unsafe(request(server).patch(path)),
    put: (path: string) => unsafe(request(server).put(path)),
    delete: (path: string) => unsafe(request(server).delete(path)),
    upload: (path: string, type: string, bytes: Buffer, contentType = 'application/pdf', fileName = 'document.pdf') =>
      unsafe(request(server).post(path))
        .query({ type, fileName })
        .set('Content-Type', contentType)
        .send(bytes),
  };
}
export type Client = ReturnType<typeof as>;

/** The people most scenarios need. */
export async function people(app: NestExpressApplication, fixtures: Fixtures) {
  const make = async (email: string, fullName: string, permissions?: string[]) => {
    const user = await fixtures.user({ email, fullName });
    if (permissions) await fixtures.platformRole(user.id, permissions);
    return { user, session: await login(app, email), client: undefined as unknown as Client };
  };
  const person = async (email: string, fullName: string, permissions?: string[]) => {
    const p = await make(email, fullName, permissions);
    p.client = as(app, p.session);
    return p;
  };
  return {
    admin: await person('admin@platform.test', 'Platform Admin', ALL_PLATFORM_PERMISSIONS),
    registrant: await person('ama@example.test', 'Ama Mensah'),
    other: await person('kofi@example.test', 'Kofi Other'),
    person,
  };
}

/** Uploads both required documents for a registration, as `client`, at `base`. */
export async function uploadRequired(client: Client, base: string) {
  await client.upload(`${base}/documents`, 'school_registration_certificate', PDF).expect(201);
  await client.upload(`${base}/documents`, 'representative_id', PNG, 'image/png', 'id.png').expect(201);
}

/** A registrant's complete, submitted registration. Returns its id. */
export async function submittedRegistration(client: Client, overrides: Record<string, unknown> = {}) {
  const created = await client.post('/registrations').send(details(overrides)).expect(201);
  const id: string = created.body.id;
  await uploadRequired(client, `/registrations/${id}`);
  await client.post(`/registrations/${id}/submit`).expect(200);
  return id;
}

/** Takes a submitted registration into review and accepts its required documents. */
export async function readyForDecision(admin: Client, id: string) {
  await admin.post(`/platform/registrations/${id}/start-review`).expect(200);
  const detail = await admin.get(`/platform/registrations/${id}`).expect(200);
  for (const doc of detail.body.documents) {
    await admin.post(`/platform/registrations/${id}/documents/${doc.id}/review`).send({ status: 'ACCEPTED' }).expect(200);
  }
}

/**
 * Does what a school administrator does to finish setup, through the API: confirms
 * the settings, schedules a year with a period, and defines a grade. `client` must
 * belong to an administrator of the school.
 */
export async function completeSetup(client: Client, schoolId: string) {
  const base = `/schools/${schoolId}`;
  await client.patch(`${base}/settings`).send({ shortName: 'Bright Academy' }).expect(200);
  const year = await client
    .post(`${base}/academic-years`)
    .send({ name: '2026/2027', startDate: '2026-09-01', endDate: '2027-07-31' })
    .expect(201);
  await client.post(`${base}/academic-years/${year.body.id}/periods`).send({ name: 'Term 1', startDate: '2026-09-01', endDate: '2026-12-15' }).expect(201);
  await client.post(`${base}/academic-years/${year.body.id}/activate`).send({}).expect(200);
  const kind = await client.post(`${base}/structure/kinds`).send({ name: 'Grade' }).expect(201);
  await client.post(`${base}/structure/units`).send({ kindId: kind.body.id, name: 'Grade 1' }).expect(201);
  return { yearId: year.body.id as string, kindId: kind.body.id as string };
}

/**
 * Marks an address verified, as following the emailed link does (account-lifecycle.db-spec covers the link
 * itself). For scenarios about something else.
 */
export async function verified(app: NestExpressApplication, ...emails: string[]) {
  await app.get(PrismaService).user.updateMany({ where: { email: { in: emails } }, data: { emailVerifiedAt: new Date() } });
}
