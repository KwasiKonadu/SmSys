import type { NestExpressApplication } from '@nestjs/platform-express';
import type pg from 'pg';
import { vi } from 'vitest';
import { permissionCatalog } from '../src/access/permission-catalog.js';
import '../src/access/permissions/index.js';
import { AuditService } from '../src/audit/audit.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { DocumentStorage, StorageObjectNotFoundError } from '../src/storage/document-storage.js';
import { as, completeSetup, PNG, type Client } from './support/onboarding.js';
import { connectMigrator, createTestApp, Fixtures, login, truncateAll } from './support/test-app.js';

const ALL_SCHOOL = permissionCatalog.list('SCHOOL').map((p) => p.key);
const READER = ['school.profile.read', 'school.settings.read', 'school.academic.read', 'school.history.read'];

describe('School configuration and academic structure', () => {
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

  let counter = 0;
  /** A school, an administrator holding every permission, a read-only member and a member with almost nothing. */
  async function world(name = 'Bright Academy') {
    const n = ++counter;
    const school = await fixtures.school(name);
    const person = async (label: string, permissions: string[]) => {
      const user = await fixtures.user({ email: `${label}${n}@example.test`, fullName: `${label} ${n}` });
      await fixtures.schoolMember(user.id, school.id, permissions);
      return { user, client: as(app, await login(app, user.email)) };
    };
    return {
      id: school.id,
      base: `/schools/${school.id}`,
      admin: await person('admin', ALL_SCHOOL),
      reader: await person('reader', READER),
      bare: await person('bare', ['school.profile.read']),
    };
  }
  type World = Awaited<ReturnType<typeof world>>;

  const year = (w: World, body: Record<string, unknown> = {}) =>
    w.admin.client.post(`${w.base}/academic-years`).send({ name: '2026/2027', startDate: '2026-09-01', endDate: '2027-07-31', ...body });
  const kind = (w: World, name = 'Grade', extra: Record<string, unknown> = {}) => w.admin.client.post(`${w.base}/structure/kinds`).send({ name, ...extra });
  const unit = (w: World, kindId: string, name: string, extra: Record<string, unknown> = {}) =>
    w.admin.client.post(`${w.base}/structure/units`).send({ kindId, name, ...extra });
  const events = (schoolId: string, type: string) => prisma.auditEvent.findMany({ where: { schoolId, type: type as never }, orderBy: { occurredAt: 'asc' } });

  describe('settings', () => {
    it('starts from regional defaults, shows platform-managed identity separately, and reports what is missing', async () => {
      const w = await world();
      const { body } = await w.admin.client.get(`${w.base}/settings`).expect(200);
      expect(body.platform).toMatchObject({ registeredName: 'Bright Academy', status: 'APPROVED' });
      expect(body.profile).toMatchObject({ countryCode: 'GH', timeZone: 'Africa/Accra', currencyCode: 'GHS', locale: 'en-GH', dateFormat: 'DD/MM/YYYY', workingDays: [1, 2, 3, 4, 5], usesAcademicPeriods: true, logo: null });
      expect(body.complete).toBe(false);
      expect(body.missing.map((m: { field: string }) => m.field)).toEqual(['officialEmail', 'region', 'town', 'addressLine']);
      expect(JSON.stringify(body)).not.toMatch(/storage|sha256/i);
    });

    it('is seeded from the registration it was approved from', async () => {
      const school = await fixtures.school('Seeded School');
      const user = await fixtures.user({ email: 'seed@example.test' });
      await fixtures.schoolMember(user.id, school.id, ALL_SCHOOL);
      await prisma.schoolRegistration.create({
        data: { createdByUserId: user.id, schoolId: school.id, countryCode: 'KE', region: 'Nairobi', town: 'Nairobi', addressLine: '1 Moi Avenue', schoolPhone: '+254 700 000000', status: 'APPROVED' },
      });
      const { body } = await as(app, await login(app, 'seed@example.test')).get(`/schools/${school.id}/settings`).expect(200);
      expect(body.profile).toMatchObject({ countryCode: 'KE', region: 'Nairobi', officialPhone: '+254 700 000000', timeZone: 'Africa/Nairobi', currencyCode: 'KES' });
      expect(body.complete).toBe(false); // seeded values still need an administrator's confirmation
      expect(body.missing).toEqual([]);
    });

    it('is confirmed when an administrator saves it with everything required, and audited with old and new values', async () => {
      const w = await world();
      const saved = await w.admin.client
        .patch(`${w.base}/settings`)
        .send({ officialEmail: 'office@bright.test', region: 'Ashanti', town: 'Kumasi', addressLine: '5 Palace Road', currencyCode: 'ghs', primaryColor: '#1a73e8', workingDays: [5, 1, 2, 3, 4, 4] })
        .expect(200);
      expect(saved.body.complete).toBe(true);
      expect(saved.body.profile).toMatchObject({ currencyCode: 'GHS', workingDays: [1, 2, 3, 4, 5], primaryColor: '#1a73e8' });

      const [confirmed] = await events(w.id, 'SCHOOL_PROFILE_UPDATED');
      expect(confirmed.actorUserId).toBe(w.admin.user.id);
      expect(confirmed.metadata).toMatchObject({ action: 'confirmed', changes: { town: { from: null, to: 'Kumasi' }, region: { from: null, to: 'Ashanti' } } });
      // Unchanged values are not reported as changes.
      expect((confirmed.metadata as { changes: object }).changes).not.toHaveProperty('currencyCode');

      await w.admin.client.patch(`${w.base}/settings`).send({ motto: 'Light and truth' }).expect(200);
      expect((await events(w.id, 'SCHOOL_PROFILE_UPDATED')).map((e) => (e.metadata as { action: string }).action)).toEqual(['confirmed', 'updated']);
      await w.admin.client.patch(`${w.base}/settings`).send({ motto: 'Light and truth' }).expect(200);
      expect(await events(w.id, 'SCHOOL_PROFILE_UPDATED')).toHaveLength(2); // a save that changes nothing leaves no event
    });

    it('refuses identity and platform-managed fields, and invalid values, naming the field', async () => {
      const w = await world();
      for (const body of [{ name: 'Renamed' }, { status: 'OPERATIONAL' }, { schoolId: w.id }, { confirmedAt: '2026-01-01T00:00:00Z' }, { logoStorageKey: 'x' }]) {
        await w.admin.client.patch(`${w.base}/settings`).send(body).expect(400);
      }
      const bad = await w.admin.client
        .patch(`${w.base}/settings`)
        .send({ timeZone: 'Mars/Olympus', currencyCode: 'CEDI', primaryColor: 'blue', dateFormat: 'whenever', weekStartsOn: 9, workingDays: [], locale: 'not a locale', officialEmail: 'nope' })
        .expect(400);
      const fields = (bad.body.message as string[]).map((m) => m.split(':')[0]);
      expect(fields).toEqual(expect.arrayContaining(['timeZone', 'currencyCode', 'primaryColor', 'dateFormat', 'weekStartsOn', 'workingDays', 'locale', 'officialEmail']));
      expect((await prisma.school.findUniqueOrThrow({ where: { id: w.id } })).name).toBe('Bright Academy');
      expect(await events(w.id, 'SCHOOL_PROFILE_UPDATED')).toHaveLength(0);
    });

    it('refuses an update made from a stale copy', async () => {
      const w = await world();
      const first = await w.admin.client.get(`${w.base}/settings`).expect(200);
      await w.admin.client.patch(`${w.base}/settings`).send({ motto: 'One' }).expect(200);
      const stale = await w.admin.client.patch(`${w.base}/settings`).send({ motto: 'Two', expectedUpdatedAt: first.body.profile.updatedAt }).expect(409);
      expect(stale.body.code).toBe('STALE_UPDATE');
      expect((await w.admin.client.get(`${w.base}/settings`)).body.profile.motto).toBe('One');
    });

    it('needs the settings permissions: a reader may look but not change, and a bare member sees nothing', async () => {
      const w = await world();
      await w.reader.client.get(`${w.base}/settings`).expect(200);
      await w.reader.client.patch(`${w.base}/settings`).send({ motto: 'Mine' }).expect(403);
      await w.bare.client.get(`${w.base}/settings`).expect(403);
      await as(app).get(`${w.base}/settings`).expect(401);
    });
  });

  describe('logo', () => {
    const png = (w: World, bytes: Buffer = PNG, type = 'image/png') =>
      w.admin.client.put(`${w.base}/logo`).set('Content-Type', type).send(bytes);

    it('is stored privately, served through the API to members only, and replaced without leaving the old object', async () => {
      const w = await world();
      const storage = app.get(DocumentStorage);
      const added = await png(w).expect(200);
      expect(added.body.profile.logo).toMatchObject({ contentType: 'image/png', sizeBytes: PNG.length });
      expect(JSON.stringify(added.body)).not.toContain('schools/');

      const first = await prisma.schoolProfile.findUniqueOrThrow({ where: { schoolId: w.id } });
      expect(first.logoStorageKey).toMatch(new RegExp(`^schools/${w.id}/logo/`));
      const served = await w.bare.client.get(`${w.base}/logo`).expect(200);
      expect(served.headers['content-type']).toContain('image/png');
      expect(Buffer.from(served.body as Buffer).equals(PNG)).toBe(true);
      await as(app).get(`${w.base}/logo`).expect(401);

      const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40, 2)]);
      await png(w, jpeg, 'image/jpeg').expect(200);
      await expect(storage.get(first.logoStorageKey!)).rejects.toBeInstanceOf(StorageObjectNotFoundError);
      expect((await events(w.id, 'SCHOOL_PROFILE_UPDATED')).map((e) => (e.metadata as { action: string }).action)).toEqual(['logo_added', 'logo_replaced']);

      await w.admin.client.delete(`${w.base}/logo`).expect(200);
      await w.admin.client.get(`${w.base}/logo`).expect(404);
      await w.admin.client.delete(`${w.base}/logo`).expect(404);
    });

    it('refuses files that are not images, too large, or only claim to be', async () => {
      const w = await world();
      await png(w, Buffer.from('<svg onload=alert(1)>'), 'image/png').expect(415);
      await png(w, Buffer.alloc(100, 7), 'image/jpeg').expect(415);
      await png(w, Buffer.concat([PNG, Buffer.alloc(1024 * 1024)])).expect(413);
      await w.admin.client.put(`${w.base}/logo`).set('Content-Type', 'application/pdf').send(Buffer.from('%PDF-1.4')).expect(415);
      await w.reader.client.put(`${w.base}/logo`).set('Content-Type', 'image/png').send(PNG).expect(403);
      expect((await prisma.schoolProfile.findUnique({ where: { schoolId: w.id } }))?.logoStorageKey ?? null).toBeNull();
    });

    it('reports a logo whose object is missing, and one altered in storage', async () => {
      const w = await world();
      await png(w).expect(200);
      const { logoStorageKey } = await prisma.schoolProfile.findUniqueOrThrow({ where: { schoolId: w.id } });
      const storage = app.get(DocumentStorage);
      await storage.put(logoStorageKey!, Buffer.concat([PNG, Buffer.from('tampered')]), { contentType: 'image/png' });
      expect((await w.admin.client.get(`${w.base}/logo`).expect(409)).body.code).toBe('LOGO_CORRUPT');
      await storage.delete(logoStorageKey!);
      await w.admin.client.get(`${w.base}/logo`).expect(404);
    });
  });

  describe('academic years', () => {
    it('are named by the school\'s convention, or by hand', async () => {
      const w = await world();
      const span = await year(w, { name: undefined }).expect(201);
      expect(span.body).toMatchObject({ name: '2026/2027', status: 'DRAFT', startDate: '2026-09-01', endDate: '2027-07-31' });
      await w.admin.client.patch(`${w.base}/settings`).send({ yearNaming: 'START' }).expect(200);
      expect((await year(w, { name: undefined, startDate: '2027-09-01', endDate: '2028-07-31' }).expect(201)).body.name).toBe('2027');
      await w.admin.client.patch(`${w.base}/settings`).send({ yearNaming: 'CUSTOM' }).expect(200);
      const missing = await year(w, { name: undefined, startDate: '2028-09-01', endDate: '2029-07-31' }).expect(400);
      expect(missing.body.message[0]).toMatch(/^name:/);
      expect((await year(w, { name: 'Session A', startDate: '2028-09-01', endDate: '2029-07-31' }).expect(201)).body.name).toBe('Session A');
    });

    it('validate dates, names and overlap, unless the school allows overlapping years', async () => {
      const w = await world();
      await year(w).expect(201);
      expect((await year(w, { startDate: '2027-01-01', endDate: '2026-12-01' }).expect(400)).body.message[0]).toMatch(/^endDate:/);
      await year(w, { startDate: '2026-09-01', endDate: '2031-07-31' }).expect(400); // longer than two years
      await year(w, { name: '2026-2027', startDate: '2030-09-01', endDate: '2031-07-31' }).expect(409); // same name once punctuation is ignored
      const overlap = await year(w, { name: 'Other', startDate: '2027-07-31', endDate: '2028-06-30' }).expect(409);
      expect(overlap.body).toMatchObject({ code: 'ACADEMIC_YEAR_OVERLAP', overlaps: '2026/2027' });
      await year(w, { name: 'Next', startDate: '2027-08-01', endDate: '2028-06-30' }).expect(201); // the day after is fine

      await w.admin.client.patch(`${w.base}/settings`).send({ allowOverlappingYears: true }).expect(200);
      await year(w, { name: 'Parallel', startDate: '2026-09-01', endDate: '2027-07-31' }).expect(201);
    });

    it('move through draft, upcoming, active, completed and archived, refusing every other move', async () => {
      const w = await world();
      const id = (await year(w).expect(201)).body.id;
      const move = (action: string, expected = 200) => w.admin.client.post(`${w.base}/academic-years/${id}/${action}`).send({}).expect(expected);

      await move('complete', 409);
      await move('archive', 409);
      expect((await move('schedule')).body.status).toBe('UPCOMING');
      await move('schedule', 409);
      expect((await move('unschedule')).body.status).toBe('DRAFT');
      await move('schedule');
      const active = (await move('activate')).body;
      expect(active.status).toBe('ACTIVE');
      expect(active.activatedAt).toBeTruthy();
      await move('activate', 409);
      await move('unschedule', 409);
      expect((await move('complete')).body.status).toBe('COMPLETED');
      expect((await move('archive')).body.status).toBe('ARCHIVED');
      expect((await move('restore')).body.status).toBe('COMPLETED');
      await w.admin.client.post(`${w.base}/academic-years/${id}/explode`).send({}).expect(400);

      const row = await prisma.academicYear.findUniqueOrThrow({ where: { id } });
      expect(row).toMatchObject({ status: 'COMPLETED', archivedAt: null });
      expect(row.completedAt).toBeTruthy();
      const trail = (await events(w.id, 'ACADEMIC_YEAR_CHANGED')).map((e) => (e.metadata as { action: string }).action);
      expect(trail).toEqual(['created', 'scheduled', 'unscheduled', 'scheduled', 'activated', 'completed', 'archived', 'restored']);
      expect((await events(w.id, 'ACADEMIC_YEAR_CHANGED')).every((e) => e.actorUserId === w.admin.user.id)).toBe(true);
    });

    it('allow one active year, unless the school allows several', async () => {
      const w = await world();
      const a = (await year(w).expect(201)).body.id;
      const b = (await year(w, { name: '2027/2028', startDate: '2027-09-01', endDate: '2028-07-31' }).expect(201)).body.id;
      await w.admin.client.post(`${w.base}/academic-years/${a}/activate`).send({}).expect(200);
      const refused = await w.admin.client.post(`${w.base}/academic-years/${b}/activate`).send({}).expect(409);
      expect(refused.body).toMatchObject({ code: 'ANOTHER_YEAR_ACTIVE', activeYear: '2026/2027' });
      await w.admin.client.post(`${w.base}/academic-years/${a}/complete`).send({}).expect(200);
      await w.admin.client.post(`${w.base}/academic-years/${b}/activate`).send({}).expect(200);

      await w.admin.client.patch(`${w.base}/settings`).send({ allowOverlappingYears: true }).expect(200);
      const c = (await year(w, { name: 'Evening', startDate: '2027-09-01', endDate: '2028-07-31' }).expect(201)).body.id;
      await w.admin.client.post(`${w.base}/academic-years/${c}/activate`).send({}).expect(200);
    });

    it('keep completed years as history: dates, periods and structure no longer change, nothing is deleted', async () => {
      const w = await world();
      const id = (await year(w).expect(201)).body.id;
      const period = (await w.admin.client.post(`${w.base}/academic-years/${id}/periods`).send({ name: 'Term 1', startDate: '2026-09-01', endDate: '2026-12-15' }).expect(201)).body.id;
      const classes = (await kind(w, 'Class', { yearScoped: true }).expect(201)).body.id;
      const unitId = (await unit(w, classes, '1A', { academicYearId: id }).expect(201)).body.id;
      await w.admin.client.post(`${w.base}/academic-years/${id}/activate`).send({}).expect(200);
      await w.admin.client.post(`${w.base}/academic-years/${id}/complete`).send({}).expect(200);

      for (const attempt of [
        w.admin.client.patch(`${w.base}/academic-years/${id}`).send({ name: 'Renamed' }),
        w.admin.client.post(`${w.base}/academic-years/${id}/periods`).send({ name: 'Term 2', startDate: '2027-01-05', endDate: '2027-04-01' }),
        w.admin.client.patch(`${w.base}/academic-periods/${period}`).send({ name: 'First' }),
        w.admin.client.delete(`${w.base}/academic-periods/${period}`),
        w.admin.client.patch(`${w.base}/structure/units/${unitId}`).send({ name: '1B' }),
        w.admin.client.delete(`${w.base}/structure/units/${unitId}`),
        unit(w, classes, '1B', { academicYearId: id }),
      ]) {
        expect((await attempt.expect(409)).body.code).toBe('ACADEMIC_YEAR_LOCKED');
      }
      expect((await w.admin.client.delete(`${w.base}/academic-years/${id}`).expect(409)).body.code).toBe('ACADEMIC_YEAR_IN_USE');
      expect(await prisma.academicPeriod.count({ where: { schoolId: w.id } })).toBe(1);
      expect((await w.admin.client.get(`${w.base}/academic-years/${id}`).expect(200)).body).toMatchObject({ locked: true, periodCount: 1 });
    });

    it('can only be deleted while a draft with nothing attached, and the deletion is audited', async () => {
      const w = await world();
      const id = (await year(w).expect(201)).body.id;
      await w.admin.client.post(`${w.base}/academic-years/${id}/periods`).send({ name: 'Term 1', startDate: '2026-09-01', endDate: '2026-12-15' }).expect(201);
      await w.admin.client.delete(`${w.base}/academic-years/${id}`).expect(200);
      expect(await prisma.academicPeriod.count()).toBe(0);
      expect((await events(w.id, 'ACADEMIC_YEAR_CHANGED')).at(-1)?.metadata).toMatchObject({ action: 'deleted', name: '2026/2027', periodsDeleted: 1 });
      const scheduled = (await year(w).expect(201)).body.id;
      await w.admin.client.post(`${w.base}/academic-years/${scheduled}/schedule`).send({}).expect(200);
      await w.admin.client.delete(`${w.base}/academic-years/${scheduled}`).expect(409);
    });
  });

  describe('academic periods', () => {
    it('are named and ordered by the school, kept inside the year, and never overlap', async () => {
      const w = await world();
      const id = (await year(w).expect(201)).body.id;
      const add = (name: string, startDate: string, endDate: string) => w.admin.client.post(`${w.base}/academic-years/${id}/periods`).send({ name, startDate, endDate });

      await add('Term 2', '2027-01-05', '2027-04-02').expect(201);
      await add('Term 1', '2026-09-01', '2026-12-15').expect(201);
      await add('Term 3', '2027-04-20', '2027-07-31').expect(201);
      const { body } = await w.admin.client.get(`${w.base}/academic-years/${id}`).expect(200);
      expect(body.periods.map((p: { name: string }) => p.name)).toEqual(['Term 1', 'Term 2', 'Term 3']);

      expect((await add('Early', '2026-08-01', '2026-08-30').expect(400)).body.message[0]).toMatch(/^startDate:/);
      expect((await add('Late', '2027-07-01', '2027-08-30').expect(400)).body.message[0]).toMatch(/^endDate:/);
      expect((await add('Backwards', '2027-03-01', '2027-02-01').expect(400)).body.message[0]).toMatch(/^endDate:/);
      expect((await add('term 1', '2027-05-01', '2027-05-02').expect(409)).body.code).toBe('ACADEMIC_PERIOD_NAME_TAKEN');
      expect((await add('Half term', '2026-10-20', '2026-10-24').expect(409)).body).toMatchObject({ code: 'ACADEMIC_PERIOD_OVERLAP', overlaps: 'Term 1' });
      await add('One day', '2027-04-03', '2027-04-03').expect(201); // a single day is a valid period
    });

    it('support other shapes: semesters, and a school with no periods at all', async () => {
      const w = await world();
      const id = (await year(w).expect(201)).body.id;
      await w.admin.client.post(`${w.base}/academic-years/${id}/periods`).send({ name: 'Fall semester', startDate: '2026-09-01', endDate: '2027-01-15' }).expect(201);
      await w.admin.client.post(`${w.base}/academic-years/${id}/periods`).send({ name: 'Spring semester', startDate: '2027-01-16', endDate: '2027-07-31' }).expect(201);
      await w.admin.client.patch(`${w.base}/settings`).send({ usesAcademicPeriods: false }).expect(200);
      expect((await w.admin.client.get(`${w.base}/academic-years`).expect(200)).body.settings.usesAcademicPeriods).toBe(false);
    });

    it('can be edited and deleted, and a year cannot shrink past its periods', async () => {
      const w = await world();
      const id = (await year(w).expect(201)).body.id;
      const period = (await w.admin.client.post(`${w.base}/academic-years/${id}/periods`).send({ name: 'Term 1', startDate: '2026-09-01', endDate: '2026-12-15' }).expect(201)).body;
      const moved = await w.admin.client.patch(`${w.base}/academic-periods/${period.id}`).send({ endDate: '2026-12-10' }).expect(200);
      expect(moved.body.endDate).toBe('2026-12-10');
      expect((await events(w.id, 'ACADEMIC_PERIOD_CHANGED')).at(-1)?.metadata).toMatchObject({ action: 'updated', changes: { endDate: { from: '2026-12-15', to: '2026-12-10' } } });

      const shrink = await w.admin.client.patch(`${w.base}/academic-years/${id}`).send({ startDate: '2026-10-01' }).expect(409);
      expect(shrink.body.code).toBe('PERIODS_OUTSIDE_YEAR');
      await w.admin.client.patch(`${w.base}/academic-years/${id}`).send({ endDate: '2027-08-31' }).expect(200);
      const stale = await w.admin.client.patch(`${w.base}/academic-periods/${period.id}`).send({ name: 'First term', expectedUpdatedAt: period.updatedAt }).expect(409);
      expect(stale.body.code).toBe('STALE_UPDATE');

      await w.admin.client.delete(`${w.base}/academic-periods/${period.id}`).expect(200);
      await w.admin.client.delete(`${w.base}/academic-periods/${period.id}`).expect(404);
    });
  });

  describe('academic structure', () => {
    it('lets two schools model themselves differently, with their own labels', async () => {
      const primary = await world('Primary School');
      const college = await world('Sixth Form College');
      const stage = (await kind(primary, 'Stage').expect(201)).body.id;
      const grade = (await kind(primary, 'Grade').expect(201)).body.id;
      const klass = (await kind(primary, 'Class', { yearScoped: true, pluralName: 'Classes' }).expect(201)).body.id;
      const yr = (await year(primary).expect(201)).body.id;
      const lower = (await unit(primary, stage, 'Lower primary').expect(201)).body.id;
      const g1 = (await unit(primary, grade, 'Grade 1', { parentIds: [lower], code: 'G1' }).expect(201)).body.id;
      await unit(primary, klass, '1 Blue', { academicYearId: yr, parentIds: [g1] }).expect(201);

      await kind(college, 'Department').expect(201);
      await kind(college, 'Course').expect(201);

      const mine = (await primary.admin.client.get(`${primary.base}/structure`).expect(200)).body;
      expect(mine.kinds.map((k: { name: string }) => k.name)).toEqual(['Stage', 'Grade', 'Class']);
      expect(mine.kinds[2]).toMatchObject({ pluralName: 'Classes', yearScoped: true, rank: 2 });
      expect(mine.units.find((u: { name: string }) => u.name === 'Grade 1')).toMatchObject({ parentIds: [lower], childCount: 1, code: 'G1' });
      const theirs = (await college.admin.client.get(`${college.base}/structure`).expect(200)).body;
      expect(theirs.kinds.map((k: { name: string }) => k.name)).toEqual(['Department', 'Course']);
      expect(theirs.units).toEqual([]);
    });

    it('supports a unit under several parents, and parents of any lower tier', async () => {
      const w = await world();
      const grade = (await kind(w, 'Grade').expect(201)).body.id;
      const stream = (await kind(w, 'Stream').expect(201)).body.id;
      const g7 = (await unit(w, grade, 'Grade 7').expect(201)).body.id;
      const g8 = (await unit(w, grade, 'Grade 8').expect(201)).body.id;
      const mixed = (await unit(w, stream, 'Mixed science', { parentIds: [g7, g8, g7] }).expect(201)).body;
      const view = () => w.admin.client.get(`${w.base}/structure`).then((r) => r.body.units.find((u: { id: string }) => u.id === mixed.id));
      expect((await view()).parentIds.sort((a: string, b: string) => a.localeCompare(b))).toEqual([g7, g8].sort((a, b) => a.localeCompare(b)));

      await w.admin.client.patch(`${w.base}/structure/units/${mixed.id}`).send({ parentIds: [g8] }).expect(200);
      expect((await view()).parentIds).toEqual([g8]);
      expect((await events(w.id, 'STRUCTURE_CHANGED')).at(-1)?.metadata).toMatchObject({ action: 'unit_updated', changes: { parents: { from: expect.any(Array), to: ['Grade 8'] } } });
      await w.admin.client.patch(`${w.base}/structure/units/${mixed.id}`).send({ parentIds: [] }).expect(200);
      expect((await view()).parentIds).toEqual([]);
    });

    it('keeps the tiers ordered, so nothing can sit under something of its own tier or below', async () => {
      const w = await world();
      const grade = (await kind(w, 'Grade').expect(201)).body.id;
      const klass = (await kind(w, 'Class').expect(201)).body.id;
      const house = (await kind(w, 'House', { rank: 1 }).expect(201)).body.id; // parallel to Class, same rank
      const g1 = (await unit(w, grade, 'Grade 1').expect(201)).body.id;
      const c1 = (await unit(w, klass, 'Class A', { parentIds: [g1] }).expect(201)).body.id;
      const h1 = (await unit(w, house, 'Red').expect(201)).body.id;

      expect((await unit(w, grade, 'Grade 2', { parentIds: [c1] }).expect(400)).body.message[0]).toMatch(/^parentIds:/); // a grade under a class
      await unit(w, klass, 'Class B', { parentIds: [h1] }).expect(400); // same rank
      await w.admin.client.patch(`${w.base}/structure/units/${g1}`).send({ parentIds: [g1] }).expect(400); // itself

      const conflict = await w.admin.client.patch(`${w.base}/structure/kinds/${grade}`).send({ rank: 5 }).expect(409);
      expect(conflict.body.code).toBe('RANK_CONFLICT');
      await w.admin.client.patch(`${w.base}/structure/kinds/${grade}`).send({ rank: 0, name: 'Year group' }).expect(200);
      expect(await prisma.structureUnitLink.count()).toBe(1);
    });

    it('ties year-scoped tiers to an academic year, and keeps persistent units out of them', async () => {
      const w = await world();
      const grade = (await kind(w, 'Grade').expect(201)).body.id;
      const klass = (await kind(w, 'Class', { yearScoped: true }).expect(201)).body.id;
      const y1 = (await year(w).expect(201)).body.id;
      const y2 = (await year(w, { name: '2027/2028', startDate: '2027-09-01', endDate: '2028-07-31' }).expect(201)).body.id;
      const g1 = (await unit(w, grade, 'Grade 1').expect(201)).body.id;

      expect((await unit(w, klass, '1A').expect(400)).body.message[0]).toMatch(/^academicYearId:/);
      expect((await unit(w, grade, 'Grade 2', { academicYearId: y1 }).expect(400)).body.message[0]).toMatch(/^academicYearId:/);
      const a = (await unit(w, klass, '1A', { academicYearId: y1, parentIds: [g1] }).expect(201)).body.id;
      await unit(w, klass, '1A', { academicYearId: y1 }).expect(409); // same name, same year
      const next = (await unit(w, klass, '1A', { academicYearId: y2, parentIds: [g1] }).expect(201)).body.id; // new year, same name
      expect(next).not.toBe(a);

      const other = (await kind(w, 'Club', { yearScoped: true, rank: 5 }).expect(201)).body.id;
      const club = (await unit(w, other, 'Chess', { academicYearId: y1 }).expect(201)).body.id;
      await unit(w, klass, '1B', { academicYearId: y2, parentIds: [club] }).expect(400); // a parent from another year
      await unit(w, grade, 'Grade 3', { parentIds: [club] }).expect(400);

      const filtered = (await w.admin.client.get(`${w.base}/structure`).query({ academicYearId: y2 }).expect(200)).body;
      expect(filtered.units.map((u: { id: string }) => u.id).sort((a: string, b: string) => a.localeCompare(b))).toEqual([g1, next].sort((a, b) => a.localeCompare(b)));
      await w.admin.client.patch(`${w.base}/structure/kinds/${klass}`).send({ yearScoped: false }).expect(409); // has units
    });

    it('archives what is in use, deletes only what nothing refers to, and audits each', async () => {
      const w = await world();
      const grade = (await kind(w, 'Grade').expect(201)).body.id;
      const klass = (await kind(w, 'Class').expect(201)).body.id;
      const g1 = (await unit(w, grade, 'Grade 1').expect(201)).body.id;
      const c1 = (await unit(w, klass, 'Class A', { parentIds: [g1] }).expect(201)).body.id;

      expect((await w.admin.client.delete(`${w.base}/structure/units/${g1}`).expect(409)).body.code).toBe('UNIT_IN_USE');
      expect((await w.admin.client.delete(`${w.base}/structure/kinds/${grade}`).expect(409)).body.code).toBe('TIER_IN_USE');
      await w.admin.client.patch(`${w.base}/structure/units/${g1}`).send({ status: 'ARCHIVED' }).expect(200);
      expect(await prisma.structureUnitLink.count()).toBe(1); // the history of what sat under it stays
      await unit(w, klass, 'Class B', { parentIds: [g1] }).expect(400); // nothing new under an archived unit
      await w.admin.client.patch(`${w.base}/structure/units/${g1}`).send({ status: 'ACTIVE' }).expect(200);

      await w.admin.client.delete(`${w.base}/structure/units/${c1}`).expect(200);
      await w.admin.client.delete(`${w.base}/structure/units/${g1}`).expect(200);
      await w.admin.client.delete(`${w.base}/structure/kinds/${grade}`).expect(200);
      expect((await events(w.id, 'STRUCTURE_CHANGED')).map((e) => (e.metadata as { action: string }).action)).toEqual([
        'kind_created', 'kind_created', 'unit_created', 'unit_created', 'unit_archived', 'unit_restored', 'unit_deleted', 'unit_deleted', 'kind_deleted',
      ]);
    });

    it('refuses duplicate tier and unit names, and malformed input', async () => {
      const w = await world();
      const grade = (await kind(w).expect(201)).body.id;
      await kind(w, 'grade').expect(409);
      await unit(w, grade, 'Grade 1').expect(201);
      await unit(w, grade, 'grade 1').expect(409);
      await unit(w, grade, '').expect(400);
      await unit(w, grade, 'G', { code: '!!' }).expect(400);
      await unit(w, 'not-a-uuid', 'G').expect(400);
      await kind(w, 'X', { rank: -1 }).expect(400);
    });
  });

  describe('subjects', () => {
    async function structure(w: World) {
      const grade = (await kind(w, 'Grade').expect(201)).body.id;
      const g1 = (await unit(w, grade, 'Grade 1').expect(201)).body.id;
      const g9 = (await unit(w, grade, 'Grade 9').expect(201)).body.id;
      return { grade, g1, g9 };
    }
    const subject = (w: World, body: Record<string, unknown>) => w.admin.client.post(`${w.base}/subjects`).send(body);

    it('are created with codes and categories, and unique by name and code', async () => {
      const w = await world();
      const cat = (await w.admin.client.post(`${w.base}/subject-categories`).send({ name: 'Sciences' }).expect(201)).body.id;
      const maths = (await subject(w, { name: 'Mathematics', code: 'MATH', categoryId: cat, description: 'Number and shape' }).expect(201)).body;
      expect(maths).toMatchObject({ code: 'MATH', status: 'ACTIVE', categoryId: cat });
      await subject(w, { name: 'mathematics' }).expect(409);
      expect((await subject(w, { name: 'Further Maths', code: 'math' }).expect(409)).body.code).toBe('SUBJECT_CODE_TAKEN');
      await subject(w, { name: 'No code' }).expect(201);
      await subject(w, { name: 'Also no code' }).expect(201); // several subjects may have no code
      await subject(w, { name: 'Bad category', categoryId: '0198f0a0-0000-7000-8000-000000000000' }).expect(400);
      await w.admin.client.post(`${w.base}/subject-categories`).send({ name: 'sciences' }).expect(409);

      expect((await w.admin.client.delete(`${w.base}/subject-categories/${cat}`).expect(409)).body.code).toBe('CATEGORY_IN_USE');
      const list = (await w.admin.client.get(`${w.base}/subjects`).expect(200)).body;
      expect(list.categories).toEqual([expect.objectContaining({ name: 'Sciences', subjectCount: 1 })]);
      expect(list.subjects.map((s: { name: string }) => s.name)).toEqual(['Also no code', 'Mathematics', 'No code']);
    });

    it('are offered only where the school says, at several places at once, compulsory or elective', async () => {
      const w = await world();
      const { g1, g9 } = await structure(w);
      const french = (await subject(w, { name: 'French' }).expect(201)).body.id;
      const maths = (await subject(w, { name: 'Mathematics' }).expect(201)).body.id;

      const added = await w.admin.client.post(`${w.base}/subjects/${french}/offerings`).send({ unitIds: [g9], requirement: 'ELECTIVE' }).expect(201);
      expect(added.body).toMatchObject({ added: 1, alreadyOffered: 0 });
      expect(added.body.offerings).toHaveLength(1); // the ids, so a teacher can be assigned at once
      await w.admin.client.post(`${w.base}/subjects/${maths}/offerings`).send({ unitIds: [g1, g9] }).expect(201);
      expect((await w.admin.client.post(`${w.base}/subjects/${maths}/offerings`).send({ unitIds: [g1, g9] }).expect(201)).body).toMatchObject({ added: 0, alreadyOffered: 2 });

      const atG1 = (await w.admin.client.get(`${w.base}/subjects`).query({ unitId: g1 }).expect(200)).body.subjects;
      expect(atG1.map((s: { name: string }) => s.name)).toEqual(['Mathematics']); // French is not taught in Grade 1
      const all = (await w.admin.client.get(`${w.base}/subjects`).expect(200)).body.subjects;
      expect(all.find((s: { name: string }) => s.name === 'French').offerings).toEqual([expect.objectContaining({ unitId: g9, requirement: 'ELECTIVE', unitName: 'Grade 9', kindName: 'Grade' })]);

      const offering = all.find((s: { name: string }) => s.name === 'French').offerings[0].id;
      await w.admin.client.patch(`${w.base}/subject-offerings/${offering}`).send({ requirement: 'COMPULSORY' }).expect(200);
      expect((await prisma.subjectOffering.findUniqueOrThrow({ where: { id: offering } })).requirement).toBe('COMPULSORY');
      await w.admin.client.delete(`${w.base}/subject-offerings/${offering}`).expect(200);
      expect(await prisma.subjectOffering.count()).toBe(2);
      expect((await events(w.id, 'SUBJECT_CHANGED')).map((e) => (e.metadata as { action: string }).action)).toEqual([
        'subject_created', 'subject_created', 'offering_added', 'offering_added', 'offering_updated', 'offering_removed',
      ]);
    });

    it('go inactive rather than disappear once offered, and an inactive subject is not offered further', async () => {
      const w = await world();
      const { g1, g9 } = await structure(w);
      const id = (await subject(w, { name: 'Latin' }).expect(201)).body.id;
      await w.admin.client.post(`${w.base}/subjects/${id}/offerings`).send({ unitIds: [g1] }).expect(201);
      expect((await w.admin.client.delete(`${w.base}/subjects/${id}`).expect(409)).body.code).toBe('SUBJECT_IN_USE');
      await w.admin.client.patch(`${w.base}/subjects/${id}`).send({ status: 'INACTIVE' }).expect(200);
      expect((await w.admin.client.post(`${w.base}/subjects/${id}/offerings`).send({ unitIds: [g9] }).expect(409)).body.code).toBe('SUBJECT_INACTIVE');
      expect(await prisma.subjectOffering.count()).toBe(1); // the existing offering remains as history
      expect((await w.admin.client.get(`${w.base}/subjects`).query({ status: 'ACTIVE' }).expect(200)).body.subjects).toEqual([]);

      const unused = (await subject(w, { name: 'Unused' }).expect(201)).body.id;
      await w.admin.client.delete(`${w.base}/subjects/${unused}`).expect(200);
      expect((await events(w.id, 'SUBJECT_CHANGED')).map((e) => (e.metadata as { action: string }).action)).toContain('subject_deactivated');
    });

    it('cannot be offered at archived units or units of other schools', async () => {
      const w = await world();
      const other = await world('Other School');
      const { g1 } = await structure(w);
      const foreign = await (async () => {
        const k = (await kind(other).expect(201)).body.id;
        return (await unit(other, k, 'Their grade').expect(201)).body.id;
      })();
      const id = (await subject(w, { name: 'Art' }).expect(201)).body.id;
      await w.admin.client.post(`${w.base}/subjects/${id}/offerings`).send({ unitIds: [foreign] }).expect(400);
      await w.admin.client.patch(`${w.base}/structure/units/${g1}`).send({ status: 'ARCHIVED' }).expect(200);
      await w.admin.client.post(`${w.base}/subjects/${id}/offerings`).send({ unitIds: [g1] }).expect(400);
      expect(await prisma.subjectOffering.count()).toBe(0);
    });
  });

  describe('setup checklist and operational activation', () => {
    async function approvedSchool() {
      // A real approval: the primary administrator is the registrant.
      const { people, submittedRegistration, readyForDecision } = await import('./support/onboarding.js');
      const p = await people(app, fixtures);
      const id = await submittedRegistration(p.registrant.client);
      await readyForDecision(p.admin.client, id);
      const approved = await p.admin.client.post(`/platform/registrations/${id}/approve`).send({ primaryAdministrator: { kind: 'registrant' } }).expect(200);
      return { ...p, schoolId: approved.body.schoolId as string, base: `/schools/${approved.body.schoolId}` };
    }

    it('lists every item, saying what is still needed, and which items hold up activation', async () => {
      const s = await approvedSchool();
      const { body } = await s.registrant.client.get(`${s.base}/overview`).expect(200);
      expect(body.setup.items.map((i: { key: string; required: boolean }) => [i.key, i.required])).toEqual([
        ['primary_administrator_active', true],
        ['administrator_role_current', true],
        ['school_profile', true],
        ['academic_year', true],
        ['academic_periods', true],
        ['academic_structure', true],
        ['subjects', false],
      ]);
      expect(body.setup.complete).toBe(false);
      expect(body.setup.items.find((i: { key: string }) => i.key === 'school_profile').detail).toMatch(/save/i);
    });

    it('is calculated from the real configuration, item by item', async () => {
      const s = await approvedSchool();
      const state = async () => {
        const { body } = await s.registrant.client.get(`${s.base}/overview`).expect(200);
        return Object.fromEntries(body.setup.items.map((i: { key: string; complete: boolean }) => [i.key, i.complete])) as Record<string, boolean>;
      };
      const rc = s.registrant.client;
      expect(await state()).toMatchObject({ school_profile: false, academic_year: false, academic_periods: false, academic_structure: false, subjects: false });

      await rc.patch(`${s.base}/settings`).send({ motto: 'Hello' }).expect(200);
      expect(await state()).toMatchObject({ school_profile: true, academic_year: false });

      const y = (await rc.post(`${s.base}/academic-years`).send({ name: 'Y1', startDate: '2026-09-01', endDate: '2027-07-31' }).expect(201)).body.id;
      expect(await state()).toMatchObject({ academic_year: false }); // a draft is not enough
      await rc.post(`${s.base}/academic-years/${y}/schedule`).send({}).expect(200);
      expect(await state()).toMatchObject({ academic_year: true, academic_periods: false });
      await rc.post(`${s.base}/academic-years/${y}/periods`).send({ name: 'T1', startDate: '2026-09-01', endDate: '2026-12-15' }).expect(201);
      expect(await state()).toMatchObject({ academic_periods: true });

      const k = (await rc.post(`${s.base}/structure/kinds`).send({ name: 'Grade' }).expect(201)).body.id;
      expect(await state()).toMatchObject({ academic_structure: false }); // a tier with nothing in it
      const u = (await rc.post(`${s.base}/structure/units`).send({ kindId: k, name: 'G1' }).expect(201)).body.id;
      expect(await state()).toMatchObject({ academic_structure: true });
      await rc.patch(`${s.base}/structure/units/${u}`).send({ status: 'ARCHIVED' }).expect(200);
      expect(await state()).toMatchObject({ academic_structure: false }); // archived units do not count
      await rc.patch(`${s.base}/structure/units/${u}`).send({ status: 'ACTIVE' }).expect(200);

      const overview = (await rc.get(`${s.base}/overview`).expect(200)).body;
      expect(overview.setup.complete).toBe(true); // subjects are optional
      expect((await rc.post(`${s.base}/subjects`).send({ name: 'Maths' }).expect(201)).body.id).toBeTruthy();
      expect(await state()).toMatchObject({ subjects: true });

      await rc.post(`${s.base}/academic-years/${y}/activate`).send({}).expect(200);
      await rc.post(`${s.base}/academic-years/${y}/complete`).send({}).expect(200);
      expect(await state()).toMatchObject({ academic_year: false, academic_periods: false }); // nothing current any more
    });

    it('does not ask for periods from a school that does not use them', async () => {
      const s = await approvedSchool();
      const rc = s.registrant.client;
      await rc.patch(`${s.base}/settings`).send({ usesAcademicPeriods: false }).expect(200);
      const y = (await rc.post(`${s.base}/academic-years`).send({ name: 'Y1', startDate: '2026-09-01', endDate: '2027-07-31' }).expect(201)).body.id;
      await rc.post(`${s.base}/academic-years/${y}/activate`).send({}).expect(200);
      const { body } = await rc.get(`${s.base}/overview`).expect(200);
      expect(body.setup.items.find((i: { key: string }) => i.key === 'academic_periods')).toMatchObject({ complete: true, detail: expect.stringMatching(/not needed/i) });
    });

    it('must be complete before the school becomes operational, whoever asks', async () => {
      const s = await approvedSchool();
      const rc = s.registrant.client;
      const refusedByPlatform = await s.admin.client.post(`/platform/schools/${s.schoolId}/operational`).send({}).expect(409);
      expect(refusedByPlatform.body).toMatchObject({ code: 'SETUP_INCOMPLETE', missing: ['school_profile', 'academic_year', 'academic_periods', 'academic_structure'] });
      const refusedBySchool = await rc.post(`${s.base}/setup/complete`).send({}).expect(409);
      expect(refusedBySchool.body.code).toBe('SETUP_INCOMPLETE');
      expect((await prisma.school.findUniqueOrThrow({ where: { id: s.schoolId } })).status).toBe('SETUP_IN_PROGRESS');

      await completeSetup(rc, s.schoolId);
      await rc.post(`${s.base}/setup/complete`).send({}).expect(200);
      expect((await prisma.school.findUniqueOrThrow({ where: { id: s.schoolId } })).status).toBe('OPERATIONAL');
      const [event] = await prisma.auditEvent.findMany({ where: { schoolId: s.schoolId, type: 'SCHOOL_STATUS_CHANGED' }, orderBy: { occurredAt: 'desc' }, take: 1 });
      expect(event).toMatchObject({ actorUserId: s.registrant.user.id });
      await rc.post(`${s.base}/setup/complete`).send({}).expect(409); // already operational
    });

    it('can be declared complete only by someone holding the permission', async () => {
      const w = await world();
      await w.reader.client.post(`${w.base}/setup/complete`).send({}).expect(403);
      await as(app).post(`${w.base}/setup/complete`).send({}).expect(401);
    });

    it('is not undone by editing afterwards: an operational school keeps working and can still be configured', async () => {
      const s = await approvedSchool();
      await completeSetup(s.registrant.client, s.schoolId);
      await s.registrant.client.post(`${s.base}/setup/complete`).send({}).expect(200);
      await s.registrant.client.post(`${s.base}/subjects`).send({ name: 'Science' }).expect(201);
      await s.registrant.client.patch(`${s.base}/settings`).send({ motto: 'Onward' }).expect(200);
    });
  });

  describe('permissions', () => {
    it('are all registered, described and granted to the school administrator role', async () => {
      const keys = ['school.settings.read', 'school.settings.manage', 'school.academic.read', 'school.calendar.manage', 'school.structure.manage', 'school.subjects.manage', 'school.setup.complete', 'school.history.read'];
      for (const key of keys) expect(permissionCatalog.get(key)).toMatchObject({ scope: 'SCHOOL', description: expect.any(String) });
    });

    it('are checked on every route: each write needs its own permission, reads need theirs, anonymous gets 401', async () => {
      const w = await world();
      const y = (await year(w).expect(201)).body.id;
      const p = (await w.admin.client.post(`${w.base}/academic-years/${y}/periods`).send({ name: 'T1', startDate: '2026-09-01', endDate: '2026-12-15' }).expect(201)).body.id;
      const k = (await kind(w).expect(201)).body.id;
      const u = (await unit(w, k, 'G1').expect(201)).body.id;
      const s = (await w.admin.client.post(`${w.base}/subjects`).send({ name: 'Maths' }).expect(201)).body.id;
      const c = (await w.admin.client.post(`${w.base}/subject-categories`).send({ name: 'Core' }).expect(201)).body.id;

      const writes: [string, string, object?][] = [
        ['patch', `${w.base}/settings`, { motto: 'x' }],
        ['put', `${w.base}/logo`],
        ['delete', `${w.base}/logo`],
        ['post', `${w.base}/academic-years`, { name: 'N', startDate: '2030-01-01', endDate: '2030-12-01' }],
        ['patch', `${w.base}/academic-years/${y}`, { name: 'N' }],
        ['post', `${w.base}/academic-years/${y}/activate`, {}],
        ['delete', `${w.base}/academic-years/${y}`],
        ['post', `${w.base}/academic-years/${y}/periods`, { name: 'T9', startDate: '2027-01-01', endDate: '2027-02-01' }],
        ['patch', `${w.base}/academic-periods/${p}`, { name: 'N' }],
        ['delete', `${w.base}/academic-periods/${p}`],
        ['post', `${w.base}/structure/kinds`, { name: 'Z' }],
        ['patch', `${w.base}/structure/kinds/${k}`, { name: 'Z' }],
        ['delete', `${w.base}/structure/kinds/${k}`],
        ['post', `${w.base}/structure/units`, { kindId: k, name: 'Z' }],
        ['patch', `${w.base}/structure/units/${u}`, { name: 'Z' }],
        ['delete', `${w.base}/structure/units/${u}`],
        ['post', `${w.base}/subjects`, { name: 'Z' }],
        ['patch', `${w.base}/subjects/${s}`, { name: 'Z' }],
        ['delete', `${w.base}/subjects/${s}`],
        ['post', `${w.base}/subjects/${s}/offerings`, { unitIds: [u] }],
        ['post', `${w.base}/subject-categories`, { name: 'Z' }],
        ['patch', `${w.base}/subject-categories/${c}`, { name: 'Z' }],
        ['delete', `${w.base}/subject-categories/${c}`],
        ['post', `${w.base}/setup/complete`, {}],
      ];
      const reads = [`${w.base}/settings`, `${w.base}/academic-years`, `${w.base}/academic-years/${y}`, `${w.base}/structure`, `${w.base}/subjects`, `${w.base}/configuration-history`];
      const call = (client: Client, [method, path, body]: [string, string, object?]) => {
        const req = (client as unknown as Record<string, (p: string) => import('supertest').Test>)[method](path);
        return body ? req.send(body) : req;
      };
      for (const write of writes) {
        expect((await call(w.reader.client, write)).status, `reader ${write[0]} ${write[1]}`).toBe(403);
        expect((await call(w.bare.client, write)).status, `bare ${write[0]} ${write[1]}`).toBe(403);
        expect((await call(as(app), write)).status, `anonymous ${write[0]} ${write[1]}`).toBe(401);
      }
      for (const read of reads) {
        expect((await w.reader.client.get(read)).status, `reader ${read}`).toBe(200);
        expect((await w.bare.client.get(read)).status, `bare ${read}`).toBe(403);
        expect((await as(app).get(read)).status, `anonymous ${read}`).toBe(401);
      }
      // Nothing above changed anything.
      expect(await prisma.academicYear.count()).toBe(1);
      expect(await prisma.subject.count()).toBe(1);
    });

    it('are separate: each management permission opens only its own area', async () => {
      const w = await world();
      const only = async (permission: string) => {
        const user = await fixtures.user({ email: `${permission.replace(/\W/g, '')}@example.test` });
        await fixtures.schoolMember(user.id, w.id, ['school.academic.read', permission]);
        return as(app, await login(app, user.email));
      };
      const calendar = await only('school.calendar.manage');
      await calendar.post(`${w.base}/academic-years`).send({ name: 'Y1', startDate: '2026-09-01', endDate: '2027-07-31' }).expect(201);
      await calendar.post(`${w.base}/structure/kinds`).send({ name: 'Grade' }).expect(403);
      await calendar.post(`${w.base}/subjects`).send({ name: 'Maths' }).expect(403);
      await calendar.patch(`${w.base}/settings`).send({ motto: 'x' }).expect(403);

      const structure = await only('school.structure.manage');
      await structure.post(`${w.base}/structure/kinds`).send({ name: 'Grade' }).expect(201);
      await structure.post(`${w.base}/academic-years`).send({ name: 'Z1', startDate: '2030-09-01', endDate: '2031-07-31' }).expect(403);

      const subjects = await only('school.subjects.manage');
      await subjects.post(`${w.base}/subjects`).send({ name: 'Maths' }).expect(201);
      await subjects.post(`${w.base}/structure/kinds`).send({ name: 'Other' }).expect(403);

      const settings = await only('school.settings.manage');
      await settings.patch(`${w.base}/settings`).send({ motto: 'xx' }).expect(200);
      await settings.get(`${w.base}/settings`).expect(403); // managing does not include reading
      await settings.post(`${w.base}/subjects`).send({ name: 'Maths 2' }).expect(403);
    });
  });

  describe('tenant isolation', () => {
    it('keeps every school\'s configuration out of reach of every other school, by path and by id', async () => {
      const a = await world('School A');
      const b = await world('School B');
      const y = (await year(a).expect(201)).body.id;
      const p = (await a.admin.client.post(`${a.base}/academic-years/${y}/periods`).send({ name: 'T1', startDate: '2026-09-01', endDate: '2026-12-15' }).expect(201)).body.id;
      const k = (await kind(a).expect(201)).body.id;
      const u = (await unit(a, k, 'G1').expect(201)).body.id;
      const s = (await a.admin.client.post(`${a.base}/subjects`).send({ name: 'Maths' }).expect(201)).body.id;
      await a.admin.client.put(`${a.base}/logo`).set('Content-Type', 'image/png').send(PNG).expect(200);

      // B's administrator cannot use A's path at all: not a member, indistinguishable from missing.
      for (const path of [`${a.base}/settings`, `${a.base}/academic-years`, `${a.base}/structure`, `${a.base}/subjects`, `${a.base}/logo`, `${a.base}/configuration-history`]) {
        await b.admin.client.get(path).expect(404);
      }
      await b.admin.client.post(`${a.base}/academic-years`).send({ name: 'Mine', startDate: '2030-01-01', endDate: '2030-12-01' }).expect(404);

      // Nor can they reach A's records by id through their own school.
      await b.admin.client.get(`${b.base}/academic-years/${y}`).expect(404);
      await b.admin.client.patch(`${b.base}/academic-years/${y}`).send({ name: 'Hijack' }).expect(404);
      await b.admin.client.post(`${b.base}/academic-years/${y}/activate`).send({}).expect(404);
      await b.admin.client.post(`${b.base}/academic-years/${y}/periods`).send({ name: 'T2', startDate: '2027-01-05', endDate: '2027-04-01' }).expect(404);
      await b.admin.client.patch(`${b.base}/academic-periods/${p}`).send({ name: 'Hijack' }).expect(404);
      await b.admin.client.delete(`${b.base}/academic-periods/${p}`).expect(404);
      await b.admin.client.patch(`${b.base}/structure/kinds/${k}`).send({ name: 'Hijack' }).expect(404);
      await b.admin.client.delete(`${b.base}/structure/kinds/${k}`).expect(404);
      await b.admin.client.patch(`${b.base}/structure/units/${u}`).send({ name: 'Hijack' }).expect(404);
      await b.admin.client.delete(`${b.base}/structure/units/${u}`).expect(404);
      await b.admin.client.patch(`${b.base}/subjects/${s}`).send({ name: 'Hijack' }).expect(404);
      await b.admin.client.delete(`${b.base}/subjects/${s}`).expect(404);
      await b.admin.client.post(`${b.base}/subjects/${s}/offerings`).send({ unitIds: [u] }).expect(404);
      // And cannot build on them: A's year and units are not valid choices for B.
      const bk = (await kind(b, 'Class', { yearScoped: true }).expect(201)).body.id;
      await unit(b, bk, '1A', { academicYearId: y }).expect(400);
      await unit(b, bk, '1A', { academicYearId: undefined, parentIds: [u] }).expect(400);

      expect(await prisma.academicYear.findMany({ where: { schoolId: b.id } })).toEqual([]);
      expect((await prisma.academicYear.findUniqueOrThrow({ where: { id: y } })).name).toBe('2026/2027');
      expect(await b.admin.client.get(`${b.base}/logo`).expect(404).then((r) => r.status)).toBe(404);
    });

    it('is enforced by the database too: a row cannot refer to another school\'s row', async () => {
      const a = await world('School A');
      const b = await world('School B');
      const k = (await kind(a).expect(201)).body.id;
      const u = (await unit(a, k, 'G1').expect(201)).body.id;
      const s = (await b.admin.client.post(`${b.base}/subjects`).send({ name: 'Maths' }).expect(201)).body.id;
      const y = (await year(a).expect(201)).body.id;
      const attempts = [
        `INSERT INTO subject_offerings (id, school_id, subject_id, unit_id) VALUES (gen_random_uuid(), '${b.id}', '${s}', '${u}')`,
        `INSERT INTO structure_units (id, school_id, kind_id, name, name_key, updated_at) VALUES (gen_random_uuid(), '${b.id}', '${k}', 'X', 'x', now())`,
        `INSERT INTO academic_periods (id, school_id, academic_year_id, name, name_key, start_date, end_date, updated_at) VALUES (gen_random_uuid(), '${b.id}', '${y}', 'T', 't', '2026-09-01', '2026-10-01', now())`,
        `INSERT INTO structure_unit_links (school_id, parent_id, child_id) VALUES ('${b.id}', '${u}', '${u}')`,
      ];
      for (const sql of attempts) await expect(migrator.query(sql), sql).rejects.toThrow(/violates/);
    });

    it('is not what a platform administrator\'s permissions open: platform roles grant nothing in a school', async () => {
      const w = await world();
      const user = await fixtures.user({ email: 'platform@example.test' });
      await fixtures.platformRole(user.id, permissionCatalog.list('PLATFORM').map((p) => p.key));
      const client = as(app, await login(app, 'platform@example.test'));
      await client.get(`${w.base}/settings`).expect(404);
      await client.post(`${w.base}/subjects`).send({ name: 'Maths' }).expect(404);
    });
  });

  describe('audit history', () => {
    it('shows who changed what and when, newest first, to those allowed to see it', async () => {
      const w = await world();
      await w.admin.client.patch(`${w.base}/settings`).send({ motto: 'One' }).expect(200);
      const y = (await year(w).expect(201)).body.id;
      await w.admin.client.post(`${w.base}/academic-years/${y}/activate`).send({}).expect(200);
      const { body } = await w.reader.client.get(`${w.base}/configuration-history`).expect(200);
      expect(body.events.map((e: { type: string }) => e.type)).toEqual(['ACADEMIC_YEAR_CHANGED', 'ACADEMIC_YEAR_CHANGED', 'SCHOOL_PROFILE_UPDATED']);
      expect(body.events[0]).toMatchObject({ actor: { fullName: w.admin.user.fullName }, metadata: { action: 'activated', name: '2026/2027' } });
      await w.bare.client.get(`${w.base}/configuration-history`).expect(403);
      expect((await w.reader.client.get(`${w.base}/configuration-history`).query({ limit: 1 }).expect(200)).body.events).toHaveLength(1);
      await w.reader.client.get(`${w.base}/configuration-history`).query({ limit: 9999 }).expect(400);
    });

    it('never records secrets or storage locations, and keeps its own school\'s events apart', async () => {
      const a = await world('A');
      const b = await world('B');
      await a.admin.client.put(`${a.base}/logo`).set('Content-Type', 'image/png').send(PNG).expect(200);
      await year(b).expect(201);
      const all = await prisma.auditEvent.findMany({ where: { schoolId: a.id } });
      expect(JSON.stringify(all)).not.toMatch(/schools\/|sha256|storage|password/i);
      expect((await b.admin.client.get(`${b.base}/configuration-history`).expect(200)).body.events).toHaveLength(1);
      expect(all.every((e) => e.schoolId === a.id)).toBe(true);
    });

    it('keeps the attribution of old changes when the person who made them is later removed', async () => {
      const w = await world();
      await year(w).expect(201);
      await prisma.schoolMembership.updateMany({ where: { userId: w.admin.user.id }, data: { status: 'ENDED' } });
      const { body } = await w.reader.client.get(`${w.base}/configuration-history`).expect(200);
      expect(body.events[0].actor).toMatchObject({ id: w.admin.user.id });
    });
  });

  describe('concurrency and transactions', () => {
    it('lets only one of several simultaneous overlapping years through', async () => {
      const w = await world();
      const results = await Promise.all(
        Array.from({ length: 6 }, (_, i) => year(w, { name: `Year ${i}`, startDate: '2026-09-01', endDate: '2027-07-31' })),
      );
      expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([201, 409, 409, 409, 409, 409]);
      expect(await prisma.academicYear.count()).toBe(1);
    });

    it('lets only one of several simultaneous activations win', async () => {
      const w = await world();
      const ids = await Promise.all(
        [0, 1, 2].map(async (i) => (await year(w, { name: `Y${i}`, startDate: `${2030 + i * 2}-09-01`, endDate: `${2031 + i * 2}-07-31` }).expect(201)).body.id as string),
      );
      const results = await Promise.all(ids.map((id) => w.admin.client.post(`${w.base}/academic-years/${id}/activate`).send({})));
      expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([200, 409, 409]);
      expect(await prisma.academicYear.count({ where: { status: 'ACTIVE' } })).toBe(1);
    });

    it('lets only one of several simultaneous identical subjects or periods through', async () => {
      const w = await world();
      const subjects = await Promise.all(Array.from({ length: 5 }, () => w.admin.client.post(`${w.base}/subjects`).send({ name: 'Maths', code: 'M' })));
      expect(subjects.filter((r) => r.status === 201)).toHaveLength(1);
      expect(subjects.filter((r) => r.status === 409)).toHaveLength(4);

      const y = (await year(w).expect(201)).body.id;
      const periods = await Promise.all(Array.from({ length: 4 }, () => w.admin.client.post(`${w.base}/academic-years/${y}/periods`).send({ name: 'T1', startDate: '2026-09-01', endDate: '2026-12-15' })));
      expect(periods.filter((r) => r.status === 201)).toHaveLength(1);
    });

    it('serialises updates to one record: the later of two stale edits is refused', async () => {
      const w = await world();
      const created = (await year(w).expect(201)).body;
      const edits = await Promise.all(
        ['A', 'B', 'C'].map((name) => w.admin.client.patch(`${w.base}/academic-years/${created.id}`).send({ name: `Name ${name}`, expectedUpdatedAt: created.updatedAt })),
      );
      expect(edits.map((e) => e.status).sort((a, b) => a - b)).toEqual([200, 409, 409]);
    });

    it('leaves nothing behind when a change fails part-way: the change and its audit event stand or fall together', async () => {
      const w = await world();
      const audit = app.get(AuditService);
      const spy = vi.spyOn(audit, 'record').mockRejectedValueOnce(new Error('audit store unavailable'));
      await year(w).expect(500);
      spy.mockRestore();
      expect(await prisma.academicYear.count()).toBe(0);

      const created = (await year(w).expect(201)).body;
      vi.spyOn(audit, 'record').mockRejectedValueOnce(new Error('audit store unavailable'));
      await w.admin.client.post(`${w.base}/academic-years/${created.id}/activate`).send({}).expect(500);
      vi.restoreAllMocks();
      expect((await prisma.academicYear.findUniqueOrThrow({ where: { id: created.id } })).status).toBe('DRAFT');

      // A structure change replaces several rows; a failure keeps the old links.
      const grade = (await kind(w, 'Grade').expect(201)).body.id;
      const klass = (await kind(w, 'Class').expect(201)).body.id;
      const g1 = (await unit(w, grade, 'G1').expect(201)).body.id;
      const g2 = (await unit(w, grade, 'G2').expect(201)).body.id;
      const c = (await unit(w, klass, 'C', { parentIds: [g1] }).expect(201)).body.id;
      vi.spyOn(audit, 'record').mockRejectedValueOnce(new Error('audit store unavailable'));
      await w.admin.client.patch(`${w.base}/structure/units/${c}`).send({ parentIds: [g2] }).expect(500);
      vi.restoreAllMocks();
      expect((await prisma.structureUnitLink.findMany({ where: { childId: c } })).map((l) => l.parentId)).toEqual([g1]);
    });

    it('removes a newly stored logo again when the change cannot be recorded', async () => {
      const w = await world();
      const storage = app.get(DocumentStorage);
      const put = vi.spyOn(storage, 'put');
      vi.spyOn(app.get(AuditService), 'record').mockRejectedValueOnce(new Error('audit store unavailable'));
      await w.admin.client.put(`${w.base}/logo`).set('Content-Type', 'image/png').send(PNG).expect(500);
      vi.restoreAllMocks();
      const key = put.mock.calls[0]?.[0] as string;
      expect(key).toMatch(/^schools\//);
      await expect(storage.get(key)).rejects.toBeInstanceOf(StorageObjectNotFoundError);
      expect((await prisma.schoolProfile.findUnique({ where: { schoolId: w.id } }))?.logoStorageKey ?? null).toBeNull();
    });

    it('answers 503 when storage is down, and changes nothing', async () => {
      const w = await world();
      const storage = app.get(DocumentStorage);
      const { StorageUnavailableError } = await import('../src/storage/document-storage.js');
      vi.spyOn(storage, 'put').mockRejectedValueOnce(new StorageUnavailableError('put', new Error('down')));
      const refused = await w.admin.client.put(`${w.base}/logo`).set('Content-Type', 'image/png').send(PNG).expect(503);
      vi.restoreAllMocks();
      expect(refused.body.code).toBe('STORAGE_UNAVAILABLE');
      expect((await prisma.schoolProfile.findUnique({ where: { schoolId: w.id } }))?.logoStorageKey ?? null).toBeNull();
    });
  });
});
