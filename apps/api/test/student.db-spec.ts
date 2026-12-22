import type { NestExpressApplication } from '@nestjs/platform-express';
import type pg from 'pg';
import request from 'supertest';
import { vi } from 'vitest';
import { permissionCatalog } from '../src/access/permission-catalog.js';
import '../src/access/permissions/index.js';
import { AuditService } from '../src/audit/audit.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { DocumentStorage, StorageUnavailableError } from '../src/storage/document-storage.js';
import { as, PDF, PNG, type Client } from './support/onboarding.js';
import { connectMigrator, createTestApp, Fixtures, login, ORIGIN, truncateAll } from './support/test-app.js';

const ALL_SCHOOL = permissionCatalog.list('SCHOOL').map((p) => p.key);
const STUDENT_PERMISSIONS = ALL_SCHOOL.filter((k) => /^school\.(students|enrollments|progression)\./.test(k));
const READER = ['school.profile.read', 'school.students.read', 'school.enrollments.read', 'school.academic.read'];

describe('Student management', () => {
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
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    await migrator?.end();
    await app?.close();
  });

  let counter = 0;
  async function world(name = 'Bright Academy') {
    const n = ++counter;
    const school = await fixtures.school(name);
    const person = async (label: string, permissions: string[]) => {
      const user = await fixtures.user({ email: `${label}${n}@example.test`, fullName: `${label} ${n}` });
      await fixtures.schoolMember(user.id, school.id, permissions);
      return { user, client: as(app, await login(app, user.email)) };
    };
    const narrow: Record<string, Awaited<ReturnType<typeof person>>> = {};
    for (const key of STUDENT_PERMISSIONS) narrow[key] = await person(key.replace(/\W/g, ''), ['school.profile.read', key]);
    return { id: school.id, base: `/schools/${school.id}`, admin: await person('admin', ALL_SCHOOL), reader: await person('reader', READER), bare: await person('bare', ['school.profile.read']), narrow };
  }
  type World = Awaited<ReturnType<typeof world>>;

  const student = (w: World, body: Record<string, unknown> = {}) => w.admin.client.post(`${w.base}/students`).send({ firstName: 'Ama', lastName: 'Owusu', ...body });
  const makeStudent = async (w: World, body: Record<string, unknown> = {}) => (await student(w, body).expect(201)).body as { id: string; updatedAt: string; name: string; status: string };
  const events = (schoolId: string, type: string) => prisma.auditEvent.findMany({ where: { schoolId, type: type as never }, orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }] });
  const actions = async (schoolId: string, type: string) => (await events(schoolId, type)).map((e) => (e.metadata as { action: string }).action);
  let seq = 0;
  /** An active student with a number of their own, so tests can create many. */
  const active = (w: World, body: Record<string, unknown> = {}) => makeStudent(w, { admissionNumber: `A-${++seq}`, ...body });

  /**
   * An active year with Grade 1-3 (not tied to a year, so they carry over), a year-scoped class 1A, and an upcoming year
   * 2027/2028 with its own class 1A, so students can move forward.
   */
  async function academics(w: World, label = '') {
    const c = w.admin.client;
    const year = (await c.post(`${w.base}/academic-years`).send({ name: `2026/2027${label}`, startDate: '2026-09-01', endDate: '2027-07-31' }).expect(201)).body;
    await c.post(`${w.base}/academic-years/${year.id}/activate`).send({}).expect(200);
    const next = (await c.post(`${w.base}/academic-years`).send({ name: `2027/2028${label}`, startDate: '2027-09-01', endDate: '2028-07-31' }).expect(201)).body;
    const gradeKind = (await c.post(`${w.base}/structure/kinds`).send({ name: `Grade${label}` }).expect(201)).body;
    const classKind = (await c.post(`${w.base}/structure/kinds`).send({ name: `Class${label}`, yearScoped: true, rank: 5 }).expect(201)).body;
    const grade = async (name: string, sortOrder: number) => (await c.post(`${w.base}/structure/units`).send({ kindId: gradeKind.id, name, sortOrder }).expect(201)).body;
    const [g1, g2, g3] = [await grade('Grade 1', 1), await grade('Grade 2', 2), await grade('Grade 3', 3)];
    const klass = (await c.post(`${w.base}/structure/units`).send({ kindId: classKind.id, name: '1A', academicYearId: year.id }).expect(201)).body;
    const klassNext = (await c.post(`${w.base}/structure/units`).send({ kindId: classKind.id, name: '1A', academicYearId: next.id }).expect(201)).body;
    return { year, next, g1, g2, g3, klass, klassNext, gradeKind };
  }
  const enroll = (w: World, studentId: string, body: Record<string, unknown>) => w.admin.client.post(`${w.base}/students/${studentId}/enrollments`).send(body);
  const progress = (w: World, body: Record<string, unknown>) => w.admin.client.post(`${w.base}/progression`).send(body);

  async function uploader(w: World, who: 'admin' | 'reader' | 'bare' = 'admin') {
    const session = await login(app, w[who].user.email);
    return (studentId: string, query: Record<string, unknown> = {}, bytes: Buffer = PDF, type = 'application/pdf') =>
      request(app.getHttpServer())
        .post(`${w.base}/students/${studentId}/documents`)
        .query({ category: 'Birth certificate', title: 'Birth certificate', fileName: 'birth.pdf', ...query })
        .set('Origin', ORIGIN).set('Cookie', session.header).set('X-CSRF-Token', session.csrfToken).set('Content-Type', type)
        .send(bytes);
  }

  describe('student records', () => {
    it('saves a record from names alone, gives it the next admission number, and records who created it', async () => {
      const w = await world();
      const created = await student(w).expect(201);
      expect(created.body).toMatchObject({ name: 'Ama Owusu', status: 'ACTIVE', admissionNumber: expect.stringMatching(/^\d{4}-0001$/), dateOfBirth: null, photo: null, currentEnrollments: [], guardianCount: 0 });
      const [event] = await events(w.id, 'STUDENT_CHANGED');
      expect(event).toMatchObject({ actorUserId: w.admin.user.id, schoolId: w.id });
      expect(event.metadata).toMatchObject({ action: 'created', studentId: created.body.id, status: 'ACTIVE' });
      expect((await student(w, { status: 'DRAFT' }).expect(201)).body).toMatchObject({ status: 'DRAFT', admissionNumber: expect.stringMatching(/^\d{4}-0002$/) });
      expect(await prisma.enrollment.count()).toBe(0);
    });

    it('becomes active with an admission number, and keeps identity, contact, previous school and extra details', async () => {
      const w = await world();
      const created = await student(w, {
        admissionNumber: 'ADM/2026/001', otherNames: 'Kofi', displayName: 'Ammy', gender: 'FEMALE', dateOfBirth: '2015-03-02', nationality: 'Ghanaian',
        email: 'ama@family.test', phone: '+233 24 111 2222', addressLine: '12 Palm Road', town: 'Accra', region: 'Greater Accra', postalAddress: 'P.O. Box 4',
        registeredOn: '2026-08-20', previousSchool: 'Sunrise Primary', previousSchoolNotes: 'Left after Grade 2', transferInfo: 'Transfer letter 2026-08-01', extra: { House: 'Blue' },
      }).expect(201);
      expect(created.body).toMatchObject({
        status: 'ACTIVE', admissionNumber: 'ADM/2026/001', otherNames: 'Kofi', displayName: 'Ammy', gender: 'FEMALE', dateOfBirth: '2015-03-02', nationality: 'Ghanaian',
        postalAddress: 'P.O. Box 4', registeredOn: '2026-08-20', previousSchool: 'Sunrise Primary', transferInfo: 'Transfer letter 2026-08-01', extra: { House: 'Blue' },
      });
    });

    it('validates input and names the field', async () => {
      const w = await world();
      const bad: [Record<string, unknown>, string][] = [
        [{ firstName: '' }, 'firstName'], [{ lastName: '' }, 'lastName'], [{ dateOfBirth: '2999-01-01' }, 'dateOfBirth'], [{ gender: 'X' }, 'gender'],
        [{ email: 'nope' }, 'email'], [{ phone: 'abc' }, 'phone'], [{ admissionNumber: '!!' }, 'admissionNumber'], [{ unknown: 1 }, 'unknown'],
      ];
      for (const [body, field] of bad) {
        const res = await student(w, body).expect(400);
        expect(JSON.stringify(res.body.message), field).toContain(field);
      }
      expect(await prisma.student.count()).toBe(0);
      expect(await prisma.person.count()).toBe(0);
    });

    it('edits a record, audits the change without copying personal details, and refuses a stale copy', async () => {
      const w = await world();
      const s = await active(w, { dateOfBirth: '2015-03-02', phone: '+233 24 111 2222' });
      const edited = await w.admin.client.patch(`${w.base}/students/${s.id}`).send({ lastName: 'Mensah', phone: '+233 20 999 8888', dateOfBirth: '2014-01-05', town: 'Kumasi', expectedUpdatedAt: s.updatedAt }).expect(200);
      expect(edited.body).toMatchObject({ lastName: 'Mensah', town: 'Kumasi', dateOfBirth: '2014-01-05' });
      const [, updated] = await events(w.id, 'STUDENT_CHANGED');
      expect(updated.metadata).toMatchObject({ action: 'updated', fields: expect.arrayContaining(['lastName', 'phone', 'dateOfBirth', 'town']) });
      expect(JSON.stringify(updated.metadata)).not.toMatch(/999 8888|111 2222|2014-01-05|2015-03-02|Kumasi/);
      expect((await w.admin.client.patch(`${w.base}/students/${s.id}`).send({ town: 'Tamale', expectedUpdatedAt: s.updatedAt }).expect(409)).body.code).toBe('STALE_UPDATE');
    });

    it('records that gender changed, but never its value', async () => {
      const w = await world();
      const s = await active(w, { gender: 'FEMALE' });
      await w.admin.client.patch(`${w.base}/students/${s.id}`).send({ gender: 'MALE' }).expect(200);
      const [, updated] = await events(w.id, 'STUDENT_CHANGED');
      expect(updated.metadata).toMatchObject({ action: 'updated', fields: ['gender'], changes: {} });
      expect(JSON.stringify(await prisma.auditEvent.findMany({ where: { schoolId: w.id } }))).not.toMatch(/FEMALE|"MALE"/);
    });

    it('completes a draft later; a record from before numbers were automatic is given one when it becomes active', async () => {
      const w = await world();
      const d = await makeStudent(w, { status: 'DRAFT' });
      await prisma.student.update({ where: { id: d.id }, data: { admissionNumber: null, admissionKey: null } });
      const now = await w.admin.client.post(`${w.base}/students/${d.id}/status`).send({ status: 'ACTIVE' }).expect(200);
      expect(now.body).toMatchObject({ status: 'ACTIVE', registeredOn: expect.any(String), admissionNumber: expect.stringMatching(/^\d{4}-\d{4}$/) });
      await w.admin.client.patch(`${w.base}/students/${d.id}`).send({ admissionNumber: null }).expect(400);
      await w.admin.client.post(`${w.base}/students/${d.id}/status`).send({ status: 'DRAFT' }).expect(409);
    });

    it('archives and restores, hiding archived students from the default list but keeping the record and its number', async () => {
      const w = await world();
      const s = await active(w, { admissionNumber: 'KEEP-1' });
      const archived = await w.admin.client.post(`${w.base}/students/${s.id}/status`).send({ status: 'ARCHIVED', reason: 'Duplicate' }).expect(200);
      expect(archived.body.status).toBe('ARCHIVED');
      expect((await w.admin.client.get(`${w.base}/students`).expect(200)).body.total).toBe(0);
      expect((await w.admin.client.get(`${w.base}/students`).query({ scope: 'all' }).expect(200)).body.total).toBe(1);
      expect((await w.admin.client.get(`${w.base}/students`).query({ status: 'ARCHIVED' }).expect(200)).body.total).toBe(1);
      await w.admin.client.patch(`${w.base}/students/${s.id}`).send({ town: 'X1' }).expect(409);
      await student(w, { admissionNumber: 'keep 1' }).expect(409); // the number stays reserved
      expect((await w.admin.client.post(`${w.base}/students/${s.id}/status`).send({ status: 'ACTIVE' }).expect(200)).body).toMatchObject({ status: 'ACTIVE', archivedAt: null });
      expect(await actions(w.id, 'STUDENT_CHANGED')).toEqual(['created', 'archived', 'restored']);
    });

    it('searches, filters, sorts and pages, and does not confuse status with enrolment', async () => {
      const w = await world();
      const a = await academics(w);
      const zed = await active(w, { firstName: 'Zed', lastName: 'Zulu', admissionNumber: 'S-100', email: 'zed@home.test', phone: '+233 24 000 1111', gender: 'MALE' });
      const bea = await active(w, { firstName: 'Bea', lastName: 'Adjei', admissionNumber: 'S-200', gender: 'FEMALE' });
      await active(w, { firstName: 'Cy', lastName: 'Boateng', admissionNumber: 'S-300' });
      await makeStudent(w, { firstName: 'Drafty', lastName: 'Draft', status: 'DRAFT' });
      await enroll(w, zed.id, { academicYearId: a.year.id, unitId: a.klass.id }).expect(201);
      await enroll(w, bea.id, { academicYearId: a.year.id, unitId: a.g1.id }).expect(201);
      const get = async (q: Record<string, unknown>) => (await w.admin.client.get(`${w.base}/students`).query(q).expect(200)).body;
      const names = (b: { items: { name: string }[] }) => b.items.map((i) => i.name);

      expect(names(await get({}))).toEqual(['Bea Adjei', 'Cy Boateng', 'Drafty Draft', 'Zed Zulu']);
      expect(names(await get({ search: 'zulu' }))).toEqual(['Zed Zulu']);
      expect(names(await get({ search: 's-200' }))).toEqual(['Bea Adjei']);
      expect(names(await get({ search: 'home.test' }))).toEqual(['Zed Zulu']);
      expect(names(await get({ search: '24 000' }))).toEqual(['Zed Zulu']);
      expect(names(await get({ status: 'DRAFT' }))).toEqual(['Drafty Draft']);
      expect(names(await get({ gender: 'FEMALE' }))).toEqual(['Bea Adjei']);
      expect(names(await get({ enrolled: 'yes' }))).toEqual(['Bea Adjei', 'Zed Zulu']);
      expect(names(await get({ enrolled: 'no' }))).toEqual(['Cy Boateng', 'Drafty Draft']);
      expect(names(await get({ academicYearId: a.year.id, unitId: a.klass.id }))).toEqual(['Zed Zulu']);
      expect(names(await get({ academicYearId: a.year.id, enrolled: 'no' }))).toEqual(['Cy Boateng', 'Drafty Draft']);
      expect(names(await get({ academicYearId: a.next.id }))).toEqual([]);
      expect(names(await get({ sort: 'number' }))).toEqual(['Drafty Draft', 'Zed Zulu', 'Bea Adjei', 'Cy Boateng']);
      const page = await get({ pageSize: 2, page: 2 });
      expect(names(page)).toEqual(['Drafty Draft', 'Zed Zulu']);
      expect(page).toMatchObject({ total: 4, page: 2, pageSize: 2 });
      const listed = (await get({ search: 'Zed' })).items[0];
      expect(listed.enrollments[0]).toMatchObject({ academicYear: { name: '2026/2027' }, unit: { name: '1A' } });
    });

    it('deletes a record nothing refers to, and keeps one with history', async () => {
      const w = await world();
      const a = await academics(w);
      const fresh = await makeStudent(w);
      await w.admin.client.delete(`${w.base}/students/${fresh.id}`).expect(200);
      expect(await prisma.student.count()).toBe(0);
      expect(await prisma.person.count()).toBe(0);
      const kept = await active(w);
      await enroll(w, kept.id, { academicYearId: a.year.id, unitId: a.klass.id }).expect(201);
      expect((await w.admin.client.delete(`${w.base}/students/${kept.id}`).expect(409)).body.code).toBe('STUDENT_IN_USE');
      const other = await active(w);
      await (await uploader(w))(other.id).expect(201);
      expect((await w.admin.client.delete(`${w.base}/students/${other.id}`).expect(409)).body.code).toBe('STUDENT_IN_USE');
      expect(await prisma.student.count()).toBe(2);
    });
  });

  describe('admission numbers', () => {
    it('are unique within a school regardless of case and punctuation, but not across schools', async () => {
      const w = await world();
      const v = await world('Other School');
      await student(w, { admissionNumber: 'ADM-001' }).expect(201);
      for (const dup of ['adm001', 'Adm 001', 'ADM.001']) expect((await student(w, { admissionNumber: dup }).expect(409)).body.code, dup).toBe('ADMISSION_NUMBER_TAKEN');
      await student(v, { admissionNumber: 'ADM-001' }).expect(201);
      const other = await active(w);
      expect((await w.admin.client.patch(`${w.base}/students/${other.id}`).send({ admissionNumber: 'adm-001' }).expect(409)).body.code).toBe('ADMISSION_NUMBER_TAKEN');
      expect(await prisma.student.count({ where: { schoolId: w.id } })).toBe(2);
    });

    it('are enforced by the database as well', async () => {
      const w = await world();
      const s = await active(w, { admissionNumber: 'DB-1' });
      const row = await prisma.student.findUniqueOrThrow({ where: { id: s.id } });
      const person = await prisma.person.create({ data: { schoolId: w.id, firstName: 'X', lastName: 'Y' } });
      await expect(prisma.student.create({ data: { schoolId: w.id, personId: person.id, admissionNumber: 'db1', admissionKey: row.admissionKey, status: 'ACTIVE' } })).rejects.toThrow();
      await expect(migrator.query(`UPDATE students SET admission_number = NULL, admission_key = NULL WHERE id = $1`, [s.id])).rejects.toThrow(/students_number_required_check/);
    });
  });

  describe('people and guardians', () => {
    const body = (extra: Record<string, unknown> = {}) => ({ person: { firstName: 'Efua', lastName: 'Owusu', phone: '+233 24 555 6666', email: 'efua@family.test', occupation: 'Nurse' }, relationshipType: 'PARENT', ...extra });
    const add = (w: World, studentId: string, extra: Record<string, unknown> = {}) => w.admin.client.post(`${w.base}/students/${studentId}/guardians`).send(body(extra));

    it('keeps a guardian as a person linked by a relationship, with its own responsibilities', async () => {
      const w = await world();
      const s = await active(w);
      const res = await add(w, s.id, { isPrimaryContact: true, isEmergencyContact: true, canCollectStudent: true }).expect(201);
      expect(res.body).toMatchObject({
        relationshipType: 'PARENT', isPrimaryContact: true, isEmergencyContact: true, canCollectStudent: true, hasFinancialResponsibility: false, hasEducationalResponsibility: false,
        person: { name: 'Efua Owusu', phone: '+233 24 555 6666', occupation: 'Nurse' }, endedOn: null,
      });
      expect((await prisma.person.count({ where: { schoolId: w.id } }))).toBe(2); // the student's and the guardian's
      const uncle = await w.admin.client.post(`${w.base}/students/${s.id}/guardians`).send({
        person: { firstName: 'Yaw', lastName: 'Owusu' }, relationshipType: 'OTHER', relationshipLabel: 'Uncle', hasFinancialResponsibility: true, extra: { Landline: '0302 123456' },
      }).expect(201);
      expect(uncle.body).toMatchObject({ relationshipLabel: 'Uncle', hasFinancialResponsibility: true, isPrimaryContact: false, canCollectStudent: false, extra: { Landline: '0302 123456' } });
      const list = (await w.admin.client.get(`${w.base}/students/${s.id}/guardians`).expect(200)).body;
      expect(list.map((g: { person: { name: string } }) => g.person.name)).toEqual(['Efua Owusu', 'Yaw Owusu']);
      expect((await w.admin.client.get(`${w.base}/students/${s.id}`).expect(200)).body.guardianCount).toBe(2);
    });

    it('lets one guardian be linked to several students without duplicating them, and edits reach every child', async () => {
      const w = await world();
      const [one, two] = [await active(w, { firstName: 'Kid', lastName: 'One' }), await active(w, { firstName: 'Kid', lastName: 'Two' })];
      const first = (await add(w, one.id, { isPrimaryContact: true }).expect(201)).body;
      const second = await w.admin.client.post(`${w.base}/students/${two.id}/guardians`).send({ personId: first.person.id, relationshipType: 'PARENT', hasFinancialResponsibility: true }).expect(201);
      expect(second.body.person.id).toBe(first.person.id);
      expect(second.body).toMatchObject({ isPrimaryContact: false, hasFinancialResponsibility: true });
      expect(await prisma.person.count({ where: { schoolId: w.id, firstName: 'Efua' } })).toBe(1);
      // Different responsibilities for the same person across children.
      expect(first).toMatchObject({ isPrimaryContact: true, hasFinancialResponsibility: false });

      await w.admin.client.patch(`${w.base}/students/${one.id}/guardians/${first.id}`).send({ person: { phone: '+233 20 777 0000' } }).expect(200);
      const viaTwo = (await w.admin.client.get(`${w.base}/students/${two.id}/guardians`).expect(200)).body[0];
      expect(viaTwo.person.phone).toBe('+233 20 777 0000');

      const person = (await w.admin.client.get(`${w.base}/guardians/${first.person.id}`).expect(200)).body;
      expect(person.relationships.map((r: { student: { name: string } }) => r.student.name).sort((x: string, y: string) => x.localeCompare(y))).toEqual(['Kid One', 'Kid Two']);
      expect(person.relationships).toHaveLength(2);
      const found = (await w.admin.client.get(`${w.base}/guardians`).query({ search: 'efua' }).expect(200)).body;
      expect(found).toEqual([expect.objectContaining({ id: first.person.id, studentCount: 2 })]);
    });

    it('allows only one primary contact at a time and moves the role when another is named', async () => {
      const w = await world();
      const s = await active(w);
      const a = (await add(w, s.id, { isPrimaryContact: true }).expect(201)).body;
      const b = (await w.admin.client.post(`${w.base}/students/${s.id}/guardians`).send({ person: { firstName: 'Kojo', lastName: 'Owusu' }, relationshipType: 'GUARDIAN', isPrimaryContact: true }).expect(201)).body;
      const now = (await w.admin.client.get(`${w.base}/students/${s.id}/guardians`).expect(200)).body as { id: string; isPrimaryContact: boolean }[];
      expect(now.find((g) => g.id === a.id)!.isPrimaryContact).toBe(false);
      expect(now.find((g) => g.id === b.id)!.isPrimaryContact).toBe(true);
      await w.admin.client.patch(`${w.base}/students/${s.id}/guardians/${a.id}`).send({ isPrimaryContact: true }).expect(200);
      expect((await prisma.studentGuardian.findMany({ where: { studentId: s.id, isPrimaryContact: true } })).map((r) => r.id)).toEqual([a.id]);
      expect(await actions(w.id, 'STUDENT_GUARDIAN_CHANGED')).toContain('primary_contact_moved');
      // The database agrees.
      await expect(migrator.query(`UPDATE student_guardians SET is_primary_contact = true WHERE id = $1`, [b.id])).rejects.toThrow(/student_guardians_one_primary_key/);
    });

    it('ends a relationship without losing it, allows it to be added again, and keeps the history', async () => {
      const w = await world();
      const s = await active(w);
      const g = (await add(w, s.id, { isPrimaryContact: true, startedOn: '2026-09-01' }).expect(201)).body;
      const ended = await w.admin.client.post(`${w.base}/students/${s.id}/guardians/${g.id}/end`).send({ endedOn: '2026-12-01' }).expect(200);
      expect(ended.body).toMatchObject({ endedOn: '2026-12-01', isPrimaryContact: false });
      expect((await w.admin.client.get(`${w.base}/students/${s.id}/guardians`).expect(200)).body).toEqual([]);
      const all = (await w.admin.client.get(`${w.base}/students/${s.id}/guardians`).query({ includeEnded: true }).expect(200)).body;
      expect(all).toHaveLength(1);
      await w.admin.client.post(`${w.base}/students/${s.id}/guardians/${g.id}/end`).send({}).expect(409);
      await w.admin.client.patch(`${w.base}/students/${s.id}/guardians/${g.id}`).send({ canCollectStudent: true }).expect(409);
      await w.admin.client.post(`${w.base}/students/${s.id}/guardians`).send({ personId: g.person.id, relationshipType: 'PARENT' }).expect(201);
      expect(await prisma.studentGuardian.count({ where: { studentId: s.id } })).toBe(2);
      expect(await actions(w.id, 'STUDENT_GUARDIAN_CHANGED')).toEqual(['added', 'ended', 'added']);
    });

    it('refuses duplicates, a student as their own guardian, other schools\' people, and an ambiguous request', async () => {
      const w = await world();
      const v = await world('Other School');
      const s = await active(w);
      const g = (await add(w, s.id).expect(201)).body;
      expect((await w.admin.client.post(`${w.base}/students/${s.id}/guardians`).send({ personId: g.person.id, relationshipType: 'PARENT' }).expect(409)).body.code).toBe('GUARDIAN_EXISTS');
      const self = (await w.admin.client.get(`${w.base}/students/${s.id}`).expect(200)).body.personId;
      await w.admin.client.post(`${w.base}/students/${s.id}/guardians`).send({ personId: self, relationshipType: 'PARENT' }).expect(400);
      const foreign = (await add(v, (await active(v)).id).expect(201)).body.person.id;
      await w.admin.client.post(`${w.base}/students/${s.id}/guardians`).send({ personId: foreign, relationshipType: 'PARENT' }).expect(400);
      await w.admin.client.post(`${w.base}/students/${s.id}/guardians`).send({ relationshipType: 'PARENT' }).expect(400);
      await w.admin.client.post(`${w.base}/students/${s.id}/guardians`).send({ ...body(), personId: g.person.id }).expect(400);
      await w.admin.client.get(`${w.base}/guardians/${foreign}`).expect(404);
    });

    it('is enforced by the database: a relationship cannot cross schools, and a pair has one open relationship', async () => {
      const w = await world();
      const v = await world('Other School');
      const s = await active(w);
      const g = (await add(w, s.id).expect(201)).body;
      const foreignPerson = await prisma.person.create({ data: { schoolId: v.id, firstName: 'Far', lastName: 'Away' } });
      await expect(
        prisma.studentGuardian.create({ data: { schoolId: w.id, studentId: s.id, personId: foreignPerson.id, relationshipType: 'PARENT', startedOn: new Date() } }),
      ).rejects.toThrow();
      await expect(
        prisma.studentGuardian.create({ data: { schoolId: w.id, studentId: s.id, personId: g.person.id, relationshipType: 'GUARDIAN', startedOn: new Date() } }),
      ).rejects.toThrow();
    });

    it('does not hold any login: no account or portal fields exist on people or relationships', async () => {
      const { rows } = await migrator.query<{ column_name: string }>(`SELECT column_name FROM information_schema.columns WHERE table_name IN ('people', 'student_guardians')`);
      expect(rows.map((r) => r.column_name).filter((c) => /user|login|portal|password/.test(c) && c !== 'created_by_user_id')).toEqual([]);
    });
  });

  describe('documents and photographs', () => {
    it('stores a document privately, lists it, serves it verified, and keeps category and expiry', async () => {
      const w = await world();
      const s = await active(w);
      const send = await uploader(w);
      const doc = (await send(s.id, { category: 'Medical', title: 'Immunisation card', issuedOn: '2025-01-01', expiresOn: '2020-01-01' }).expect(400)).body;
      expect(JSON.stringify(doc.message)).toContain('expiresOn');
      const created = (await send(s.id, { category: 'Medical', title: 'Immunisation card', issuedOn: '2019-01-01', expiresOn: '2020-01-01' }).expect(201)).body;
      expect(created).toMatchObject({ category: 'Medical', title: 'Immunisation card', contentType: 'application/pdf', expired: true, removedAt: null });
      const row = await prisma.studentDocument.findUniqueOrThrow({ where: { id: created.id } });
      expect(row).toMatchObject({ uploadedByUserId: w.admin.user.id, schoolId: w.id });
      expect(row.storageKey).toMatch(new RegExp(`^schools/${w.id}/students/${s.id}/documents/`));
      const file = await w.admin.client.get(`${w.base}/students/${s.id}/documents/${created.id}/content`).expect(200);
      expect(file.headers['content-type']).toContain('application/pdf');
      expect(Buffer.from(file.body).equals(PDF)).toBe(true);
      expect(JSON.stringify(created)).not.toContain(row.storageKey);
    });

    it('refuses files that are not PDFs or images, empty, mislabelled, and unknown students', async () => {
      const w = await world();
      const s = await active(w);
      const send = await uploader(w);
      await send(s.id, {}, Buffer.from('MZ not a pdf'), 'application/pdf').expect(415);
      await send(s.id, {}, Buffer.from('hello'), 'text/plain').expect(415);
      await send(s.id, {}, PNG, 'application/pdf').expect(415);
      await send(s.id, {}, Buffer.alloc(0), 'application/pdf').expect(400);
      await send(crypto.randomUUID()).expect(404);
      expect(await prisma.studentDocument.count()).toBe(0);
    });

    it('removes softly, edits metadata with audit, and keeps everything for the record', async () => {
      const w = await world();
      const s = await active(w);
      const doc = (await (await uploader(w))(s.id).expect(201)).body;
      await w.admin.client.patch(`${w.base}/students/${s.id}/documents/${doc.id}`).send({ title: 'Birth certificate (certified)' }).expect(200);
      await w.admin.client.delete(`${w.base}/students/${s.id}/documents/${doc.id}`).expect(200);
      expect((await w.admin.client.get(`${w.base}/students/${s.id}/documents`).expect(200)).body).toEqual([]);
      expect((await w.admin.client.get(`${w.base}/students/${s.id}/documents`).query({ includeRemoved: true }).expect(200)).body).toHaveLength(1);
      await w.admin.client.get(`${w.base}/students/${s.id}/documents/${doc.id}/content`).expect(404);
      const row = await prisma.studentDocument.findUniqueOrThrow({ where: { id: doc.id } });
      expect(row).toMatchObject({ removedByUserId: w.admin.user.id });
      expect(await app.get(DocumentStorage).get(row.storageKey)).toBeInstanceOf(Buffer);
      expect(await actions(w.id, 'STUDENT_DOCUMENT_CHANGED')).toEqual(['uploaded', 'updated', 'removed']);
      expect(JSON.stringify(await events(w.id, 'STUDENT_DOCUMENT_CHANGED'))).not.toContain(row.storageKey);
    });

    it('refuses to serve a file that was altered or lost, and reports storage being down', async () => {
      const w = await world();
      const s = await active(w);
      const send = await uploader(w);
      const doc = (await send(s.id).expect(201)).body;
      const { storageKey } = await prisma.studentDocument.findUniqueOrThrow({ where: { id: doc.id } });
      const storage = app.get(DocumentStorage);
      await storage.put(storageKey, Buffer.concat([PDF, Buffer.from('tampered')]), { contentType: 'application/pdf' });
      expect((await w.admin.client.get(`${w.base}/students/${s.id}/documents/${doc.id}/content`).expect(409)).body.code).toBe('DOCUMENT_CONTENT_CORRUPT');
      await storage.delete(storageKey);
      await w.admin.client.get(`${w.base}/students/${s.id}/documents/${doc.id}/content`).expect(404);
      vi.spyOn(storage, 'put').mockRejectedValueOnce(new StorageUnavailableError('put', new Error('down')));
      expect((await send(s.id).expect(503)).body.code).toBe('STORAGE_UNAVAILABLE');
      expect(await prisma.studentDocument.count()).toBe(1);
    });

    it('separates reading documents from reading the profile, and managing from reading', async () => {
      const w = await world();
      const s = await active(w);
      const doc = (await (await uploader(w))(s.id).expect(201)).body;
      const get = (c: Client) => c.get(`${w.base}/students/${s.id}/documents`);
      await get(w.reader.client).expect(403); // the reader can see the profile, not its documents
      await w.reader.client.get(`${w.base}/students/${s.id}`).expect(200);
      await get(w.narrow['school.students.documents.read'].client).expect(200);
      await w.narrow['school.students.documents.read'].client.get(`${w.base}/students/${s.id}/documents/${doc.id}/content`).expect(200);
      await w.narrow['school.students.documents.read'].client.delete(`${w.base}/students/${s.id}/documents/${doc.id}`).expect(403);
      await w.narrow['school.students.read'].client.get(`${w.base}/students/${s.id}`).expect(200);
      await get(w.narrow['school.students.read'].client).expect(403);
      await get(w.narrow['school.students.documents.manage'].client).expect(403); // writing does not allow reading
      await (await uploader(w, 'reader'))(s.id).expect(403);
    });

    it('removes a newly stored object again when the upload cannot be recorded', async () => {
      const w = await world();
      const s = await active(w);
      const storage = app.get(DocumentStorage);
      const send = await uploader(w); // signing in is itself audited, so do it before the failure is arranged
      const put = vi.spyOn(storage, 'put');
      vi.spyOn(app.get(AuditService), 'record').mockRejectedValueOnce(new Error('audit store unavailable'));
      await send(s.id).expect(500);
      vi.restoreAllMocks();
      expect(await prisma.studentDocument.count()).toBe(0);
      const key = put.mock.calls[0][0] as string;
      await expect(storage.get(key)).rejects.toThrow();
    });

    it('holds a photograph privately: PNG or JPEG only, verified, replaced cleanly, removed', async () => {
      const w = await world();
      const s = await active(w);
      const put = () => request(app.getHttpServer()).put(`${w.base}/students/${s.id}/photo`);
      const session = await login(app, w.admin.user.email);
      const upload = (bytes: Buffer, type: string) =>
        put().set('Origin', ORIGIN).set('Cookie', session.header).set('X-CSRF-Token', session.csrfToken).set('Content-Type', type).send(bytes);
      await upload(PDF, 'application/pdf').expect(415);
      await upload(Buffer.from('not an image'), 'image/png').expect(415);
      await upload(Buffer.concat([PNG, Buffer.alloc(1024 * 1024)]), 'image/png').expect(413);
      const first = (await upload(PNG, 'image/png').expect(200)).body;
      expect(first.photo).toMatchObject({ contentType: 'image/png' });
      const photo = await w.admin.client.get(`${w.base}/students/${s.id}/photo`).expect(200);
      expect(photo.headers['content-type']).toContain('image/png');
      const before = (await prisma.student.findUniqueOrThrow({ where: { id: s.id } })).photoStorageKey!;
      await upload(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(40, 2)]), 'image/jpeg').expect(200);
      await expect(app.get(DocumentStorage).get(before)).rejects.toThrow();
      const key = (await prisma.student.findUniqueOrThrow({ where: { id: s.id } })).photoStorageKey!;
      await app.get(DocumentStorage).put(key, Buffer.from('swapped'), { contentType: 'image/jpeg' });
      expect((await w.admin.client.get(`${w.base}/students/${s.id}/photo`).expect(409)).body.code).toBe('PHOTO_CORRUPT');
      await w.admin.client.delete(`${w.base}/students/${s.id}/photo`).expect(200);
      await w.admin.client.get(`${w.base}/students/${s.id}/photo`).expect(404);
      expect(await actions(w.id, 'STUDENT_CHANGED')).toEqual(['created', 'photo_added', 'photo_replaced', 'photo_removed']);
    });
  });

  describe('annual enrolment', () => {
    it('places a student in a year and class, leaving the permanent record free of any class', async () => {
      const w = await world();
      const a = await academics(w);
      const s = await active(w);
      const res = await enroll(w, s.id, { academicYearId: a.year.id, unitId: a.klass.id, enrolledOn: '2026-09-01', rollNumber: '7', placementNote: 'Late joiner' }).expect(201);
      expect(res.body).toMatchObject({ status: 'ACTIVE', academicYear: { name: '2026/2027' }, unit: { name: '1A' }, enrolledOn: '2026-09-01', rollNumber: '7', placementNote: 'Late joiner' });
      const profile = (await w.admin.client.get(`${w.base}/students/${s.id}`).expect(200)).body;
      expect(profile.currentEnrollments).toEqual([expect.objectContaining({ academicYear: expect.objectContaining({ name: '2026/2027' }), unit: expect.objectContaining({ name: '1A' }) })]);
      const { rows } = await migrator.query<{ column_name: string }>(`SELECT column_name FROM information_schema.columns WHERE table_name IN ('students', 'people')`);
      expect(rows.map((r) => r.column_name).filter((c) => /unit|class|year|grade/.test(c))).toEqual([]);
      const [t] = await prisma.enrollmentTransition.findMany({ where: { studentId: s.id } });
      expect(t).toMatchObject({ kind: 'ENROLLED', toUnitId: a.klass.id, performedByUserId: w.admin.user.id });
      expect(await actions(w.id, 'STUDENT_ENROLLMENT_CHANGED')).toEqual(['enrolled']);
    });

    it('lets a student exist with no class, and with history but no current enrolment', async () => {
      const w = await world();
      const a = await academics(w);
      const s = await active(w);
      expect((await w.admin.client.get(`${w.base}/students/${s.id}/enrollments`).expect(200)).body).toEqual({ enrollments: [], transitions: [] });
      const e = (await enroll(w, s.id, { academicYearId: a.year.id, unitId: a.g1.id }).expect(201)).body;
      await w.admin.client.post(`${w.base}/enrollments/${e.id}/end`).send({ outcome: 'WITHDRAW', note: 'Moved away' }).expect(200);
      const history = (await w.admin.client.get(`${w.base}/students/${s.id}/enrollments`).expect(200)).body;
      expect(history.enrollments).toEqual([expect.objectContaining({ status: 'WITHDRAWN', unit: expect.objectContaining({ name: 'Grade 1' }) })]);
      expect((await w.admin.client.get(`${w.base}/students/${s.id}`).expect(200)).body).toMatchObject({ status: 'WITHDRAWN', currentEnrollments: [], enrollmentCount: 1 });
    });

    it('refuses invalid placements: wrong school, another year, archived class, draft students, completed years', async () => {
      const w = await world();
      const v = await world('Other School');
      const a = await academics(w);
      const b = await academics(v);
      const s = await active(w);
      await enroll(w, s.id, { academicYearId: b.year.id, unitId: a.klass.id }).expect(400); // another school's year
      await enroll(w, s.id, { academicYearId: a.year.id, unitId: b.g1.id }).expect(400); // another school's class
      await enroll(w, s.id, { academicYearId: a.year.id, unitId: a.klassNext.id }).expect(400); // a class of another year
      await w.admin.client.patch(`${w.base}/structure/units/${a.g3.id}`).send({ status: 'ARCHIVED' }).expect(200);
      await enroll(w, s.id, { academicYearId: a.year.id, unitId: a.g3.id }).expect(400); // archived class
      const draft = await makeStudent(w, { firstName: 'Dra', status: 'DRAFT' });
      expect((await enroll(w, draft.id, { academicYearId: a.year.id, unitId: a.g1.id }).expect(409)).body.code).toBe('STUDENT_NOT_ACTIVE');
      await enroll(w, crypto.randomUUID(), { academicYearId: a.year.id, unitId: a.g1.id }).expect(404);
      await w.admin.client.post(`${w.base}/academic-years/${a.year.id}/complete`).send({}).expect(200);
      expect((await enroll(w, s.id, { academicYearId: a.year.id, unitId: a.g1.id }).expect(409)).body.code).toBe('ACADEMIC_YEAR_LOCKED');
      expect(await prisma.enrollment.count()).toBe(0);
    });

    it('allows an upcoming year, and refuses a second running enrolment in one year', async () => {
      const w = await world();
      const a = await academics(w);
      const s = await active(w);
      await enroll(w, s.id, { academicYearId: a.next.id, unitId: a.klassNext.id }).expect(201);
      expect((await enroll(w, s.id, { academicYearId: a.next.id, unitId: a.g2.id }).expect(409)).body.code).toBe('ENROLLMENT_EXISTS');
      await expect(
        prisma.enrollment.create({ data: { schoolId: w.id, studentId: s.id, academicYearId: a.next.id, unitId: a.g1.id, enrolledOn: new Date() } }),
      ).rejects.toThrow();
    });

    it('respects parallel calendars: with overlapping years allowed, one student can run in several years at once, but never twice in one', async () => {
      const w = await world();
      await w.admin.client.patch(`${w.base}/settings`).send({ allowOverlappingYears: true }).expect(200);
      const c = w.admin.client;
      const y1 = (await c.post(`${w.base}/academic-years`).send({ name: 'Cambridge 2026', startDate: '2026-09-01', endDate: '2027-06-30' }).expect(201)).body;
      const y2 = (await c.post(`${w.base}/academic-years`).send({ name: 'National 2026', startDate: '2026-09-01', endDate: '2027-07-31' }).expect(201)).body;
      await c.post(`${w.base}/academic-years/${y1.id}/activate`).send({}).expect(200);
      await c.post(`${w.base}/academic-years/${y2.id}/activate`).send({}).expect(200);
      const kind = (await c.post(`${w.base}/structure/kinds`).send({ name: 'Form' }).expect(201)).body;
      const unit = (await c.post(`${w.base}/structure/units`).send({ kindId: kind.id, name: 'Form 1' }).expect(201)).body;
      const s = await active(w);
      await enroll(w, s.id, { academicYearId: y1.id, unitId: unit.id }).expect(201);
      await enroll(w, s.id, { academicYearId: y2.id, unitId: unit.id }).expect(201);
      expect((await w.admin.client.get(`${w.base}/students/${s.id}`).expect(200)).body.currentEnrollments).toHaveLength(2);
      await enroll(w, s.id, { academicYearId: y1.id, unitId: unit.id }).expect(409);
      // Leaving one calendar does not end the other, nor the student's own status.
      const [first] = (await w.admin.client.get(`${w.base}/enrollments`).query({ academicYearId: y1.id }).expect(200)).body.items;
      await w.admin.client.post(`${w.base}/enrollments/${first.id}/end`).send({ outcome: 'GRADUATE' }).expect(200);
      expect((await w.admin.client.get(`${w.base}/students/${s.id}`).expect(200)).body).toMatchObject({ status: 'ACTIVE', currentEnrollments: [expect.objectContaining({ academicYear: expect.objectContaining({ name: 'National 2026' }) })] });
    });

    it('changes a placement as a recorded movement, keeping the previous class', async () => {
      const w = await world();
      const a = await academics(w);
      const s = await active(w);
      const e = (await enroll(w, s.id, { academicYearId: a.year.id, unitId: a.g1.id }).expect(201)).body;
      const moved = await w.admin.client.patch(`${w.base}/enrollments/${e.id}`).send({ unitId: a.klass.id, note: 'Streamed' }).expect(200);
      expect(moved.body.unit.name).toBe('1A');
      await w.admin.client.patch(`${w.base}/enrollments/${e.id}`).send({ rollNumber: '12' }).expect(200);
      const history = (await w.admin.client.get(`${w.base}/students/${s.id}/enrollments`).expect(200)).body;
      expect(history.transitions.map((t: { kind: string }) => t.kind)).toEqual(['PLACEMENT_CHANGED', 'ENROLLED']);
      expect(history.transitions[0]).toMatchObject({ fromUnit: 'Grade 1', toUnit: '1A', note: 'Streamed', performedBy: expect.any(String) });
      await w.admin.client.patch(`${w.base}/enrollments/${e.id}`).send({ unitId: a.klassNext.id }).expect(400);
      expect((await w.admin.client.patch(`${w.base}/enrollments/${e.id}`).send({ rollNumber: '9', expectedUpdatedAt: e.updatedAt }).expect(409)).body.code).toBe('STALE_UPDATE');
      expect(await actions(w.id, 'STUDENT_ENROLLMENT_CHANGED')).toEqual(['enrolled', 'placement_changed', 'updated']);
    });

    it('freezes a completed year\'s placements while its enrolments stay on record', async () => {
      const w = await world();
      const a = await academics(w);
      const s = await active(w);
      const e = (await enroll(w, s.id, { academicYearId: a.year.id, unitId: a.g1.id }).expect(201)).body;
      await w.admin.client.post(`${w.base}/academic-years/${a.year.id}/complete`).send({}).expect(200);
      expect((await w.admin.client.patch(`${w.base}/enrollments/${e.id}`).send({ unitId: a.g2.id }).expect(409)).body.code).toBe('ACADEMIC_YEAR_LOCKED');
      const list = (await w.admin.client.get(`${w.base}/enrollments`).query({ academicYearId: a.year.id }).expect(200)).body;
      expect(list.items).toEqual([expect.objectContaining({ status: 'ACTIVE', unit: expect.objectContaining({ name: 'Grade 1' }) })]);
    });

    it('lists a class roster and keeps used classes and years from being deleted', async () => {
      const w = await world();
      const a = await academics(w);
      for (const n of ['B', 'A', 'C']) {
        const s = await active(w, { lastName: n });
        await enroll(w, s.id, { academicYearId: a.year.id, unitId: a.klass.id }).expect(201);
      }
      const roster = (await w.admin.client.get(`${w.base}/enrollments`).query({ academicYearId: a.year.id, unitId: a.klass.id }).expect(200)).body;
      expect(roster.items.map((i: { student: { name: string } }) => i.student.name)).toEqual(['Ama A', 'Ama B', 'Ama C']);
      expect(roster.total).toBe(3);
      await w.admin.client.delete(`${w.base}/structure/units/${a.klass.id}`).expect(409);
      await w.admin.client.delete(`${w.base}/academic-years/${a.year.id}`).expect(409);
    });

    it('asks for running enrolments to end when a student leaves, and refuses archiving while enrolled', async () => {
      const w = await world();
      const a = await academics(w);
      const s = await active(w);
      await enroll(w, s.id, { academicYearId: a.year.id, unitId: a.g1.id }).expect(201);
      expect((await w.admin.client.post(`${w.base}/students/${s.id}/status`).send({ status: 'WITHDRAWN' }).expect(409)).body.code).toBe('STUDENT_HAS_ENROLLMENT');
      expect((await w.admin.client.post(`${w.base}/students/${s.id}/status`).send({ status: 'ARCHIVED' }).expect(409)).body.code).toBe('STUDENT_HAS_ENROLLMENT');
      expect((await w.admin.client.post(`${w.base}/students/${s.id}/status`).send({ status: 'INACTIVE' }).expect(409)).body.code).toBe('STUDENT_HAS_ENROLLMENT');
      const left = await w.admin.client.post(`${w.base}/students/${s.id}/status`).send({ status: 'WITHDRAWN', endEnrollments: true, reason: 'Relocated' }).expect(200);
      expect(left.body).toMatchObject({ status: 'WITHDRAWN', currentEnrollments: [] });
      expect((await prisma.enrollment.findFirstOrThrow({ where: { studentId: s.id } })).status).toBe('WITHDRAWN');
    });

    it('is enforced by the database: an enrolment cannot refer to another school\'s student, year or class', async () => {
      const w = await world();
      const v = await world('Other School');
      const a = await academics(w);
      const b = await academics(v);
      const s = await active(w);
      const create = (data: Record<string, unknown>) =>
        prisma.enrollment.create({ data: { schoolId: w.id, studentId: s.id, academicYearId: a.year.id, unitId: a.g1.id, enrolledOn: new Date(), ...data } as never });
      await expect(create({ academicYearId: b.year.id })).rejects.toThrow();
      await expect(create({ unitId: b.g1.id })).rejects.toThrow();
      await expect(create({ studentId: (await active(v)).id })).rejects.toThrow();
      await expect(migrator.query(`INSERT INTO enrollments (id, school_id, student_id, academic_year_id, unit_id, status, enrolled_on, updated_at) VALUES (gen_random_uuid(), $1, $2, $3, $4, 'PROMOTED', now(), now())`, [w.id, s.id, a.year.id, a.g1.id])).rejects.toThrow(/enrollments_ended_check/);
    });
  });

  describe('progression', () => {
    /** Four students in Grade 1 of the active year. */
    async function grade1(w: World) {
      const a = await academics(w);
      const students = [];
      for (const [first, last] of [['Ada', 'Aidoo'], ['Ben', 'Boakye'], ['Cora', 'Coffie'], ['Dan', 'Darko']]) {
        const s = await active(w, { firstName: first, lastName: last });
        const e = (await enroll(w, s.id, { academicYearId: a.year.id, unitId: a.g1.id }).expect(201)).body;
        students.push({ ...s, enrollmentId: e.id });
      }
      return { a, students };
    }
    const preview = (w: World, q: Record<string, unknown>) => w.admin.client.get(`${w.base}/progression/preview`).query(q);

    it('proposes an outcome for every eligible student, from the class and year selected', async () => {
      const w = await world();
      const { a, students } = await grade1(w);
      const p = (await preview(w, { sourceYearId: a.year.id, sourceUnitId: a.g1.id, targetYearId: a.next.id }).expect(200)).body;
      expect(p.students).toHaveLength(4);
      expect(p.students[0]).toMatchObject({ name: 'Ada Aidoo', unit: { name: 'Grade 1' }, proposed: { outcome: 'PROMOTE', targetUnitId: a.g2.id }, blocked: null });
      expect(p.targetUnits.map((u: { name: string }) => u.name)).toEqual(expect.arrayContaining(['Grade 1', 'Grade 2', 'Grade 3', '1A']));
      // Students already placed in the target year are flagged and get no proposal.
      await enroll(w, students[0].id, { academicYearId: a.next.id, unitId: a.g1.id }).expect(201);
      const again = (await preview(w, { sourceYearId: a.year.id, sourceUnitId: a.g1.id, targetYearId: a.next.id }).expect(200)).body;
      expect(again.students[0]).toMatchObject({ blocked: expect.stringContaining('Already enrolled'), proposed: { outcome: null } });
      // The last level proposes graduation.
      await enroll(w, (await active(w)).id, { academicYearId: a.year.id, unitId: a.g3.id }).expect(201);
      const top = (await preview(w, { sourceYearId: a.year.id, sourceUnitId: a.g3.id, targetYearId: a.next.id }).expect(200)).body;
      expect(top.students[0].proposed.outcome).toBe('GRADUATE');
      await preview(w, { sourceYearId: crypto.randomUUID() }).expect(400);
    });

    it('applies different outcomes to different students in one confirmed operation, and records the batch', async () => {
      const w = await world();
      const { a, students } = await grade1(w);
      const [ada, ben, cora, dan] = students;
      const done = await progress(w, {
        sourceYearId: a.year.id, sourceUnitId: a.g1.id, targetYearId: a.next.id, effectiveOn: '2027-09-01', note: 'End of year',
        decisions: [
          { enrollmentId: ada.enrollmentId, outcome: 'PROMOTE', targetUnitId: a.g2.id },
          { enrollmentId: ben.enrollmentId, outcome: 'REPEAT', targetUnitId: a.g1.id, note: 'Parents agreed' },
          { enrollmentId: cora.enrollmentId, outcome: 'TRANSFER', note: 'To Hilltop School' },
          { enrollmentId: dan.enrollmentId, outcome: 'WITHDRAW' },
        ],
      }).expect(201);
      expect(done.body).toMatchObject({ performedBy: expect.any(String), studentCount: 4, sourceYear: { name: '2026/2027' }, targetYear: { name: '2027/2028' } });
      expect(done.body.transitions.map((t: { outcome: string }) => t.outcome).sort((x: string, y: string) => x.localeCompare(y))).toEqual(['PROMOTED', 'REPEATED', 'TRANSFERRED', 'WITHDRAWN']);

      const status = async (s: { id: string }) => (await w.admin.client.get(`${w.base}/students/${s.id}`).expect(200)).body;
      expect(await status(ada)).toMatchObject({ status: 'ACTIVE', currentEnrollments: [expect.objectContaining({ academicYear: expect.objectContaining({ name: '2027/2028' }), unit: expect.objectContaining({ name: 'Grade 2' }) })] });
      expect(await status(ben)).toMatchObject({ status: 'ACTIVE', currentEnrollments: [expect.objectContaining({ unit: expect.objectContaining({ name: 'Grade 1' }) })] });
      expect(await status(cora)).toMatchObject({ status: 'TRANSFERRED', currentEnrollments: [] });
      expect(await status(dan)).toMatchObject({ status: 'WITHDRAWN', currentEnrollments: [] });

      const old = await prisma.enrollment.findMany({ where: { academicYearId: a.year.id }, orderBy: { id: 'asc' } });
      expect(old.map((e) => e.status).sort((x: string, y: string) => x.localeCompare(y))).toEqual(['PROMOTED', 'REPEATED', 'TRANSFERRED', 'WITHDRAWN']);
      expect(old.every((e) => e.endedOn?.toISOString().startsWith('2027-09-01'))).toBe(true);
      const history = (await w.admin.client.get(`${w.base}/students/${ada.id}/enrollments`).expect(200)).body;
      expect(history.enrollments.map((e: { status: string }) => e.status)).toEqual(['ACTIVE', 'PROMOTED']);
      expect(history.transitions[0]).toMatchObject({ kind: 'PROMOTED', fromYear: '2026/2027', toYear: '2027/2028', fromUnit: 'Grade 1', toUnit: 'Grade 2', batchId: done.body.id });

      const [batch] = await prisma.progressionBatch.findMany();
      expect(batch).toMatchObject({ performedByUserId: w.admin.user.id, studentCount: 4, sourceYearId: a.year.id, targetYearId: a.next.id });
      expect((await w.admin.client.get(`${w.base}/progression-batches`).expect(200)).body).toEqual([expect.objectContaining({ id: batch.id, performedBy: expect.any(String) })]);
      const [event] = await events(w.id, 'STUDENT_PROGRESSION');
      expect(event).toMatchObject({ actorUserId: w.admin.user.id });
      expect(event.metadata).toMatchObject({ batchId: batch.id, students: 4, outcomes: { PROMOTE: 1, REPEAT: 1, TRANSFER: 1, WITHDRAW: 1 }, studentStatusChanges: 2 });
    });

    it('graduates students at the last level and keeps a completed year\'s enrolments as history', async () => {
      const w = await world();
      const a = await academics(w);
      const s = await active(w);
      const e = (await enroll(w, s.id, { academicYearId: a.year.id, unitId: a.g3.id }).expect(201)).body;
      await w.admin.client.post(`${w.base}/academic-years/${a.year.id}/complete`).send({}).expect(200);
      await progress(w, { sourceYearId: a.year.id, decisions: [{ enrollmentId: e.id, outcome: 'GRADUATE' }] }).expect(201);
      expect((await w.admin.client.get(`${w.base}/students/${s.id}`).expect(200)).body).toMatchObject({ status: 'GRADUATED', currentEnrollments: [] });
      const kept = (await w.admin.client.get(`${w.base}/enrollments`).query({ academicYearId: a.year.id, state: 'all' }).expect(200)).body.items;
      expect(kept).toEqual([expect.objectContaining({ status: 'GRADUATED', academicYear: expect.objectContaining({ status: 'COMPLETED' }), unit: expect.objectContaining({ name: 'Grade 3' }) })]);
    });

    it('promotes out of a completed year into the next, but not into one that is completed', async () => {
      const w = await world();
      const { a, students } = await grade1(w);
      await w.admin.client.post(`${w.base}/academic-years/${a.year.id}/complete`).send({}).expect(200);
      const decisions = students.map((s) => ({ enrollmentId: s.enrollmentId, outcome: 'PROMOTE', targetUnitId: a.g2.id }));
      expect((await progress(w, { sourceYearId: a.year.id, targetYearId: a.year.id, decisions }).expect(409)).body.code).toBe('ACADEMIC_YEAR_LOCKED');
      await progress(w, { sourceYearId: a.year.id, targetYearId: a.next.id, decisions }).expect(201);
      expect(await prisma.enrollment.count({ where: { academicYearId: a.next.id, status: 'ACTIVE' } })).toBe(4);
      // Announced for notification, with the change that caused it.
      expect(await prisma.notificationEvent.findMany({ where: { type: 'student.enrolled' } })).toHaveLength(4); // progression is not announced as a new enrolment
      expect(await prisma.notificationEvent.findMany({ where: { type: 'student.progression_completed' } })).toHaveLength(4);
    });

    it('is all-or-nothing: any invalid decision stops the whole operation, naming each problem', async () => {
      const w = await world();
      const { a, students } = await grade1(w);
      const [ada, ben, cora, dan] = students;
      await enroll(w, dan.id, { academicYearId: a.next.id, unitId: a.g1.id }).expect(201);
      const res = await progress(w, {
        sourceYearId: a.year.id, targetYearId: a.next.id,
        decisions: [
          { enrollmentId: ada.enrollmentId, outcome: 'PROMOTE', targetUnitId: a.g2.id },
          { enrollmentId: ben.enrollmentId, outcome: 'PROMOTE' }, // no class chosen
          { enrollmentId: cora.enrollmentId, outcome: 'PROMOTE', targetUnitId: a.klass.id }, // a class of the old year
          { enrollmentId: dan.enrollmentId, outcome: 'PROMOTE', targetUnitId: a.g2.id }, // already in the target year
        ],
      }).expect(400);
      expect(res.body.code).toBe('PROGRESSION_INVALID');
      expect(res.body.problems).toHaveLength(3);
      expect(res.body.problems.map((p: { enrollmentId: string }) => p.enrollmentId).sort((x: string, y: string) => x.localeCompare(y))).toEqual([ben.enrollmentId, cora.enrollmentId, dan.enrollmentId].sort((x: string, y: string) => x.localeCompare(y)));
      expect(await prisma.progressionBatch.count()).toBe(0);
      expect(await prisma.enrollment.count({ where: { academicYearId: a.year.id, status: 'ACTIVE' } })).toBe(4);
      expect(await prisma.enrollment.count({ where: { academicYearId: a.next.id } })).toBe(1);
      expect(await events(w.id, 'STUDENT_PROGRESSION')).toHaveLength(0);
    });

    it('refuses enrolments of other schools, years or classes, duplicates, ended enrolments and leaving outcomes with a class', async () => {
      const w = await world();
      const v = await world('Other School');
      const { a, students } = await grade1(w);
      const b = await academics(v);
      const other = await active(v);
      const foreign = (await enroll(v, other.id, { academicYearId: b.year.id, unitId: b.g1.id }).expect(201)).body;
      const ada = students[0];
      const post = (body: Record<string, unknown>) => progress(w, { sourceYearId: a.year.id, targetYearId: a.next.id, ...body });
      await post({ decisions: [{ enrollmentId: foreign.id, outcome: 'PROMOTE', targetUnitId: a.g2.id }] }).expect(400);
      await post({ decisions: [{ enrollmentId: ada.enrollmentId, outcome: 'PROMOTE', targetUnitId: b.g2.id }] }).expect(400);
      await post({ targetYearId: b.next.id, decisions: [{ enrollmentId: ada.enrollmentId, outcome: 'PROMOTE', targetUnitId: a.g2.id }] }).expect(400);
      await post({ decisions: [{ enrollmentId: ada.enrollmentId, outcome: 'PROMOTE', targetUnitId: a.g2.id }, { enrollmentId: ada.enrollmentId, outcome: 'REPEAT', targetUnitId: a.g1.id }] }).expect(400);
      await post({ decisions: [{ enrollmentId: ada.enrollmentId, outcome: 'WITHDRAW', targetUnitId: a.g2.id }] }).expect(400);
      await post({ targetYearId: undefined, decisions: [{ enrollmentId: ada.enrollmentId, outcome: 'PROMOTE', targetUnitId: a.g2.id }] }).expect(400);
      await post({ decisions: [] }).expect(400);
      await post({ decisions: [{ enrollmentId: ada.enrollmentId, outcome: 'PROMOTE', targetUnitId: a.g2.id }] }).expect(201);
      // A second submission finds the enrolment already ended.
      const res = await post({ decisions: [{ enrollmentId: ada.enrollmentId, outcome: 'PROMOTE', targetUnitId: a.g2.id }] }).expect(400);
      expect(JSON.stringify(res.body.message)).toContain('already ended');
      expect(await prisma.enrollment.count({ where: { schoolId: v.id } })).toBe(1);
    });

    it('lets a student repeat the year in place, and rolls back completely when the record of it fails', async () => {
      const w = await world();
      const { a, students } = await grade1(w);
      const [ada, ben] = students;
      vi.spyOn(app.get(AuditService), 'record').mockRejectedValueOnce(new Error('audit store unavailable'));
      await progress(w, { sourceYearId: a.year.id, targetYearId: a.year.id, decisions: [{ enrollmentId: ada.enrollmentId, outcome: 'REPEAT', targetUnitId: a.g1.id }, { enrollmentId: ben.enrollmentId, outcome: 'WITHDRAW' }] }).expect(500);
      vi.restoreAllMocks();
      expect(await prisma.progressionBatch.count()).toBe(0);
      expect(await prisma.enrollmentTransition.count({ where: { kind: { not: 'ENROLLED' } } })).toBe(0);
      expect(await prisma.enrollment.count({ where: { status: 'ACTIVE' } })).toBe(4);
      expect((await prisma.student.findUniqueOrThrow({ where: { id: ben.id } })).status).toBe('ACTIVE');
      await progress(w, { sourceYearId: a.year.id, targetYearId: a.year.id, decisions: [{ enrollmentId: ada.enrollmentId, outcome: 'REPEAT', targetUnitId: a.g1.id }] }).expect(201);
      const rows = await prisma.enrollment.findMany({ where: { studentId: ada.id }, orderBy: { id: 'asc' } });
      expect(rows.map((r) => r.status)).toEqual(['REPEATED', 'ACTIVE']);
    });

    it('lets only one of several simultaneous confirmations through', async () => {
      const w = await world();
      const { a, students } = await grade1(w);
      const send = () => progress(w, { sourceYearId: a.year.id, targetYearId: a.next.id, decisions: students.map((s) => ({ enrollmentId: s.enrollmentId, outcome: 'PROMOTE', targetUnitId: a.g2.id })) });
      const results = await Promise.all([send(), send(), send()]);
      expect(results.map((r) => r.status).sort((x, y) => x - y)).toEqual([201, 400, 400]);
      expect(await prisma.progressionBatch.count()).toBe(1);
      expect(await prisma.enrollment.count({ where: { academicYearId: a.next.id } })).toBe(4);
    });

    it('lets only one of several simultaneous enrolments of a student in one year through', async () => {
      const w = await world();
      const a = await academics(w);
      const s = await active(w);
      const results = await Promise.all([1, 2, 3, 4].map(() => enroll(w, s.id, { academicYearId: a.year.id, unitId: a.g1.id })));
      expect(results.map((r) => r.status).sort((x, y) => x - y)).toEqual([201, 409, 409, 409]);
      expect(await prisma.enrollment.count({ where: { studentId: s.id } })).toBe(1);
    });
  });

  describe('student status and parallel enrolments', () => {
    /** Two overlapping, active years (the school allows parallel calendars) sharing one unscoped class. */
    async function parallel(w: World) {
      const c = w.admin.client;
      await c.patch(`${w.base}/settings`).send({ allowOverlappingYears: true }).expect(200);
      const a = (await c.post(`${w.base}/academic-years`).send({ name: 'Cambridge 2026', startDate: '2026-09-01', endDate: '2027-06-30' }).expect(201)).body;
      const b = (await c.post(`${w.base}/academic-years`).send({ name: 'National 2026', startDate: '2026-09-01', endDate: '2027-07-31' }).expect(201)).body;
      await c.post(`${w.base}/academic-years/${a.id}/activate`).send({}).expect(200);
      await c.post(`${w.base}/academic-years/${b.id}/activate`).send({}).expect(200);
      const kind = (await c.post(`${w.base}/structure/kinds`).send({ name: 'Form' }).expect(201)).body;
      const form1 = (await c.post(`${w.base}/structure/units`).send({ kindId: kind.id, name: 'Form 1', sortOrder: 1 }).expect(201)).body;
      const form2 = (await c.post(`${w.base}/structure/units`).send({ kindId: kind.id, name: 'Form 2', sortOrder: 2 }).expect(201)).body;
      const s = await active(w);
      const ea = (await enroll(w, s.id, { academicYearId: a.id, unitId: form1.id }).expect(201)).body;
      const eb = (await enroll(w, s.id, { academicYearId: b.id, unitId: form1.id }).expect(201)).body;
      return { a, b, form1, form2, s, ea, eb };
    }
    const end = (w: World, id: string, outcome: string) => w.admin.client.post(`${w.base}/enrollments/${id}/end`).send({ outcome });
    const statusOf = async (id: string) => (await prisma.student.findUniqueOrThrow({ where: { id } })).status;
    const enrolmentStatus = async (id: string) => (await prisma.enrollment.findUniqueOrThrow({ where: { id } })).status;

    it.each([
      ['WITHDRAW', 'WITHDRAWN'],
      ['TRANSFER', 'TRANSFERRED'],
      ['GRADUATE', 'GRADUATED'],
    ])('ending one enrolment by %s leaves the student active while another runs', async (outcome, ended) => {
      const w = await world();
      const x = await parallel(w);
      await end(w, x.ea.id, outcome).expect(200);
      expect(await statusOf(x.s.id)).toBe('ACTIVE');
      expect(await enrolmentStatus(x.ea.id)).toBe(ended);
      expect(await enrolmentStatus(x.eb.id)).toBe('ACTIVE');
      const profile = (await w.admin.client.get(`${w.base}/students/${x.s.id}`).expect(200)).body;
      expect(profile).toMatchObject({ status: 'ACTIVE', currentEnrollments: [expect.objectContaining({ academicYear: expect.objectContaining({ name: 'National 2026' }) })] });
      const [event] = (await events(w.id, 'STUDENT_ENROLLMENT_CHANGED')).filter((e) => (e.metadata as { action: string }).action === 'ended');
      expect(event.metadata).toMatchObject({ outcome: ended, studentStatusChanged: false, remainingEnrollments: 1 });
      // The other calendar can still be worked with normally.
      await w.admin.client.patch(`${w.base}/enrollments/${x.eb.id}`).send({ unitId: x.form2.id }).expect(200);
    });

    it('applies the lifecycle change of the operation when the last running enrolment ends, and keeps each outcome', async () => {
      const w = await world();
      const x = await parallel(w);
      await end(w, x.ea.id, 'WITHDRAW').expect(200);
      expect(await statusOf(x.s.id)).toBe('ACTIVE');
      await end(w, x.eb.id, 'GRADUATE').expect(200);
      expect(await statusOf(x.s.id)).toBe('GRADUATED'); // decided by the operation that ended the last one
      expect(await enrolmentStatus(x.ea.id)).toBe('WITHDRAWN'); // the first outcome is untouched
      expect(await enrolmentStatus(x.eb.id)).toBe('GRADUATED');
      const kinds = (await prisma.enrollmentTransition.findMany({ where: { studentId: x.s.id, kind: { not: 'ENROLLED' } }, orderBy: { id: 'asc' } })).map((t) => t.kind);
      expect(kinds).toEqual(['WITHDRAWN', 'GRADUATED']);
      const [last] = (await events(w.id, 'STUDENT_ENROLLMENT_CHANGED')).slice(-1);
      expect(last.metadata).toMatchObject({ studentStatusChanged: true, remainingEnrollments: 0 });

      for (const [outcome, status] of [['TRANSFER', 'TRANSFERRED'], ['WITHDRAW', 'WITHDRAWN'], ['GRADUATE', 'GRADUATED']] as const) {
        const a = await academics(w, ` ${outcome}`);
        const single = await active(w);
        const e = (await enroll(w, single.id, { academicYearId: a.year.id, unitId: a.g1.id }).expect(201)).body;
        await end(w, e.id, outcome).expect(200);
        expect(await statusOf(single.id)).toBe(status);
      }
    });

    it('does not let a student who is not active be moved by an enrolment ending', async () => {
      const w = await world();
      const x = await parallel(w);
      await migrator.query(`UPDATE students SET status = 'INACTIVE' WHERE id = $1`, [x.s.id]); // an inconsistent legacy row
      await end(w, x.ea.id, 'WITHDRAW').expect(200);
      await end(w, x.eb.id, 'WITHDRAW').expect(200);
      expect(await statusOf(x.s.id)).toBe('INACTIVE');
    });

    it('keeps the student\'s other running enrolments when progression withdraws, transfers or graduates them from one year', async () => {
      const w = await world();
      const x = await parallel(w);
      const done = await progress(w, { sourceYearId: x.a.id, decisions: [{ enrollmentId: x.ea.id, outcome: 'WITHDRAW' }] }).expect(201);
      expect(done.body.transitions).toHaveLength(1);
      expect(await statusOf(x.s.id)).toBe('ACTIVE');
      expect(await enrolmentStatus(x.ea.id)).toBe('WITHDRAWN');
      expect(await enrolmentStatus(x.eb.id)).toBe('ACTIVE');
      const [event] = await events(w.id, 'STUDENT_PROGRESSION');
      expect(event.metadata).toMatchObject({ studentStatusChanges: 0 });
      // Leaving the last one by progression does change the student.
      await progress(w, { sourceYearId: x.b.id, decisions: [{ enrollmentId: x.eb.id, outcome: 'TRANSFER' }] }).expect(201);
      expect(await statusOf(x.s.id)).toBe('TRANSFERRED');
    });

    it('can still change the student\'s own status on purpose: ending every running enrolment together, or refusing', async () => {
      const w = await world();
      const x = await parallel(w);
      expect((await w.admin.client.post(`${w.base}/students/${x.s.id}/status`).send({ status: 'WITHDRAWN' }).expect(409)).body.code).toBe('STUDENT_HAS_ENROLLMENT');
      expect(await statusOf(x.s.id)).toBe('ACTIVE');
      await w.admin.client.post(`${w.base}/students/${x.s.id}/status`).send({ status: 'WITHDRAWN', endEnrollments: true }).expect(200);
      expect(await statusOf(x.s.id)).toBe('WITHDRAWN');
      expect(await enrolmentStatus(x.ea.id)).toBe('WITHDRAWN');
      expect(await enrolmentStatus(x.eb.id)).toBe('WITHDRAWN');
      expect(await actions(w.id, 'STUDENT_CHANGED')).toContain('status_changed');
    });

    it('allows enrolling again after an enrolment ended: at once while the student stays active, after reactivation otherwise', async () => {
      const w = await world();
      const x = await parallel(w);
      // Withdrawn from one calendar only: the student is still active and can be enrolled in that year again.
      await end(w, x.ea.id, 'WITHDRAW').expect(200);
      const again = (await enroll(w, x.s.id, { academicYearId: x.a.id, unitId: x.form2.id }).expect(201)).body;
      expect(again.id).not.toBe(x.ea.id);
      expect(await enrolmentStatus(x.ea.id)).toBe('WITHDRAWN'); // history stays beside the new enrolment
      expect(await prisma.enrollment.count({ where: { studentId: x.s.id, academicYearId: x.a.id } })).toBe(2);
      expect(await prisma.enrollment.count({ where: { studentId: x.s.id, status: 'ACTIVE' } })).toBe(2);

      // Leaving everything makes the student a leaver; they must be made active again on purpose.
      await end(w, again.id, 'TRANSFER').expect(200);
      await end(w, x.eb.id, 'TRANSFER').expect(200);
      expect(await statusOf(x.s.id)).toBe('TRANSFERRED');
      expect((await enroll(w, x.s.id, { academicYearId: x.a.id, unitId: x.form1.id }).expect(409)).body.code).toBe('STUDENT_NOT_ACTIVE');
      await w.admin.client.post(`${w.base}/students/${x.s.id}/status`).send({ status: 'ACTIVE' }).expect(200);
      await enroll(w, x.s.id, { academicYearId: x.b.id, unitId: x.form1.id }).expect(201);
      const history = (await w.admin.client.get(`${w.base}/students/${x.s.id}/enrollments`).expect(200)).body.enrollments.map((e: { status: string }) => e.status);
      expect(history.filter((st: string) => st === 'TRANSFERRED')).toHaveLength(2);
      expect(history.filter((st: string) => st === 'WITHDRAWN')).toHaveLength(1);
      expect(history.filter((st: string) => st === 'ACTIVE')).toHaveLength(1);
    });

    it('serialises simultaneous endings: both enrolments end, and the student is left exactly as the last operation decided', async () => {
      for (let round = 0; round < 3; round++) {
        const w = await world(`Race ${round}`);
        const x = await parallel(w);
        const results = await Promise.all([end(w, x.ea.id, 'WITHDRAW'), end(w, x.eb.id, 'GRADUATE')]);
        expect(results.map((r) => r.status)).toEqual([200, 200]);
        expect(await enrolmentStatus(x.ea.id)).toBe('WITHDRAWN');
        expect(await enrolmentStatus(x.eb.id)).toBe('GRADUATED');
        // Never active with nothing running, and never a leaver while something runs; the later transition wins.
        const [, last] = await prisma.enrollmentTransition.findMany({ where: { studentId: x.s.id, kind: { not: 'ENROLLED' } }, orderBy: { id: 'asc' } });
        expect(await statusOf(x.s.id)).toBe(last.kind === 'GRADUATED' ? 'GRADUATED' : 'WITHDRAWN');
      }
    });

    it('serialises an ending against a new enrolment so the student\'s status always agrees with what runs', async () => {
      for (let round = 0; round < 3; round++) {
        const w = await world(`Mix ${round}`);
        const x = await parallel(w);
        await end(w, x.eb.id, 'WITHDRAW').expect(200); // only Cambridge runs now
        const [ending, enrolling] = await Promise.all([end(w, x.ea.id, 'WITHDRAW'), enroll(w, x.s.id, { academicYearId: x.b.id, unitId: x.form1.id })]);
        expect(ending.status).toBe(200);
        expect([201, 409]).toContain(enrolling.status);
        const running = await prisma.enrollment.count({ where: { studentId: x.s.id, status: 'ACTIVE' } });
        const status = await statusOf(x.s.id);
        // Enrolled first: the new enrolment keeps the student active. Ended first: they left, and the enrolment was refused.
        expect(running > 0 ? 'ACTIVE' : 'WITHDRAWN').toBe(status);
        expect(running).toBe(enrolling.status === 201 ? 1 : 0);
      }
    });

    it('never leaves a student active with nothing running, or a leaver with something running, after any of these operations', async () => {
      const w = await world();
      const x = await parallel(w);
      await end(w, x.ea.id, 'GRADUATE').expect(200);
      await end(w, x.eb.id, 'WITHDRAW').expect(200);
      const { rows } = await migrator.query(
        `SELECT s.id FROM students s WHERE s.school_id = $1 AND (
           (s.status = 'ACTIVE' AND EXISTS (SELECT 1 FROM enrollments e WHERE e.student_id = s.id AND e.status <> 'ACTIVE')
              AND NOT EXISTS (SELECT 1 FROM enrollments e WHERE e.student_id = s.id AND e.status = 'ACTIVE'))
           OR (s.status IN ('GRADUATED', 'WITHDRAWN', 'TRANSFERRED') AND EXISTS (SELECT 1 FROM enrollments e WHERE e.student_id = s.id AND e.status = 'ACTIVE')))`,
        [w.id],
      );
      expect(rows).toEqual([]);
    });
  });

  describe('permissions', () => {
    it('denies every student route to members without the matching permission, and to anyone not signed in', async () => {
      const w = await world();
      const a = await academics(w);
      const s = await active(w);
      const e = (await enroll(w, s.id, { academicYearId: a.year.id, unitId: a.g1.id }).expect(201)).body;
      const g = (await w.admin.client.post(`${w.base}/students/${s.id}/guardians`).send({ person: { firstName: 'G', lastName: 'H' }, relationshipType: 'PARENT' }).expect(201)).body;
      const doc = (await (await uploader(w))(s.id).expect(201)).body;
      const batch = (await progress(w, { sourceYearId: a.year.id, targetYearId: a.next.id, decisions: [{ enrollmentId: e.id, outcome: 'PROMOTE', targetUnitId: a.g2.id }] }).expect(201)).body;
      const b = w.base;
      const id = crypto.randomUUID();
      type Call = [string, (c: Client) => request.Test, string];
      const calls: Call[] = [
        ['school.students.read', (c) => c.get(`${b}/students`), 'list'],
        ['school.students.read', (c) => c.get(`${b}/students/${s.id}`), 'get'],
        ['school.students.read', (c) => c.get(`${b}/students/${s.id}/photo`), 'photo'],
        ['school.students.manage', (c) => c.post(`${b}/students`).send({ firstName: 'N', lastName: 'M' }), 'create'],
        ['school.students.manage', (c) => c.patch(`${b}/students/${s.id}`).send({ town: 'X1' }), 'update'],
        ['school.students.manage', (c) => c.post(`${b}/students/${s.id}/status`).send({ status: 'INACTIVE' }), 'status'],
        ['school.students.manage', (c) => c.delete(`${b}/students/${id}`), 'delete'],
        ['school.students.manage', (c) => c.put(`${b}/students/${s.id}/photo`).set('Content-Type', 'image/png').send(PNG), 'set photo'],
        ['school.students.manage', (c) => c.delete(`${b}/students/${s.id}/photo`), 'remove photo'],
        ['school.students.reports.read', (c) => c.get(`${b}/students/summary`), 'summary'],
        ['school.students.reports.read', (c) => c.get(`${b}/students/history`), 'history'],
        ['school.students.reports.read', (c) => c.get(`${b}/students/export`), 'export'],
        ['school.students.guardians.read', (c) => c.get(`${b}/students/${s.id}/guardians`), 'guardians'],
        ['school.students.guardians.read', (c) => c.get(`${b}/guardians`).query({ search: 'gh' }), 'people'],
        ['school.students.guardians.read', (c) => c.get(`${b}/guardians/${g.person.id}`), 'person'],
        ['school.students.guardians.manage', (c) => c.post(`${b}/students/${s.id}/guardians`).send({ person: { firstName: 'P', lastName: 'Q' }, relationshipType: 'OTHER' }), 'add guardian'],
        ['school.students.guardians.manage', (c) => c.patch(`${b}/students/${s.id}/guardians/${g.id}`).send({ note: 'n1' }), 'update guardian'],
        ['school.students.guardians.manage', (c) => c.post(`${b}/students/${s.id}/guardians/${g.id}/end`).send({}), 'end guardian'],
        ['school.students.documents.read', (c) => c.get(`${b}/students/${s.id}/documents`), 'documents'],
        ['school.students.documents.read', (c) => c.get(`${b}/students/${s.id}/documents/${doc.id}/content`), 'download'],
        ['school.students.documents.manage', (c) => c.patch(`${b}/students/${s.id}/documents/${doc.id}`).send({ title: 'New title' }), 'update document'],
        ['school.students.documents.manage', (c) => c.delete(`${b}/students/${s.id}/documents/${id}`), 'remove document'],
        ['school.enrollments.read', (c) => c.get(`${b}/enrollments`), 'enrolments'],
        ['school.enrollments.read', (c) => c.get(`${b}/students/${s.id}/enrollments`), 'enrolment history'],
        ['school.enrollments.read', (c) => c.get(`${b}/progression-batches`), 'batches'],
        ['school.enrollments.read', (c) => c.get(`${b}/progression-batches/${batch.id}`), 'batch'],
        ['school.enrollments.manage', (c) => c.post(`${b}/students/${s.id}/enrollments`).send({ academicYearId: a.year.id, unitId: a.g2.id }), 'enrol'],
        ['school.enrollments.manage', (c) => c.patch(`${b}/enrollments/${id}`).send({ rollNumber: '5' }), 'place'],
        ['school.enrollments.manage', (c) => c.post(`${b}/enrollments/${id}/end`).send({ outcome: 'WITHDRAW' }), 'end enrolment'],
        ['school.progression.manage', (c) => c.get(`${b}/progression/preview`).query({ sourceYearId: a.year.id }), 'preview'],
        ['school.progression.manage', (c) => c.post(`${b}/progression`).send({ sourceYearId: a.year.id, decisions: [{ enrollmentId: id, outcome: 'WITHDRAW' }] }), 'progress'],
      ];
      const holders = new Map(Object.entries(w.narrow));
      for (const [permission, call, label] of calls) {
        await call(as(app)).expect(401);
        await call(w.bare.client).expect(403);
        for (const [key, who] of holders) if (key !== permission) expect((await call(who.client)).status, `${label} with ${key}`).toBe(403);
        const status = (await call(holders.get(permission)!.client)).status;
        expect(status, `${label} with ${permission}`).not.toBe(403);
        expect(status, `${label} with ${permission}`).not.toBe(401);
      }
    });

    it('lets the administrator role do everything and a read-only member only look, never at guardians or documents', async () => {
      const w = await world();
      const s = await active(w);
      await w.reader.client.get(`${w.base}/students`).expect(200);
      await w.reader.client.get(`${w.base}/students/${s.id}`).expect(200);
      await w.reader.client.get(`${w.base}/enrollments`).expect(200);
      await w.reader.client.get(`${w.base}/students/${s.id}/guardians`).expect(403);
      await w.reader.client.get(`${w.base}/students/${s.id}/documents`).expect(403);
      await w.reader.client.post(`${w.base}/students`).send({ firstName: 'X', lastName: 'Y' }).expect(403);
      await w.reader.client.get(`${w.base}/students/export`).expect(403);
      expect(await prisma.student.count()).toBe(1);
    });

    it('is a school permission: platform roles grant nothing inside a school', async () => {
      const w = await world();
      const s = await active(w);
      const platform = await fixtures.user({ email: 'platform@example.test' });
      await fixtures.platformRole(platform.id, permissionCatalog.list('PLATFORM').map((p) => p.key));
      const client = as(app, await login(app, platform.email));
      await client.get(`${w.base}/students`).expect(404);
      await client.get(`${w.base}/students/${s.id}`).expect(404);
      await client.post(`${w.base}/students`).send({ firstName: 'X', lastName: 'Y' }).expect(404);
    });

    it('registers every student permission in the catalogue, and gives them to the administrator role of new schools', async () => {
      expect(STUDENT_PERMISSIONS.length).toBe(10);
      for (const key of STUDENT_PERMISSIONS) expect(permissionCatalog.get(key)?.scope).toBe('SCHOOL');
      const school = await fixtures.school('New School');
      const roles = await import('../src/schools/school-roles.service.js');
      await prisma.$transaction((tx) => new roles.SchoolRolesService().ensureAdministratorRole(tx, school.id));
      const granted = (await prisma.schoolRolePermission.findMany({ where: { schoolId: school.id } })).map((p) => p.permission);
      for (const key of STUDENT_PERMISSIONS) expect(granted).toContain(key);
    });
  });

  describe('tenant isolation', () => {
    it('keeps every school\'s students, guardians, documents and enrolments out of reach of every other school', async () => {
      const w = await world();
      const v = await world('Other School');
      const a = await academics(w);
      const s = await active(w, { admissionNumber: 'SECRET-1' });
      const e = (await enroll(w, s.id, { academicYearId: a.year.id, unitId: a.g1.id }).expect(201)).body;
      const g = (await w.admin.client.post(`${w.base}/students/${s.id}/guardians`).send({ person: { firstName: 'G', lastName: 'H' }, relationshipType: 'PARENT' }).expect(201)).body;
      const doc = (await (await uploader(w))(s.id).expect(201)).body;
      const c = v.admin.client;
      expect((await c.get(`${v.base}/students`).expect(200)).body.total).toBe(0);
      expect((await c.get(`${v.base}/students`).query({ search: 'SECRET' }).expect(200)).body.total).toBe(0);
      await c.get(`${v.base}/students/${s.id}`).expect(404);
      await c.patch(`${v.base}/students/${s.id}`).send({ town: 'X1' }).expect(404);
      await c.delete(`${v.base}/students/${s.id}`).expect(404);
      await c.get(`${v.base}/students/${s.id}/guardians`).expect(404);
      await c.get(`${v.base}/guardians/${g.person.id}`).expect(404);
      await c.get(`${v.base}/students/${s.id}/documents/${doc.id}/content`).expect(404);
      await c.get(`${v.base}/students/${s.id}/enrollments`).expect(404);
      await c.patch(`${v.base}/enrollments/${e.id}`).send({ rollNumber: '5' }).expect(404);
      await c.post(`${v.base}/enrollments/${e.id}/end`).send({ outcome: 'WITHDRAW' }).expect(404);
      await c.get(`${v.base}/progression/preview`).query({ sourceYearId: a.year.id }).expect(400);
      // Using another school's path is not possible without membership.
      await c.get(`${w.base}/students`).expect(404);
      await c.post(`${w.base}/students`).send({ firstName: 'X', lastName: 'Y' }).expect(404);
      expect((await c.get(`${v.base}/guardians`).query({ search: 'GH' }).expect(200)).body).toEqual([]);
      expect(await prisma.student.count({ where: { schoolId: v.id } })).toBe(0);
    });
  });

  describe('audit', () => {
    it('attributes every kind of change to the person who made it, and keeps them per school', async () => {
      const w = await world();
      const v = await world('Other School');
      const a = await academics(w);
      const s = await active(w);
      await w.admin.client.patch(`${w.base}/students/${s.id}`).send({ town: 'Ho' }).expect(200);
      const g = (await w.admin.client.post(`${w.base}/students/${s.id}/guardians`).send({ person: { firstName: 'G', lastName: 'H' }, relationshipType: 'PARENT' }).expect(201)).body;
      await w.admin.client.post(`${w.base}/students/${s.id}/guardians/${g.id}/end`).send({}).expect(200);
      await (await uploader(w))(s.id).expect(201);
      const e = (await enroll(w, s.id, { academicYearId: a.year.id, unitId: a.g1.id }).expect(201)).body;
      await progress(w, { sourceYearId: a.year.id, targetYearId: a.next.id, decisions: [{ enrollmentId: e.id, outcome: 'PROMOTE', targetUnitId: a.g2.id }] }).expect(201);
      for (const type of ['STUDENT_CHANGED', 'STUDENT_GUARDIAN_CHANGED', 'STUDENT_DOCUMENT_CHANGED', 'STUDENT_ENROLLMENT_CHANGED', 'STUDENT_PROGRESSION']) {
        const found = await events(w.id, type);
        expect(found.length, type).toBeGreaterThan(0);
        for (const event of found) expect(event.actorUserId, type).toBe(w.admin.user.id);
        expect(await events(v.id, type)).toHaveLength(0);
      }
      const history = (await w.admin.client.get(`${w.base}/students/history`).query({ studentId: s.id }).expect(200)).body.events;
      expect(history.length).toBeGreaterThan(5);
      expect(history[0].actor).toMatchObject({ id: w.admin.user.id });
    });

    it('never copies contact details, addresses or birth dates into the log', async () => {
      const w = await world();
      const s = await active(w, { dateOfBirth: '2015-03-02', phone: '+233 24 111 2222', addressLine: '12 Palm Road', email: 'private@family.test', previousSchool: 'Sunrise Primary' });
      await w.admin.client.post(`${w.base}/students/${s.id}/guardians`).send({ person: { firstName: 'G', lastName: 'H', phone: '+233 20 333 4444', occupation: 'Chef' }, relationshipType: 'PARENT', note: 'Do not call after 8pm' }).expect(201);
      const dump = JSON.stringify(await prisma.auditEvent.findMany({ where: { schoolId: w.id } }));
      for (const secret of ['2015-03-02', '111 2222', 'Palm Road', 'private@family', 'Sunrise', '333 4444', 'Chef', 'after 8pm']) expect(dump, secret).not.toContain(secret);
    });
  });

  describe('reports and exports', () => {
    it('summarises students by status, placement, missing guardians and documents about to expire', async () => {
      const w = await world();
      const a = await academics(w);
      const [one, two] = [await active(w, { gender: 'FEMALE' }), await active(w, { gender: 'MALE' })];
      await makeStudent(w, { status: 'DRAFT' });
      await enroll(w, one.id, { academicYearId: a.year.id, unitId: a.g1.id }).expect(201);
      await w.admin.client.post(`${w.base}/students/${one.id}/guardians`).send({ person: { firstName: 'G', lastName: 'H' }, relationshipType: 'PARENT', isPrimaryContact: true }).expect(201);
      await (await uploader(w))(two.id, { expiresOn: '2020-01-01' }).expect(201);
      const sum = (await w.admin.client.get(`${w.base}/students/summary`).query({ academicYearId: a.year.id }).expect(200)).body;
      expect(sum.byStatus).toEqual(expect.arrayContaining([{ status: 'ACTIVE', count: 2 }, { status: 'DRAFT', count: 1 }]));
      expect(sum.activeByGender).toMatchObject({ FEMALE: 1, MALE: 1 });
      expect(sum.activeWithoutGuardian).toBe(1);
      expect(sum.activeWithoutPrimaryContact).toBe(1);
      expect(sum.placement).toMatchObject({ byUnit: [{ unit: 'Grade 1', count: 1 }], activeStudentsNotEnrolled: 1 });
      expect(sum.documentsExpiringSoon).toHaveLength(1);
    });

    it('exports the filtered directory as CSV, neutralises spreadsheet formulas, and audits the export', async () => {
      const w = await world();
      await active(w, { firstName: '=HYPERLINK("http://x")', lastName: 'Zulu', admissionNumber: 'X-1' });
      await active(w, { firstName: 'Plain', lastName: 'Person', admissionNumber: 'X-2' });
      const res = await w.admin.client.get(`${w.base}/students/export`).query({ search: 'Zulu' }).expect(200);
      expect(res.headers['content-type']).toContain('text/csv');
      const text = res.text ?? Buffer.from(res.body).toString('utf8');
      expect(text).toContain("'=HYPERLINK");
      expect(text).not.toContain('Plain');
      const [event] = (await events(w.id, 'STUDENT_CHANGED')).filter((e) => (e.metadata as { action: string }).action === 'exported');
      expect(event).toMatchObject({ actorUserId: w.admin.user.id });
      expect(event.metadata).toMatchObject({ rows: 1 });
      expect(JSON.stringify(event.metadata)).not.toContain('X-1');
    });
  });

  describe('transactions', () => {
    it('leaves nothing behind when a change fails part-way: the change and its audit event stand or fall together', async () => {
      const w = await world();
      const audit = app.get(AuditService);
      vi.spyOn(audit, 'record').mockRejectedValueOnce(new Error('audit store unavailable'));
      await student(w, { admissionNumber: 'ROLL-1' }).expect(500);
      vi.restoreAllMocks();
      expect(await prisma.student.count()).toBe(0);
      expect(await prisma.person.count()).toBe(0); // the person is not left behind
      await student(w, { admissionNumber: 'ROLL-1' }).expect(201); // the number was not left reserved

      const s = await active(w);
      vi.spyOn(audit, 'record').mockRejectedValueOnce(new Error('audit store unavailable'));
      await w.admin.client.post(`${w.base}/students/${s.id}/guardians`).send({ person: { firstName: 'G', lastName: 'H' }, relationshipType: 'PARENT' }).expect(500);
      vi.restoreAllMocks();
      expect(await prisma.studentGuardian.count()).toBe(0);
      expect(await prisma.person.count({ where: { firstName: 'G' } })).toBe(0);

      const a = await academics(w);
      vi.spyOn(audit, 'record').mockRejectedValueOnce(new Error('audit store unavailable'));
      await enroll(w, s.id, { academicYearId: a.year.id, unitId: a.g1.id }).expect(500);
      vi.restoreAllMocks();
      expect(await prisma.enrollment.count()).toBe(0);
      expect(await prisma.enrollmentTransition.count()).toBe(0);
    });

    it('lets only one of several simultaneous creations with the same admission number through', async () => {
      const w = await world();
      const results = await Promise.all([1, 2, 3, 4, 5, 6].map(() => student(w, { admissionNumber: 'RACE-1' })));
      expect(results.map((r) => r.status).sort((x, y) => x - y)).toEqual([201, 409, 409, 409, 409, 409]);
      expect(await prisma.student.count()).toBe(1);
      expect(await prisma.person.count()).toBe(1);
    });

    it('serialises updates to one record: of several stale edits only the first stands', async () => {
      const w = await world();
      const s = await active(w);
      const results = await Promise.all([1, 2, 3].map((n) => w.admin.client.patch(`${w.base}/students/${s.id}`).send({ town: `Town ${n}`, expectedUpdatedAt: s.updatedAt })));
      expect(results.map((r) => r.status).sort((x, y) => x - y)).toEqual([200, 409, 409]);
    });
  });
});
