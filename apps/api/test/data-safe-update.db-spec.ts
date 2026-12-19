import { ConflictException } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type pg from 'pg';
import { vi } from 'vitest';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { StaffService } from '../src/staff/staff.service.js';
import { GuardiansService } from '../src/students/guardians.service.js';
import { ALL_SCHOOL_PERMISSIONS, csv, dataWorld } from './support/data-world.js';
import { connectMigrator, createTestApp, truncateAll } from './support/test-app.js';

describe('Safe updates by import', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let migrator: pg.Client;
  let d: ReturnType<typeof dataWorld>;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    migrator = await connectMigrator();
    d = dataWorld(app);
  });
  beforeEach(() => truncateAll(migrator));
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    await migrator?.end();
    await app?.close();
  });
  type World = Awaited<ReturnType<typeof d.world>>;

  describe('guardians', () => {
    const HEADER = 'Student admission number,First name,Last name,Phone,Email,Relationship,Primary contact,Pays fees,Occupation,Address,Relationship start date';
    const FILE = csv(HEADER, 'A1,Akosua,Boateng,0241000001,akosua@example.test,OTHER,,yes,Pilot,9 New Road,2020-01-01');

    async function family(w: World) {
      const c = w.admin.client;
      const student = async (admissionNumber: string, firstName: string) => (await c.post(`${w.base}/students`).send({ firstName, lastName: 'Boateng', admissionNumber }).expect(201)).body.id as string;
      const [a1, a2] = [await student('A1', 'Ama'), await student('A2', 'Kofi')];
      const link = (studentId: string, body: object) => c.post(`${w.base}/students/${studentId}/guardians`).send(body).expect(201);
      await link(a1, { relationshipType: 'PARENT', isPrimaryContact: true, startedOn: '2024-09-01', person: { firstName: 'Akosua', lastName: 'Boateng', phone: '0241000001', email: 'akosua@example.test', occupation: 'Nurse' } });
      await link(a1, { relationshipType: 'GUARDIAN', isEmergencyContact: true, person: { firstName: 'Yaw', lastName: 'Boateng', phone: '0241000002' } });
      const akosua = await prisma.person.findFirstOrThrow({ where: { schoolId: w.id, firstName: 'Akosua' } });
      await link(a2, { relationshipType: 'PARENT', personId: akosua.id });
      return { a1, a2 };
    }
    const snapshot = async (w: World) => ({
      people: await prisma.person.findMany({ where: { schoolId: w.id }, orderBy: { id: 'asc' } }),
      links: await prisma.studentGuardian.findMany({ where: { schoolId: w.id }, orderBy: { id: 'asc' } }),
    });

    it('changes only the responsibilities and relationship of the matching link', async () => {
      const w = await d.world();
      const other = await d.world('Other School');
      await family(w);
      await family(other);
      const before = await snapshot(w);
      const elsewhere = await snapshot(other);

      const createOnly = await d.validated(w, 'GUARDIANS', FILE);
      expect(createOnly.summary).toMatchObject({ conflict: 1, update: 0, create: 0 });
      expect(await snapshot(w)).toEqual(before);

      expect(await d.run(w, 'GUARDIANS', FILE, 'SAFE_UPDATE')).toMatchObject({ status: 'COMPLETED', updated: 1, created: 0 });
      const after = await snapshot(w);
      // No person is added, replaced or edited: occupation and address in the file are not applied.
      expect(after.people).toEqual(before.people);
      expect(after.links.map((l) => l.id)).toEqual(before.links.map((l) => l.id));
      const changed = after.links.filter((l, i) => JSON.stringify(l) !== JSON.stringify(before.links[i]));
      expect(changed).toHaveLength(1);
      const original = before.links.find((l) => l.id === changed[0].id)!;
      expect(changed[0]).toMatchObject({ relationshipType: 'OTHER', hasFinancialResponsibility: true, isPrimaryContact: true, startedOn: original.startedOn, studentId: original.studentId, personId: original.personId, endedOn: null });
      expect(await snapshot(other)).toEqual(elsewhere);

      // The same file again finds nothing to do.
      const again = await d.validated(w, 'GUARDIANS', FILE, 'SAFE_UPDATE');
      expect(again.summary).toMatchObject({ duplicate: 1, update: 0, create: 0 });
      // Nothing to do is nothing to approve: it cannot be run.
      await d.approve(w, again).expect(409);
      await d.drain();
      expect(await snapshot(w)).toEqual(after);
      // A later hand edit is not undone without someone choosing to update.
      await prisma.studentGuardian.update({ where: { id: changed[0].id }, data: { relationshipType: 'PARENT' } });
      expect((await d.validated(w, 'GUARDIANS', FILE)).summary).toMatchObject({ conflict: 1, update: 0 });
    });

    it('never treats a shared name as the same person', async () => {
      const w = await d.world();
      await family(w);
      const before = await snapshot(w);
      const j = await d.validated(w, 'GUARDIANS', csv(HEADER, 'A1,Akosua,Boateng,0249999999,,OTHER,,yes,,,'), 'SAFE_UPDATE');
      expect(j.summary).toMatchObject({ review: 1, update: 0, create: 0 });
      expect(await snapshot(w)).toEqual(before);
    });

    it('leaves nothing half done when an update fails', async () => {
      const w = await d.world();
      await family(w);
      const ready = await d.validated(w, 'GUARDIANS', FILE, 'SAFE_UPDATE');
      const before = await snapshot(w);
      const events = await prisma.auditEvent.count({ where: { type: 'STUDENT_GUARDIAN_CHANGED' } });
      const service = app.get(GuardiansService);
      const real = service.applyUpdate.bind(service);
      vi.spyOn(service, 'applyUpdate').mockImplementation(async (...args) => {
        await real(...args);
        throw new ConflictException('Refused after writing');
      });
      await d.approve(w, ready).expect(200);
      await d.drain();
      expect(await d.job(w, ready.id)).toMatchObject({ status: 'COMPLETED_WITH_ERRORS', updated: 0, failed: 1 });
      expect(await snapshot(w)).toEqual(before);
      expect(await prisma.auditEvent.count({ where: { type: 'STUDENT_GUARDIAN_CHANGED' } })).toBe(events);
    });

    it('needs the guardian permission and stays inside its school', async () => {
      const w = await d.world();
      const other = await d.world('Other School');
      await family(w);
      const without = await d.member(w.id, ALL_SCHOOL_PERMISSIONS().filter((k) => k !== 'school.students.guardians.manage'));
      await d.upload(w, 'GUARDIANS', FILE, without).expect(403);
      const ready = await d.validated(w, 'GUARDIANS', FILE, 'SAFE_UPDATE');
      await d.approve(w, ready, without).expect(403);
      await d.approve(other, ready).expect(404);
      // The other school has no such student, whatever this one has.
      expect((await d.validated(other, 'GUARDIANS', FILE, 'SAFE_UPDATE')).summary).toMatchObject({ invalid: 1 });
      expect(await prisma.person.count({ where: { schoolId: other.id } })).toBe(0);
    });
  });

  describe('staff', () => {
    const HEADER = 'Staff number,First name,Last name,Email,Phone,Town,Status,Date left,Departments';
    const FILE = csv(HEADER, 'T1,Efua,Ansah,,0240000009,Tema,LEFT,2026-10-01,Arts');

    async function employed(w: World) {
      const c = w.admin.client;
      const science = (await c.post(`${w.base}/staff-departments`).send({ name: 'Science' }).expect(201)).body;
      await c.post(`${w.base}/staff-departments`).send({ name: 'Arts' }).expect(201);
      await c.post(`${w.base}/staff`).send({ firstName: 'Efua', lastName: 'Ansah', staffNumber: 'T1', email: 'efua@example.test', phone: '0240000001', town: 'Accra', dateJoined: '2020-09-01', departmentIds: [science.id] }).expect(201);
      const account = await d.fixtures.user({ email: `staff-${w.id}@example.test` });
      await d.fixtures.membership(account.id, w.id);
      await prisma.staff.updateMany({ where: { schoolId: w.id }, data: { userId: account.id, accountLinkedAt: new Date() } });
    }
    const snapshot = async (w: World) => ({
      staff: await prisma.staff.findMany({ where: { schoolId: w.id }, orderBy: { id: 'asc' }, include: { departments: true } }),
    });

    it('changes profile details only: status, departments, number and account stay', async () => {
      const w = await d.world();
      const other = await d.world('Other School');
      await employed(w);
      await employed(other);
      const [before] = (await snapshot(w)).staff;
      const elsewhere = await snapshot(other);

      expect((await d.validated(w, 'STAFF', FILE)).summary).toMatchObject({ conflict: 1, update: 0 });
      expect(await d.run(w, 'STAFF', FILE, 'SAFE_UPDATE')).toMatchObject({ status: 'COMPLETED', updated: 1, created: 0 });
      const after = await snapshot(w);
      expect(after.staff).toHaveLength(1);
      expect(after.staff[0]).toEqual({ ...before, phone: '0240000009', town: 'Tema', updatedAt: after.staff[0].updatedAt });
      expect(await snapshot(other)).toEqual(elsewhere);

      const again = await d.validated(w, 'STAFF', FILE, 'SAFE_UPDATE');
      expect(again.summary).toMatchObject({ duplicate: 1, update: 0, create: 0 });
      // Nothing to do is nothing to approve: it cannot be run.
      await d.approve(w, again).expect(409);
      await d.drain();
      expect(await snapshot(w)).toEqual(after);
      await prisma.staff.update({ where: { id: before.id }, data: { phone: '0240000077' } });
      expect((await d.validated(w, 'STAFF', FILE)).summary).toMatchObject({ conflict: 1, update: 0 });
    });

    it('does not update an archived record, another number or a namesake', async () => {
      const w = await d.world();
      await employed(w);
      for (const row of ['T2,Efua,Ansah,,0240000009,,,,', ',Efua,Ansah,,0240000009,,,,']) {
        expect((await d.validated(w, 'STAFF', csv(HEADER, row), 'SAFE_UPDATE')).summary).toMatchObject({ review: 1, update: 0, create: 0 });
      }
      expect((await d.validated(w, 'STAFF', csv(HEADER, 'T1,Someone,Else,,0240000009,,,,'), 'SAFE_UPDATE')).summary).toMatchObject({ conflict: 1, update: 0 });
      await prisma.staff.updateMany({ where: { schoolId: w.id }, data: { status: 'ARCHIVED', archivedAt: new Date() } });
      const before = await snapshot(w);
      expect((await d.validated(w, 'STAFF', FILE, 'SAFE_UPDATE')).summary).toMatchObject({ conflict: 1, update: 0 });
      expect(await snapshot(w)).toEqual(before);
    });

    it('leaves nothing half done when an update fails, and needs the staff permission', async () => {
      const w = await d.world();
      await employed(w);
      const without = await d.member(w.id, ALL_SCHOOL_PERMISSIONS().filter((k) => k !== 'school.staff.manage'));
      await d.upload(w, 'STAFF', FILE, without).expect(403);
      const ready = await d.validated(w, 'STAFF', FILE, 'SAFE_UPDATE');
      await d.approve(w, ready, without).expect(403);
      const before = await snapshot(w);
      const events = await prisma.auditEvent.count({ where: { type: 'STAFF_CHANGED' } });
      const service = app.get(StaffService);
      const real = service.applyUpdate.bind(service);
      vi.spyOn(service, 'applyUpdate').mockImplementation(async (...args) => {
        await real(...args);
        throw new ConflictException('Refused after writing');
      });
      await d.approve(w, ready).expect(200);
      await d.drain();
      expect(await d.job(w, ready.id)).toMatchObject({ status: 'COMPLETED_WITH_ERRORS', updated: 0, failed: 1 });
      expect(await snapshot(w)).toEqual(before);
      expect(await prisma.auditEvent.count({ where: { type: 'STAFF_CHANGED' } })).toBe(events);
    });
  });
});
