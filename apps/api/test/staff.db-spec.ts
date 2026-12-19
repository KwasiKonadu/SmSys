import type { NestExpressApplication } from '@nestjs/platform-express';
import type pg from 'pg';
import request from 'supertest';
import { vi } from 'vitest';
import { permissionCatalog } from '../src/access/permission-catalog.js';
import '../src/access/permissions/index.js';
import { AuditService } from '../src/audit/audit.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { DocumentStorage, StorageObjectNotFoundError, StorageUnavailableError } from '../src/storage/document-storage.js';
import { as, PDF, PNG, type Client } from './support/onboarding.js';
import { connectMigrator, createTestApp, Fixtures, login, ORIGIN, truncateAll } from './support/test-app.js';

const ALL_SCHOOL = permissionCatalog.list('SCHOOL').map((p) => p.key);
const STAFF_PERMISSIONS = permissionCatalog.list('SCHOOL').map((p) => p.key).filter((k) => /^school\.(staff|teaching)\./.test(k));
const READER = ['school.profile.read', 'school.staff.read', 'school.teaching.read', 'school.academic.read'];

describe('Staff management', () => {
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
  /** A school with an administrator, a read-only member, a member with almost nothing, and one narrow member per permission. */
  async function world(name = 'Bright Academy') {
    const n = ++counter;
    const school = await fixtures.school(name);
    const person = async (label: string, permissions: string[]) => {
      const user = await fixtures.user({ email: `${label}${n}@example.test`, fullName: `${label} ${n}` });
      await fixtures.schoolMember(user.id, school.id, permissions);
      return { user, client: as(app, await login(app, user.email)) };
    };
    const narrow: Record<string, Awaited<ReturnType<typeof person>>> = {};
    for (const key of STAFF_PERMISSIONS) narrow[key] = await person(key.replace(/\W/g, ''), ['school.profile.read', key]);
    return { id: school.id, base: `/schools/${school.id}`, admin: await person('admin', ALL_SCHOOL), reader: await person('reader', READER), bare: await person('bare', ['school.profile.read']), narrow };
  }
  type World = Awaited<ReturnType<typeof world>>;

  const staff = (w: World, body: Record<string, unknown> = {}) => w.admin.client.post(`${w.base}/staff`).send({ firstName: 'Kwame', lastName: 'Asante', ...body });
  const makeStaff = async (w: World, body: Record<string, unknown> = {}) => (await staff(w, body).expect(201)).body as { id: string; updatedAt: string; name: string };
  const events = (schoolId: string, type: string) => prisma.auditEvent.findMany({ where: { schoolId, type: type as never }, orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }] });
  const actions = async (schoolId: string, type: string) => (await events(schoolId, type)).map((e) => (e.metadata as { action: string }).action);

  /** An active year, a grade, a year-scoped class under it, two subjects offered at the class and the grade. */
  async function academics(w: World, label = '') {
    const c = w.admin.client;
    const year = (await c.post(`${w.base}/academic-years`).send({ name: `2026/2027${label}`, startDate: '2026-09-01', endDate: '2027-07-31' }).expect(201)).body;
    await c.post(`${w.base}/academic-years/${year.id}/activate`).send({}).expect(200);
    const gradeKind = (await c.post(`${w.base}/structure/kinds`).send({ name: `Grade${label}` }).expect(201)).body;
    const classKind = (await c.post(`${w.base}/structure/kinds`).send({ name: `Class${label}`, yearScoped: true, rank: 5 }).expect(201)).body;
    const grade = (await c.post(`${w.base}/structure/units`).send({ kindId: gradeKind.id, name: 'Grade 1' }).expect(201)).body;
    const klass = (await c.post(`${w.base}/structure/units`).send({ kindId: classKind.id, name: '1A', academicYearId: year.id, parentIds: [grade.id] }).expect(201)).body;
    const klassB = (await c.post(`${w.base}/structure/units`).send({ kindId: classKind.id, name: '1B', academicYearId: year.id, parentIds: [grade.id] }).expect(201)).body;
    const maths = (await c.post(`${w.base}/subjects`).send({ name: 'Mathematics', code: 'MAT' }).expect(201)).body;
    const english = (await c.post(`${w.base}/subjects`).send({ name: 'English' }).expect(201)).body;
    const offer = async (subject: { id: string }, unitIds: string[]) =>
      (await c.post(`${w.base}/subjects/${subject.id}/offerings`).send({ unitIds }).expect(201)).body;
    await offer(maths, [klass.id, klassB.id, grade.id]);
    await offer(english, [klass.id]);
    const offerings = await prisma.subjectOffering.findMany({ where: { schoolId: w.id }, include: { subject: true, unit: true } });
    const find = (subject: string, unit: string) => offerings.find((o) => o.subject.name === subject && o.unit.name === unit)!.id;
    return { year, grade, klass, klassB, maths, english, mathsA: find('Mathematics', '1A'), mathsB: find('Mathematics', '1B'), mathsGrade: find('Mathematics', 'Grade 1'), englishA: find('English', '1A') };
  }
  const assign = (w: World, body: Record<string, unknown>) => w.admin.client.post(`${w.base}/teaching-assignments`).send(body);

  // Uploads need the raw body, which `as()` only offers for registrations; sign in separately for them.
  async function uploader(w: World, who: 'admin' | 'reader' | 'bare' = 'admin', email?: string) {
    const person = w[who];
    const session = await login(app, email ?? person.user.email);
    return (staffId: string, query: Record<string, unknown> = {}, bytes: Buffer = PDF, type = 'application/pdf') =>
      request(app.getHttpServer())
        .post(`${w.base}/staff/${staffId}/documents`)
        .query({ category: 'Qualification', title: 'B.Ed certificate', fileName: 'bed.pdf', ...query })
        .set('Origin', ORIGIN)
        .set('Cookie', session.header)
        .set('X-CSRF-Token', session.csrfToken)
        .set('Content-Type', type)
        .send(bytes);
  }

  describe('staff records', () => {
    it('saves an incomplete profile (names only), defaults to teaching, and records who created it', async () => {
      const w = await world();
      const created = await staff(w).expect(201);
      expect(created.body).toMatchObject({ firstName: 'Kwame', lastName: 'Asante', name: 'Kwame Asante', staffType: 'TEACHING', status: 'ACTIVE', staffNumber: null, dateOfBirth: null, account: null, departments: [], photo: null });
      const [event] = await events(w.id, 'STAFF_CHANGED');
      expect(event).toMatchObject({ actorUserId: w.admin.user.id, schoolId: w.id });
      expect(event.metadata).toMatchObject({ action: 'created', staffId: created.body.id, name: 'Kwame Asante' });
    });

    it('stores the full profile, designation, departments and school-defined information', async () => {
      const w = await world();
      const dept = (await w.admin.client.post(`${w.base}/staff-departments`).send({ name: 'Science' }).expect(201)).body;
      const desig = (await w.admin.client.post(`${w.base}/staff-designations`).send({ name: 'Head of Science' }).expect(201)).body;
      const { body } = await staff(w, {
        staffNumber: 'T-001', otherNames: 'Yaw', gender: 'MALE', dateOfBirth: '1985-04-12', email: 'kwame@school.test', phone: '+233 24 111 2222',
        addressLine: '3 Palm Street', town: 'Kumasi', region: 'Ashanti', nationality: 'Ghanaian', emergencyContactName: 'Ama Asante', emergencyContactPhone: '+233 20 333 4444',
        staffType: 'NON_TEACHING', designationId: desig.id, dateJoined: '2020-09-01', departmentIds: [dept.id], extra: { 'Union membership': 'GNAT' },
      }).expect(201);
      expect(body).toMatchObject({
        staffNumber: 'T-001', name: 'Kwame Yaw Asante', dateOfBirth: '1985-04-12', dateJoined: '2020-09-01', designation: { name: 'Head of Science' },
        departments: [{ id: dept.id, name: 'Science' }], extra: { 'Union membership': 'GNAT' }, staffType: 'NON_TEACHING',
      });
    });

    it('validates input and names the field', async () => {
      const w = await world();
      const cases: [Record<string, unknown>, string][] = [
        [{ firstName: '' }, 'firstName'], [{ lastName: undefined }, 'lastName'], [{ email: 'nope' }, 'email'], [{ phone: 'abc' }, 'phone'],
        [{ dateOfBirth: '2999-01-01' }, 'dateOfBirth'], [{ dateOfBirth: '12/04/1985' }, 'dateOfBirth'], [{ gender: 'X' }, 'gender'],
        [{ staffType: 'HEAD' }, 'staffType'], [{ staffNumber: '!!' }, 'staffNumber'], [{ unknownField: 1 }, 'unknownField'],
        [{ extra: Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`k${i}`, 'v'])) }, 'extra'], [{ departmentIds: ['not-a-uuid'] }, 'departmentIds'],
      ];
      for (const [body, field] of cases) {
        const res = await w.admin.client.post(`${w.base}/staff`).send({ firstName: 'A', lastName: 'B', ...body }).expect(400);
        expect(JSON.stringify(res.body.message), field).toContain(field);
      }
      expect(await prisma.staff.count()).toBe(0);
    });

    it('edits a profile, audits the change without copying personal details, and refuses a stale copy', async () => {
      const w = await world();
      const s = await makeStaff(w, { phone: '+233 24 111 2222', town: 'Accra' });
      const edited = await w.admin.client.patch(`${w.base}/staff/${s.id}`).send({ phone: '+233 24 999 8888', lastName: 'Mensah', town: null, expectedUpdatedAt: s.updatedAt }).expect(200);
      expect(edited.body).toMatchObject({ lastName: 'Mensah', phone: '+233 24 999 8888', town: null });

      const [, updated] = await events(w.id, 'STAFF_CHANGED');
      expect(updated.metadata).toMatchObject({ action: 'updated', staffId: s.id, changes: { lastName: { from: 'Asante', to: 'Mensah' } } });
      expect((updated.metadata as { fields: string[] }).fields.sort()).toEqual(['lastName', 'phone', 'town']);
      expect(JSON.stringify(updated.metadata)).not.toMatch(/999 8888|111 2222|Accra/);

      const stale = await w.admin.client.patch(`${w.base}/staff/${s.id}`).send({ firstName: 'Old', expectedUpdatedAt: s.updatedAt }).expect(409);
      expect(stale.body.code).toBe('STALE_UPDATE');
      await w.admin.client.patch(`${w.base}/staff/${s.id}`).send({ lastName: 'Mensah' }).expect(200);
      expect(await events(w.id, 'STAFF_CHANGED')).toHaveLength(2); // a save that changes nothing leaves no event
    });

    it('records that gender changed, but never its value, in the audit log', async () => {
      const w = await world();
      const s = await makeStaff(w, { gender: 'FEMALE' });
      await w.admin.client.patch(`${w.base}/staff/${s.id}`).send({ gender: 'MALE' }).expect(200);
      const [, updated] = await events(w.id, 'STAFF_CHANGED');
      expect(updated.metadata).toMatchObject({ action: 'updated', fields: ['gender'], changes: {} });
      expect(JSON.stringify(await prisma.auditEvent.findMany({ where: { schoolId: w.id } }))).not.toMatch(/FEMALE|"MALE"/);
    });

    it('changes and clears the designation of an existing record', async () => {
      const w = await world();
      const desig = (await w.admin.client.post(`${w.base}/staff-designations`).send({ name: 'Head of Science' }).expect(201)).body;
      const s = await makeStaff(w, { staffNumber: 'T-9' });
      const set = await w.admin.client.patch(`${w.base}/staff/${s.id}`).send({ designationId: desig.id, staffNumber: 'T-9', town: null, expectedUpdatedAt: s.updatedAt }).expect(200);
      expect(set.body.designation).toMatchObject({ id: desig.id, name: 'Head of Science' });
      const cleared = await w.admin.client.patch(`${w.base}/staff/${s.id}`).send({ designationId: null }).expect(200);
      expect(cleared.body.designation).toBeNull();
    });

    it('archives and restores, hiding archived people from the default list but keeping the record', async () => {
      const w = await world();
      const a = await makeStaff(w, { firstName: 'Active', lastName: 'One' });
      const b = await makeStaff(w, { firstName: 'Archived', lastName: 'Two' });
      const archived = await w.admin.client.post(`${w.base}/staff/${b.id}/status`).send({ status: 'ARCHIVED', reason: 'Retired' }).expect(200);
      expect(archived.body.status).toBe('ARCHIVED');
      expect((await prisma.staff.findUniqueOrThrow({ where: { id: b.id } })).archivedAt).not.toBeNull();

      const current = await w.admin.client.get(`${w.base}/staff`).expect(200);
      expect(current.body.items.map((i: { id: string }) => i.id)).toEqual([a.id]);
      expect((await w.admin.client.get(`${w.base}/staff`).query({ status: 'ARCHIVED' }).expect(200)).body.items).toHaveLength(1);
      expect((await w.admin.client.get(`${w.base}/staff`).query({ scope: 'all' }).expect(200)).body.total).toBe(2);
      await w.admin.client.get(`${w.base}/staff/${b.id}`).expect(200);

      await w.admin.client.post(`${w.base}/staff/${b.id}/status`).send({ status: 'ARCHIVED' }).expect(409);
      const restored = await w.admin.client.post(`${w.base}/staff/${b.id}/status`).send({ status: 'ACTIVE' }).expect(200);
      expect(restored.body.status).toBe('ACTIVE');
      expect((await prisma.staff.findUniqueOrThrow({ where: { id: b.id } })).archivedAt).toBeNull();
      expect(await actions(w.id, 'STAFF_CHANGED')).toEqual(['created', 'created', 'archived', 'restored']);
      expect((await events(w.id, 'STAFF_CHANGED'))[2].metadata).toMatchObject({ from: 'ACTIVE', to: 'ARCHIVED', reason: 'Retired' });
    });

    it('records the date left, and refuses one before the date joined', async () => {
      const w = await world();
      const s = await makeStaff(w, { dateJoined: '2022-01-10' });
      await w.admin.client.post(`${w.base}/staff/${s.id}/status`).send({ status: 'LEFT', dateLeft: '2021-01-01' }).expect(400);
      const left = await w.admin.client.post(`${w.base}/staff/${s.id}/status`).send({ status: 'LEFT', dateLeft: '2024-07-31' }).expect(200);
      expect(left.body).toMatchObject({ status: 'LEFT', dateLeft: '2024-07-31' });
      expect((await w.admin.client.post(`${w.base}/staff/${s.id}/status`).send({ status: 'ACTIVE' }).expect(200)).body.dateLeft).toBeNull();
    });

    it('searches, filters, sorts and pages', async () => {
      const w = await world();
      const dept = (await w.admin.client.post(`${w.base}/staff-departments`).send({ name: 'Arts' }).expect(201)).body;
      await makeStaff(w, { firstName: 'Ama', lastName: 'Boateng', staffNumber: 'A-10', staffType: 'TEACHING', departmentIds: [dept.id], email: 'ama@school.test' });
      await makeStaff(w, { firstName: 'Kofi', lastName: 'Adjei', staffNumber: 'A-02', staffType: 'NON_TEACHING', dateJoined: '2021-01-01' });
      await makeStaff(w, { firstName: 'Esi', lastName: 'Cudjoe', staffType: 'TEACHING', dateJoined: '2024-01-01' });
      const list = async (query: Record<string, unknown>) => (await w.admin.client.get(`${w.base}/staff`).query(query).expect(200)).body;
      const names = (b: { items: { firstName: string }[] }) => b.items.map((i) => i.firstName);

      expect(names(await list({}))).toEqual(['Kofi', 'Ama', 'Esi']); // by last name: Adjei, Boateng, Cudjoe
      expect(names(await list({ search: 'bOat' }))).toEqual(['Ama']);
      expect(names(await list({ search: 'a-02' }))).toEqual(['Kofi']);
      expect(names(await list({ search: 'ama@school' }))).toEqual(['Ama']);
      expect(names(await list({ type: 'NON_TEACHING' }))).toEqual(['Kofi']);
      expect(names(await list({ departmentId: dept.id }))).toEqual(['Ama']);
      expect(names(await list({ sort: 'number' }))).toEqual(['Kofi', 'Ama', 'Esi']);
      expect(names(await list({ sort: 'joined' }))).toEqual(['Esi', 'Kofi', 'Ama']);
      const page = await list({ pageSize: 2, page: 2 });
      expect(page).toMatchObject({ total: 3, page: 2, pageSize: 2 });
      expect(names(page)).toEqual(['Esi']);
      await w.admin.client.get(`${w.base}/staff`).query({ pageSize: 1000 }).expect(400);
      await w.admin.client.get(`${w.base}/staff`).query({ status: 'GONE' }).expect(400);
    });

    it('deletes a record nothing refers to, and keeps one with history', async () => {
      const w = await world();
      const unused = await makeStaff(w);
      await w.admin.client.delete(`${w.base}/staff/${unused.id}`).expect(200);
      expect(await prisma.staff.count()).toBe(0);
      expect(await actions(w.id, 'STAFF_CHANGED')).toEqual(['created', 'deleted']);

      const a = await academics(w);
      const teacher = await makeStaff(w, { firstName: 'Teach', lastName: 'Er' });
      await assign(w, { staffId: teacher.id, academicYearId: a.year.id, offeringIds: [a.mathsA] }).expect(201);
      const refused = await w.admin.client.delete(`${w.base}/staff/${teacher.id}`).expect(409);
      expect(refused.body.code).toBe('STAFF_IN_USE');
      expect(await prisma.staff.count()).toBe(1);
    });
  });

  describe('staff numbers', () => {
    it('are unique within a school regardless of case and punctuation, but not across schools', async () => {
      const a = await world('School A');
      const b = await world('School B');
      await staff(a, { staffNumber: 'T-001' }).expect(201);
      for (const dup of ['t-001', 'T001', 'T 001']) {
        const res = await staff(a, { staffNumber: dup }).expect(409);
        expect(res.body.code).toBe('STAFF_NUMBER_TAKEN');
      }
      await staff(a, { staffNumber: 'T-002' }).expect(201);
      await staff(b, { staffNumber: 'T-001' }).expect(201); // another school
      await staff(a, { firstName: 'No', lastName: 'Number' }).expect(201);
      await staff(a, { firstName: 'Also', lastName: 'None' }).expect(201); // several without a number are fine
    });

    it('stay reserved on archived records, and updates cannot take a number in use', async () => {
      const w = await world();
      const first = await makeStaff(w, { staffNumber: 'X1' });
      const second = await makeStaff(w, { staffNumber: 'X2' });
      await w.admin.client.post(`${w.base}/staff/${first.id}/status`).send({ status: 'ARCHIVED' }).expect(200);
      await staff(w, { staffNumber: 'x1' }).expect(409);
      expect((await w.admin.client.patch(`${w.base}/staff/${second.id}`).send({ staffNumber: 'X-1' }).expect(409)).body.code).toBe('STAFF_NUMBER_TAKEN');
      await w.admin.client.patch(`${w.base}/staff/${second.id}`).send({ staffNumber: 'X2' }).expect(200); // its own number is fine
      await w.admin.client.patch(`${w.base}/staff/${second.id}`).send({ staffNumber: null }).expect(200);
      await staff(w, { firstName: 'Reuse', lastName: 'Two', staffNumber: 'X2' }).expect(201);
    });

    it('are enforced by the database as well', async () => {
      const w = await world();
      await makeStaff(w, { staffNumber: 'D1' });
      await expect(
        migrator.query(`INSERT INTO staff (id, school_id, first_name, last_name, staff_number, staff_number_key, updated_at) VALUES (gen_random_uuid(), '${w.id}', 'X', 'Y', 'd-1', 'D1', now())`),
      ).rejects.toMatchObject({ code: '23505' });
    });
  });

  describe('user accounts', () => {
    it('keeps a staff member without an account, and never makes a profile from an account', async () => {
      const w = await world();
      const s = await makeStaff(w);
      expect(s).toMatchObject({ account: null });
      // The school has several users (admin, reader, ...) and none of them became staff.
      expect(await prisma.staff.count()).toBe(1);
      await fixtures.user({ email: 'newuser@example.test' });
      expect(await prisma.staff.count()).toBe(1);
    });

    it('links an existing member, shows the account, and unlinks it', async () => {
      const w = await world();
      const s = await makeStaff(w);
      const candidates = (await w.admin.client.get(`${w.base}/staff/account-candidates`).expect(200)).body as { id: string; email: string }[];
      expect(candidates.map((c) => c.id)).toContain(w.reader.user.id);

      const linked = await w.admin.client.put(`${w.base}/staff/${s.id}/account`).send({ userId: w.reader.user.id }).expect(200);
      expect(linked.body.account).toMatchObject({ userId: w.reader.user.id, email: w.reader.user.email, userStatus: 'ACTIVE' });
      expect(linked.body.account.linkedAt).toBeTruthy();
      expect(JSON.stringify(linked.body)).not.toMatch(/passwordHash|password_hash/);
      const after = (await w.admin.client.get(`${w.base}/staff/account-candidates`).expect(200)).body as { id: string }[];
      expect(after.map((c) => c.id)).not.toContain(w.reader.user.id);

      await w.admin.client.put(`${w.base}/staff/${s.id}/account`).send({ userId: w.reader.user.id }).expect(200); // idempotent
      const unlinked = await w.admin.client.delete(`${w.base}/staff/${s.id}/account`).expect(200);
      expect(unlinked.body.account).toBeNull();
      expect(await prisma.staff.count()).toBe(1);
      expect(await prisma.user.count({ where: { id: w.reader.user.id } })).toBe(1);

      const trail = await events(w.id, 'STAFF_CHANGED');
      expect(trail.map((e) => (e.metadata as { action: string }).action)).toEqual(['created', 'account_linked', 'account_unlinked']);
      expect(trail[1]).toMatchObject({ actorUserId: w.admin.user.id });
      expect(trail[1].metadata).toMatchObject({ accountUserId: w.reader.user.id });
      // Announced for notification, with the change that caused it.
      expect((await prisma.notificationEvent.findMany({ where: { type: 'staff.account_linked' } })).map((a) => (a.payload as { userId: string }).userId)).toEqual([w.reader.user.id]);
    });

    it('refuses an account twice in one school, a second account on one record, and people who are not members', async () => {
      const w = await world();
      const [one, two] = [await makeStaff(w, { firstName: 'One' }), await makeStaff(w, { firstName: 'Two' })];
      await w.admin.client.put(`${w.base}/staff/${one.id}/account`).send({ userId: w.reader.user.id }).expect(200);
      expect((await w.admin.client.put(`${w.base}/staff/${two.id}/account`).send({ userId: w.reader.user.id }).expect(409)).body.code).toBe('ACCOUNT_IN_USE');
      expect((await w.admin.client.put(`${w.base}/staff/${one.id}/account`).send({ userId: w.bare.user.id }).expect(409)).body.code).toBe('ACCOUNT_ALREADY_LINKED');

      const outsider = await fixtures.user({ email: 'outsider@example.test' });
      await w.admin.client.put(`${w.base}/staff/${two.id}/account`).send({ userId: outsider.id }).expect(400);
      await w.admin.client.put(`${w.base}/staff/${two.id}/account`).send({ userId: crypto.randomUUID() }).expect(400);
      await w.admin.client.put(`${w.base}/staff/${two.id}/account`).send({ userId: 'x' }).expect(400);

      // A person with an account in two schools may be staff in both, once in each.
      const other = await world('Other School');
      const shared = await fixtures.user({ email: 'shared@example.test' });
      await fixtures.schoolMember(shared.id, w.id, READER);
      await fixtures.schoolMember(shared.id, other.id, READER);
      const inOther = await makeStaff(other);
      await w.admin.client.put(`${w.base}/staff/${two.id}/account`).send({ userId: shared.id }).expect(200);
      await other.admin.client.put(`${other.base}/staff/${inOther.id}/account`).send({ userId: shared.id }).expect(200);
    });

    it('is enforced by the database: only a member of the same school can be linked, and only once', async () => {
      const a = await world('School A');
      const b = await world('School B');
      const s = await makeStaff(a);
      await expect(migrator.query(`UPDATE staff SET user_id = '${b.admin.user.id}' WHERE id = '${s.id}'`)).rejects.toMatchObject({ code: '23503' });
      const t = await makeStaff(a, { firstName: 'T' });
      await migrator.query(`UPDATE staff SET user_id = '${a.reader.user.id}' WHERE id = '${s.id}'`);
      await expect(migrator.query(`UPDATE staff SET user_id = '${a.reader.user.id}' WHERE id = '${t.id}'`)).rejects.toMatchObject({ code: '23505' });
    });

    it('survives the account being deactivated or the membership ending, and does not offer such accounts for new links', async () => {
      const w = await world();
      const s = await makeStaff(w);
      await w.admin.client.put(`${w.base}/staff/${s.id}/account`).send({ userId: w.reader.user.id }).expect(200);
      await prisma.user.update({ where: { id: w.reader.user.id }, data: { status: 'DEACTIVATED' } });
      const view = await w.admin.client.get(`${w.base}/staff/${s.id}`).expect(200);
      expect(view.body).toMatchObject({ status: 'ACTIVE', account: { userId: w.reader.user.id, userStatus: 'DEACTIVATED' } });
      await w.admin.client.patch(`${w.base}/staff/${s.id}`).send({ town: 'Tema' }).expect(200);

      const t = await makeStaff(w, { firstName: 'Next' });
      await w.admin.client.put(`${w.base}/staff/${t.id}/account`).send({ userId: w.bare.user.id }).expect(200);
      await prisma.user.update({ where: { id: w.bare.user.id }, data: { status: 'SUSPENDED' } });
      const u = await makeStaff(w, { firstName: 'Third' });
      await w.admin.client.delete(`${w.base}/staff/${t.id}/account`).expect(200);
      await w.admin.client.put(`${w.base}/staff/${u.id}/account`).send({ userId: w.bare.user.id }).expect(400);
      expect((await w.admin.client.get(`${w.base}/staff/account-candidates`).expect(200)).body.map((c: { id: string }) => c.id)).not.toContain(w.bare.user.id);
    });
  });

  describe('departments and designations', () => {
    it('are named by the school, unique by name, and allow a head who is added as a member', async () => {
      const w = await world();
      const head = await makeStaff(w, { firstName: 'Head', lastName: 'Teacher' });
      const science = (await w.admin.client.post(`${w.base}/staff-departments`).send({ name: 'Science', description: 'Natural sciences', headStaffId: head.id }).expect(201)).body;
      expect(science).toMatchObject({ name: 'Science', description: 'Natural sciences', status: 'ACTIVE', head: { id: head.id }, members: [{ id: head.id }] });
      for (const dup of ['science', ' SCIENCE ', 'S-cience']) {
        expect((await w.admin.client.post(`${w.base}/staff-departments`).send({ name: dup }).expect(409)).body.code).toBe('DEPARTMENT_NAME_TAKEN');
      }
      const list = (await w.admin.client.get(`${w.base}/staff-departments`).expect(200)).body;
      expect(list.departments).toMatchObject([{ name: 'Science', memberCount: 1, head: { name: 'Head Teacher' } }]);
      await w.admin.client.post(`${w.base}/staff-departments`).send({ name: 'Bad', headStaffId: crypto.randomUUID() }).expect(400);
    });

    it('allows a person in several departments, and replaces the set in one transaction', async () => {
      const w = await world();
      const s = await makeStaff(w);
      const [a, b, c] = await Promise.all(['Maths', 'Sports', 'Discipline'].map(async (name) => (await w.admin.client.post(`${w.base}/staff-departments`).send({ name }).expect(201)).body));
      await w.admin.client.post(`${w.base}/staff-departments/${a.id}/members`).send({ staffId: s.id }).expect(201);
      await w.admin.client.post(`${w.base}/staff-departments/${a.id}/members`).send({ staffId: s.id }).expect(201); // already a member: nothing changes
      await w.admin.client.post(`${w.base}/staff-departments/${b.id}/members`).send({ staffId: s.id }).expect(201);
      expect((await w.admin.client.get(`${w.base}/staff/${s.id}`).expect(200)).body.departments.map((d: { name: string }) => d.name)).toEqual(['Maths', 'Sports']);

      await w.admin.client.put(`${w.base}/staff/${s.id}/departments`).send({ departmentIds: [b.id, c.id] }).expect(200);
      expect((await w.admin.client.get(`${w.base}/staff/${s.id}`).expect(200)).body.departments.map((d: { name: string }) => d.name)).toEqual(['Discipline', 'Sports']);
      await w.admin.client.put(`${w.base}/staff/${s.id}/departments`).send({ departmentIds: [b.id, crypto.randomUUID()] }).expect(400);
      expect(await prisma.staffDepartmentMember.count({ where: { staffId: s.id } })).toBe(2);

      expect((await events(w.id, 'STAFF_DEPARTMENT_CHANGED')).filter((e) => (e.metadata as { action: string }).action === 'member_added')).toHaveLength(2);
      const set = (await events(w.id, 'STAFF_DEPARTMENT_CHANGED')).find((e) => (e.metadata as { action: string }).action === 'staff_departments_set')!;
      expect(set.metadata).toMatchObject({ added: ['Discipline'], removed: ['Maths'] });
      expect(set.actorUserId).toBe(w.admin.user.id);
    });

    it('works for both teaching and non-teaching staff, and filters the directory and reports by department', async () => {
      const w = await world();
      const dept = (await w.admin.client.post(`${w.base}/staff-departments`).send({ name: 'Administration' }).expect(201)).body;
      await makeStaff(w, { firstName: 'T', staffType: 'TEACHING', departmentIds: [dept.id] });
      const clerk = await makeStaff(w, { firstName: 'C', staffType: 'NON_TEACHING', departmentIds: [dept.id] });
      const summary = (await w.admin.client.get(`${w.base}/staff/summary`).expect(200)).body;
      expect(summary.byDepartment).toMatchObject([{ name: 'Administration', count: 2, teaching: 1, nonTeaching: 1 }]);
      expect(summary.byType).toEqual(expect.arrayContaining([{ staffType: 'TEACHING', count: 1 }, { staffType: 'NON_TEACHING', count: 1 }]));
      expect((await w.admin.client.get(`${w.base}/staff`).query({ departmentId: dept.id, type: 'NON_TEACHING' }).expect(200)).body.items.map((i: { id: string }) => i.id)).toEqual([clerk.id]);
    });

    it('refuses new members for an inactive department, deleting one with members, and heads who are not active', async () => {
      const w = await world();
      const s = await makeStaff(w);
      const d = (await w.admin.client.post(`${w.base}/staff-departments`).send({ name: 'Music' }).expect(201)).body;
      await w.admin.client.post(`${w.base}/staff-departments/${d.id}/members`).send({ staffId: s.id }).expect(201);
      expect((await w.admin.client.delete(`${w.base}/staff-departments/${d.id}`).expect(409)).body.code).toBe('DEPARTMENT_IN_USE');
      await w.admin.client.patch(`${w.base}/staff-departments/${d.id}`).send({ status: 'INACTIVE' }).expect(200);
      const t = await makeStaff(w, { firstName: 'T' });
      expect((await w.admin.client.post(`${w.base}/staff-departments/${d.id}/members`).send({ staffId: t.id }).expect(409)).body.code).toBe('DEPARTMENT_INACTIVE');
      await w.admin.client.patch(`${w.base}/staff-departments/${d.id}`).send({ status: 'ACTIVE' }).expect(200);

      await w.admin.client.post(`${w.base}/staff/${t.id}/status`).send({ status: 'INACTIVE' }).expect(200);
      await w.admin.client.patch(`${w.base}/staff-departments/${d.id}`).send({ headStaffId: t.id }).expect(400);
      await w.admin.client.post(`${w.base}/staff-departments/${d.id}/members`).send({ staffId: t.id }).expect(409);

      await w.admin.client.delete(`${w.base}/staff-departments/${d.id}/members/${s.id}`).expect(200);
      await w.admin.client.delete(`${w.base}/staff-departments/${d.id}`).expect(200);
      expect(await prisma.staff.count()).toBe(2); // the people stay
    });

    it('clears a department head who is removed from it, or who leaves, and records both', async () => {
      const w = await world();
      const h1 = await makeStaff(w, { firstName: 'H1' });
      const h2 = await makeStaff(w, { firstName: 'H2' });
      const d1 = (await w.admin.client.post(`${w.base}/staff-departments`).send({ name: 'One', headStaffId: h1.id }).expect(201)).body;
      const d2 = (await w.admin.client.post(`${w.base}/staff-departments`).send({ name: 'Two', headStaffId: h2.id }).expect(201)).body;
      await w.admin.client.delete(`${w.base}/staff-departments/${d1.id}/members/${h1.id}`).expect(200);
      expect((await w.admin.client.get(`${w.base}/staff-departments/${d1.id}`).expect(200)).body.head).toBeNull();
      await w.admin.client.post(`${w.base}/staff/${h2.id}/status`).send({ status: 'LEFT' }).expect(200);
      expect((await w.admin.client.get(`${w.base}/staff-departments/${d2.id}`).expect(200)).body.head).toBeNull();
      expect(await actions(w.id, 'STAFF_DEPARTMENT_CHANGED')).toEqual(expect.arrayContaining(['member_removed', 'head_removed']));
    });

    it('keeps designations apart from permissions and roles, refuses duplicates, and keeps used ones', async () => {
      const w = await world();
      const dsg = (await w.admin.client.post(`${w.base}/staff-designations`).send({ name: 'Bursar' }).expect(201)).body;
      expect((await w.admin.client.post(`${w.base}/staff-designations`).send({ name: 'bursar' }).expect(409)).body.code).toBe('DESIGNATION_NAME_TAKEN');
      const s = await makeStaff(w, { designationId: dsg.id });
      // Holding a designation changes nobody's access.
      expect(await prisma.schoolRoleAssignment.count({ where: { schoolId: w.id } })).toBe(3 + STAFF_PERMISSIONS.length);
      expect((await w.admin.client.delete(`${w.base}/staff-designations/${dsg.id}`).expect(409)).body.code).toBe('DESIGNATION_IN_USE');
      await w.admin.client.patch(`${w.base}/staff-designations/${dsg.id}`).send({ status: 'INACTIVE', name: 'Accounts Bursar' }).expect(200);
      expect((await w.admin.client.get(`${w.base}/staff/${s.id}`).expect(200)).body.designation.name).toBe('Accounts Bursar');
      await staff(w, { designationId: crypto.randomUUID() }).expect(400);
    });
  });

  describe('teaching assignments', () => {
    it('assigns a teacher to several subject offerings and classes, and several teachers to one offering', async () => {
      const w = await world();
      const a = await academics(w);
      const ama = await makeStaff(w, { firstName: 'Ama' });
      const kofi = await makeStaff(w, { firstName: 'Kofi' });

      const first = await assign(w, { staffId: ama.id, academicYearId: a.year.id, offeringIds: [a.mathsA, a.mathsB, a.englishA], unitIds: [a.klass.id] }).expect(201);
      expect(first.body).toHaveLength(4);
      expect(first.body.map((r: { kind: string }) => r.kind).sort()).toEqual(['subject', 'subject', 'subject', 'unit']);
      expect(first.body.find((r: { kind: string }) => r.kind === 'unit')).toMatchObject({ unitName: '1A', offeringId: null, open: true, academicYear: '2026/2027' });
      expect(first.body.find((r: { offeringId: string }) => r.offeringId === a.mathsA)).toMatchObject({ subject: { name: 'Mathematics' }, unitName: '1A', requirement: 'COMPULSORY' });

      await assign(w, { staffId: kofi.id, academicYearId: a.year.id, offeringIds: [a.mathsA] }).expect(201); // second teacher, same offering
      const byOffering = (await w.admin.client.get(`${w.base}/teaching-assignments`).query({ offeringId: a.mathsA }).expect(200)).body;
      expect(byOffering.map((r: { staffName: string }) => r.staffName).sort()).toEqual(['Ama Asante', 'Kofi Asante']);
      expect((await w.admin.client.get(`${w.base}/teaching-assignments`).query({ staffId: ama.id }).expect(200)).body).toHaveLength(4);
      expect((await w.admin.client.get(`${w.base}/teaching-assignments`).query({ unitId: a.klass.id }).expect(200)).body).toHaveLength(4); // Ama x3 (1A offerings and class) + Kofi
      expect((await w.admin.client.get(`${w.base}/teaching-assignments`).query({ subjectId: a.maths.id }).expect(200)).body).toHaveLength(3);

      const trail = await events(w.id, 'TEACHING_ASSIGNMENT_CHANGED');
      expect(trail).toHaveLength(5);
      expect(trail.every((e) => e.actorUserId === w.admin.user.id)).toBe(true);
    });

    it('lets a teacher hold an offering in the grade as well as its classes, since the structure allows it', async () => {
      const w = await world();
      const a = await academics(w);
      const t = await makeStaff(w);
      await assign(w, { staffId: t.id, academicYearId: a.year.id, offeringIds: [a.mathsGrade] }).expect(201);
      expect((await w.admin.client.get(`${w.base}/teaching-assignments`).expect(200)).body[0]).toMatchObject({ unitName: 'Grade 1', kindName: expect.stringMatching(/^Grade/) });
    });

    it('refuses invalid assignments: non-teaching or inactive staff, other years, other schools, archived or inactive targets', async () => {
      const w = await world();
      const other = await world('Other School');
      const a = await academics(w);
      const o = await academics(other);
      const teacher = await makeStaff(w);
      const clerk = await makeStaff(w, { firstName: 'Clerk', staffType: 'NON_TEACHING' });
      const ok = { staffId: teacher.id, academicYearId: a.year.id, offeringIds: [a.mathsA] };

      expect((await assign(w, { ...ok, staffId: clerk.id }).expect(409)).body.code).toBe('STAFF_NOT_TEACHING');
      await assign(w, { ...ok, staffId: crypto.randomUUID() }).expect(400);
      await assign(w, { ...ok, offeringIds: [o.mathsA] }).expect(400); // another school's offering
      await assign(w, { ...ok, offeringIds: [], unitIds: [o.klass.id] }).expect(400);
      await assign(w, { ...ok, academicYearId: o.year.id }).expect(400); // another school's year
      await assign(w, { staffId: teacher.id, academicYearId: a.year.id }).expect(400); // nothing to assign
      await assign(w, { ...ok, offeringIds: [crypto.randomUUID()] }).expect(400);
      await other.admin.client.post(`${other.base}/teaching-assignments`).send({ staffId: teacher.id, academicYearId: o.year.id, offeringIds: [o.mathsA] }).expect(400); // staff of another school

      // A class belonging to a different academic year of this school.
      const second = (await w.admin.client.post(`${w.base}/academic-years`).send({ name: '2027/2028', startDate: '2027-09-01', endDate: '2028-07-31' }).expect(201)).body;
      await assign(w, { ...ok, academicYearId: second.id }).expect(400);
      expect(JSON.stringify((await assign(w, { ...ok, academicYearId: second.id })).body)).toMatch(/another academic year/);

      // Archived class, inactive subject.
      await w.admin.client.patch(`${w.base}/structure/units/${a.klassB.id}`).send({ status: 'ARCHIVED' }).expect(200);
      await assign(w, { ...ok, offeringIds: [a.mathsB] }).expect(400);
      await w.admin.client.patch(`${w.base}/subjects/${a.english.id}`).send({ status: 'INACTIVE' }).expect(200);
      await assign(w, { ...ok, offeringIds: [a.englishA] }).expect(400);

      await w.admin.client.post(`${w.base}/staff/${teacher.id}/status`).send({ status: 'INACTIVE' }).expect(200);
      expect((await assign(w, ok).expect(409)).body.code).toBe('STAFF_NOT_ACTIVE');
      expect(await prisma.teachingAssignment.count()).toBe(0);
    });

    it('is all-or-nothing: one bad target or duplicate leaves no partial assignment', async () => {
      const w = await world();
      const a = await academics(w);
      const t = await makeStaff(w);
      await assign(w, { staffId: t.id, academicYearId: a.year.id, offeringIds: [a.mathsA] }).expect(201);
      const dup = await assign(w, { staffId: t.id, academicYearId: a.year.id, offeringIds: [a.englishA, a.mathsA] }).expect(409);
      expect(dup.body.code).toBe('ASSIGNMENT_EXISTS');
      await assign(w, { staffId: t.id, academicYearId: a.year.id, offeringIds: [a.englishA, crypto.randomUUID()] }).expect(400);
      expect(await prisma.teachingAssignment.count()).toBe(1);
      expect(await events(w.id, 'TEACHING_ASSIGNMENT_CHANGED')).toHaveLength(1);
    });

    it('updates and ends assignments without destroying them, and allows a fresh assignment afterwards', async () => {
      const w = await world();
      const a = await academics(w);
      const t = await makeStaff(w);
      const [row] = (await assign(w, { staffId: t.id, academicYearId: a.year.id, offeringIds: [a.mathsA], startedOn: '2026-09-01', note: 'Cover' }).expect(201)).body;
      const edited = await w.admin.client.patch(`${w.base}/teaching-assignments/${row.id}`).send({ note: 'Permanent', startedOn: '2026-09-07', expectedUpdatedAt: row.updatedAt }).expect(200);
      expect(edited.body).toMatchObject({ note: 'Permanent', startedOn: '2026-09-07' });
      await w.admin.client.patch(`${w.base}/teaching-assignments/${row.id}`).send({ note: 'xx', expectedUpdatedAt: row.updatedAt }).expect(409);

      await w.admin.client.post(`${w.base}/teaching-assignments/${row.id}/end`).send({ endedOn: '2026-09-01' }).expect(400); // before it started
      const ended = await w.admin.client.post(`${w.base}/teaching-assignments/${row.id}/end`).send({ endedOn: '2026-12-15' }).expect(200);
      expect(ended.body).toMatchObject({ open: false, endedOn: '2026-12-15' });
      expect((await w.admin.client.post(`${w.base}/teaching-assignments/${row.id}/end`).send({}).expect(409)).body.code).toBe('ASSIGNMENT_ENDED');
      expect((await w.admin.client.patch(`${w.base}/teaching-assignments/${row.id}`).send({ note: 'No' }).expect(409)).body.code).toBe('ASSIGNMENT_ENDED');

      // The row stays; the default list shows only open ones, and a fresh assignment is allowed.
      expect(await prisma.teachingAssignment.count()).toBe(1);
      expect((await w.admin.client.get(`${w.base}/teaching-assignments`).expect(200)).body).toEqual([]);
      expect((await w.admin.client.get(`${w.base}/teaching-assignments`).query({ state: 'ended' }).expect(200)).body).toHaveLength(1);
      await assign(w, { staffId: t.id, academicYearId: a.year.id, offeringIds: [a.mathsA] }).expect(201);
      expect((await w.admin.client.get(`${w.base}/teaching-assignments`).query({ state: 'all', staffId: t.id }).expect(200)).body).toHaveLength(2);
      expect(await actions(w.id, 'TEACHING_ASSIGNMENT_CHANGED')).toEqual(['assigned', 'updated', 'ended', 'assigned']);
    });

    it('keeps each year\'s assignments as history, and freezes a completed year', async () => {
      const w = await world();
      const a = await academics(w);
      const t = await makeStaff(w);
      const [row] = (await assign(w, { staffId: t.id, academicYearId: a.year.id, offeringIds: [a.mathsA] }).expect(201)).body;
      await w.admin.client.post(`${w.base}/academic-years/${a.year.id}/complete`).send({}).expect(200);

      expect((await assign(w, { staffId: t.id, academicYearId: a.year.id, offeringIds: [a.englishA] }).expect(409)).body.code).toBe('ACADEMIC_YEAR_LOCKED');
      expect((await w.admin.client.patch(`${w.base}/teaching-assignments/${row.id}`).send({ note: 'late' }).expect(409)).body.code).toBe('ACADEMIC_YEAR_LOCKED');

      // The new year starts afresh; last year can still be reviewed.
      const next = (await w.admin.client.post(`${w.base}/academic-years`).send({ name: '2027/2028', startDate: '2027-09-01', endDate: '2028-07-31' }).expect(201)).body;
      await w.admin.client.post(`${w.base}/academic-years/${next.id}/activate`).send({}).expect(200);
      const view = (await w.admin.client.get(`${w.base}/teaching-view`).query({ academicYearId: a.year.id, state: 'all' }).expect(200)).body;
      expect(view.year).toMatchObject({ name: '2026/2027', status: 'COMPLETED' });
      const classA = view.units.find((u: { name: string }) => u.name === '1A');
      expect(classA.offerings.find((o: { subject: { name: string } }) => o.subject.name === 'Mathematics').teachers).toMatchObject([{ name: 'Kwame Asante', open: true }]);
      const nextView = (await w.admin.client.get(`${w.base}/teaching-view`).query({ academicYearId: next.id }).expect(200)).body;
      expect(JSON.stringify(nextView.units)).not.toContain('Kwame');
      expect((await w.admin.client.get(`${w.base}/teaching-assignments`).query({ academicYearId: a.year.id }).expect(200)).body).toHaveLength(1);
      expect((await w.admin.client.get(`${w.base}/teaching-assignments`).query({ academicYearId: next.id }).expect(200)).body).toEqual([]);
    });

    it('shows who teaches each class and subject, from both directions', async () => {
      const w = await world();
      const a = await academics(w);
      const [ama, kofi] = [await makeStaff(w, { firstName: 'Ama' }), await makeStaff(w, { firstName: 'Kofi' })];
      await assign(w, { staffId: ama.id, academicYearId: a.year.id, offeringIds: [a.mathsA, a.mathsB], unitIds: [a.klass.id] }).expect(201);
      await assign(w, { staffId: kofi.id, academicYearId: a.year.id, offeringIds: [a.mathsA] }).expect(201);

      const view = (await w.admin.client.get(`${w.base}/teaching-view`).query({ academicYearId: a.year.id }).expect(200)).body;
      const unit = (name: string) => view.units.find((u: { name: string }) => u.name === name);
      expect(unit('1A').classTeachers.map((t: { name: string }) => t.name)).toEqual(['Ama Asante']);
      const maths1A = unit('1A').offerings.find((o: { subject: { name: string } }) => o.subject.name === 'Mathematics');
      expect(maths1A.teachers.map((t: { name: string }) => t.name).sort()).toEqual(['Ama Asante', 'Kofi Asante']);
      expect(unit('1A').offerings.find((o: { subject: { name: string } }) => o.subject.name === 'English').teachers).toEqual([]);
      expect(unit('1B').classTeachers).toEqual([]);

      const maths = view.subjects.find((s: { name: string }) => s.name === 'Mathematics');
      expect(maths.offerings.map((o: { unitName: string }) => o.unitName).sort()).toEqual(['1A', '1B', 'Grade 1']);
      expect(maths.offerings.find((o: { unitName: string }) => o.unitName === '1B').teachers).toMatchObject([{ name: 'Ama Asante' }]);
    });

    it('asks for assignments to end when someone leaves, and ends them together with the change', async () => {
      const w = await world();
      const a = await academics(w);
      const t = await makeStaff(w);
      await assign(w, { staffId: t.id, academicYearId: a.year.id, offeringIds: [a.mathsA, a.mathsB], unitIds: [a.klass.id] }).expect(201);
      const refused = await w.admin.client.post(`${w.base}/staff/${t.id}/status`).send({ status: 'LEFT' }).expect(409);
      expect(refused.body).toMatchObject({ code: 'STAFF_HAS_ASSIGNMENTS', open: 3 });
      expect((await prisma.staff.findUniqueOrThrow({ where: { id: t.id } })).status).toBe('ACTIVE');
      await w.admin.client.patch(`${w.base}/staff/${t.id}`).send({ staffType: 'NON_TEACHING' }).expect(409);

      await w.admin.client.post(`${w.base}/staff/${t.id}/status`).send({ status: 'ARCHIVED', endAssignments: true }).expect(200);
      expect(await prisma.teachingAssignment.count({ where: { staffId: t.id, endedOn: null } })).toBe(0);
      expect(await prisma.teachingAssignment.count({ where: { staffId: t.id } })).toBe(3); // history kept
      expect(await actions(w.id, 'TEACHING_ASSIGNMENT_CHANGED')).toContain('ended_with_staff_status');
    });

    it('protects what assignments refer to: offerings, units and years in use are kept', async () => {
      const w = await world();
      const a = await academics(w);
      const t = await makeStaff(w);
      await assign(w, { staffId: t.id, academicYearId: a.year.id, offeringIds: [a.mathsGrade] }).expect(201);
      expect((await w.admin.client.delete(`${w.base}/subject-offerings/${a.mathsGrade}`).expect(409)).body.code).toBe('OFFERING_IN_USE');
      const t2 = await makeStaff(w, { firstName: 'Two' });
      await assign(w, { staffId: t2.id, academicYearId: a.year.id, unitIds: [a.klassB.id] }).expect(201);
      await prisma.subjectOffering.deleteMany({ where: { unitId: a.klassB.id } });
      expect((await w.admin.client.delete(`${w.base}/structure/units/${a.klassB.id}`).expect(409)).body.code).toBe('UNIT_IN_USE');
      expect(await prisma.teachingAssignment.count()).toBe(2);
    });

    it('is enforced by the database: an offering must belong to the unit, school and year it is assigned under', async () => {
      const a = await world('School A');
      const b = await world('School B');
      const x = await academics(a);
      const y = await academics(b);
      const t = await makeStaff(a);
      const insert = (school: string, offering: string | null, unit: string, year: string, staffId = t.id) =>
        migrator.query(`INSERT INTO teaching_assignments (id, school_id, staff_id, academic_year_id, unit_id, offering_id, started_on, updated_at)
          VALUES (gen_random_uuid(), '${school}', '${staffId}', '${year}', '${unit}', ${offering ? `'${offering}'` : 'NULL'}, '2026-09-01', now())`);
      await expect(insert(a.id, x.mathsA, x.klassB.id, x.year.id)).rejects.toMatchObject({ code: '23503' }); // offering is for another unit
      await expect(insert(a.id, y.mathsA, y.klass.id, x.year.id)).rejects.toMatchObject({ code: '23503' }); // another school's offering
      await expect(insert(a.id, null, y.klass.id, x.year.id)).rejects.toMatchObject({ code: '23503' }); // another school's unit
      await expect(insert(a.id, null, x.klass.id, y.year.id)).rejects.toMatchObject({ code: '23503' }); // another school's year
      await expect(insert(b.id, null, y.klass.id, y.year.id)).rejects.toMatchObject({ code: '23503' }); // staff of another school
      await insert(a.id, x.mathsA, x.klass.id, x.year.id);
      await expect(insert(a.id, x.mathsA, x.klass.id, x.year.id)).rejects.toMatchObject({ code: '23505' }); // already open
      await expect(
        migrator.query(`UPDATE teaching_assignments SET ended_on = '2020-01-01' WHERE school_id = '${a.id}'`),
      ).rejects.toMatchObject({ code: '23514' }); // ends before it started
    });
  });

  describe('staff documents', () => {
    it('stores a document privately, lists it, serves it verified, and keeps expiry and category', async () => {
      const w = await world();
      const s = await makeStaff(w);
      const send = await uploader(w);
      const created = await send(s.id, { category: 'Certificate', title: 'Teaching licence', issuedOn: '2023-01-01', expiresOn: '2020-01-01' }).expect(400);
      expect(JSON.stringify(created.body)).toContain('expiresOn');
      const ok = await send(s.id, { category: 'Certificate', title: 'Teaching licence', issuedOn: '2023-01-01', expiresOn: '2030-01-01' }).expect(201);
      expect(ok.body).toMatchObject({ category: 'Certificate', title: 'Teaching licence', fileName: 'bed.pdf', contentType: 'application/pdf', sizeBytes: PDF.length, issuedOn: '2023-01-01', expiresOn: '2030-01-01', expired: false });
      expect(JSON.stringify(ok.body)).not.toMatch(/schools\/|storageKey|sha256/);

      const row = await prisma.staffDocument.findUniqueOrThrow({ where: { id: ok.body.id } });
      expect(row.storageKey).toMatch(new RegExp(`^schools/${w.id}/staff/${s.id}/documents/`));
      expect(row.uploadedByUserId).toBe(w.admin.user.id);
      expect((await w.admin.client.get(`${w.base}/staff/${s.id}/documents`).expect(200)).body).toHaveLength(1);
      const file = await w.admin.client.get(`${w.base}/staff/${s.id}/documents/${ok.body.id}/content`).expect(200);
      expect(file.headers['content-disposition']).toContain('attachment');
      expect(Buffer.from(file.body as Buffer).equals(PDF)).toBe(true);
      expect((await w.admin.client.get(`${w.base}/staff/${s.id}`).expect(200)).body.documentCount).toBe(1);

      const expired = await send(s.id, { title: 'Old ID', category: 'Identification', expiresOn: '2020-01-01' }).expect(201);
      expect(expired.body.expired).toBe(true);
      expect((await w.admin.client.get(`${w.base}/staff/summary`).expect(200)).body.documentsExpiringSoon).toBe(1);
    });

    it('refuses files that are not PDFs or images, empty, oversized or mislabelled, and unknown staff', async () => {
      const w = await world();
      const s = await makeStaff(w);
      const send = await uploader(w);
      await send(s.id, {}, Buffer.from('<html>'), 'text/html').expect(415);
      await send(s.id, {}, Buffer.from('not a pdf at all'), 'application/pdf').expect(415);
      await send(s.id, {}, Buffer.alloc(0), 'application/pdf').expect(400);
      await send(s.id, {}, Buffer.concat([PDF, Buffer.alloc(5 * 1024 * 1024)]), 'application/pdf').expect(413);
      await send(s.id, { title: 'x' }).expect(400);
      await send(crypto.randomUUID()).expect(404);
      expect(await prisma.staffDocument.count()).toBe(0);
    });

    it('removes softly: the record and object stay, but the file is no longer offered', async () => {
      const w = await world();
      const s = await makeStaff(w);
      const send = await uploader(w);
      const doc = (await send(s.id).expect(201)).body;
      const { storageKey } = await prisma.staffDocument.findUniqueOrThrow({ where: { id: doc.id } });
      await w.admin.client.delete(`${w.base}/staff/${s.id}/documents/${doc.id}`).expect(200);

      const row = await prisma.staffDocument.findUniqueOrThrow({ where: { id: doc.id } });
      expect(row.removedAt).not.toBeNull();
      expect(row.removedByUserId).toBe(w.admin.user.id);
      await expect(app.get(DocumentStorage).get(storageKey)).resolves.toBeInstanceOf(Buffer);
      expect((await w.admin.client.get(`${w.base}/staff/${s.id}/documents`).expect(200)).body).toEqual([]);
      expect((await w.admin.client.get(`${w.base}/staff/${s.id}/documents`).query({ includeRemoved: true }).expect(200)).body).toHaveLength(1);
      await w.admin.client.get(`${w.base}/staff/${s.id}/documents/${doc.id}/content`).expect(404);
      await w.admin.client.delete(`${w.base}/staff/${s.id}/documents/${doc.id}`).expect(404);
      await w.admin.client.patch(`${w.base}/staff/${s.id}/documents/${doc.id}`).send({ title: 'Back' }).expect(409);
      expect((await w.admin.client.get(`${w.base}/staff/${s.id}`).expect(200)).body.documentCount).toBe(0);
      expect((await w.admin.client.delete(`${w.base}/staff/${s.id}`).expect(409)).body.code).toBe('STAFF_IN_USE');
      expect(await actions(w.id, 'STAFF_DOCUMENT_CHANGED')).toEqual(['uploaded', 'removed']);
    });

    it('edits metadata, with audit, and never records file contents or storage locations', async () => {
      const w = await world();
      const s = await makeStaff(w);
      const doc = (await (await uploader(w))(s.id).expect(201)).body;
      const edited = await w.admin.client.patch(`${w.base}/staff/${s.id}/documents/${doc.id}`).send({ title: 'Degree', expiresOn: '2031-05-05' }).expect(200);
      expect(edited.body).toMatchObject({ title: 'Degree', expiresOn: '2031-05-05' });
      await w.admin.client.patch(`${w.base}/staff/${s.id}/documents/${doc.id}`).send({ issuedOn: '2032-01-01' }).expect(400);
      const all = await prisma.auditEvent.findMany({ where: { schoolId: w.id } });
      expect(JSON.stringify(all)).not.toMatch(/schools\/.*documents|storageKey/);
      const updated = (await events(w.id, 'STAFF_DOCUMENT_CHANGED')).at(-1)!;
      expect(updated.metadata).toMatchObject({ action: 'updated', changes: { title: { from: 'B.Ed certificate', to: 'Degree' } } });
    });

    it('refuses to serve a file that was altered or lost, and reports storage being down', async () => {
      const w = await world();
      const s = await makeStaff(w);
      const send = await uploader(w);
      const doc = (await send(s.id).expect(201)).body;
      const { storageKey } = await prisma.staffDocument.findUniqueOrThrow({ where: { id: doc.id } });
      const storage = app.get(DocumentStorage);
      await storage.put(storageKey, Buffer.concat([PDF, Buffer.from('tampered')]), { contentType: 'application/pdf' });
      expect((await w.admin.client.get(`${w.base}/staff/${s.id}/documents/${doc.id}/content`).expect(409)).body.code).toBe('DOCUMENT_CONTENT_CORRUPT');
      await storage.delete(storageKey);
      await w.admin.client.get(`${w.base}/staff/${s.id}/documents/${doc.id}/content`).expect(404);

      vi.spyOn(storage, 'put').mockRejectedValueOnce(new StorageUnavailableError('put', new Error('down')));
      expect((await send(s.id).expect(503)).body.code).toBe('STORAGE_UNAVAILABLE');
      expect(await prisma.staffDocument.count()).toBe(1);
    });

    it('limits who can see or change documents, separately from the profile', async () => {
      const w = await world();
      const s = await makeStaff(w);
      const doc = (await (await uploader(w))(s.id).expect(201)).body;
      const readerDocs = w.narrow['school.staff.documents.read'].client;
      await readerDocs.get(`${w.base}/staff/${s.id}/documents`).expect(200);
      await readerDocs.get(`${w.base}/staff/${s.id}/documents/${doc.id}/content`).expect(200);
      await readerDocs.delete(`${w.base}/staff/${s.id}/documents/${doc.id}`).expect(403);
      await readerDocs.get(`${w.base}/staff/${s.id}`).expect(403); // the profile is a separate permission
      for (const client of [w.reader.client, w.bare.client, w.narrow['school.staff.manage'].client, w.narrow['school.staff.read'].client]) {
        await client.get(`${w.base}/staff/${s.id}/documents`).expect(403);
        await client.get(`${w.base}/staff/${s.id}/documents/${doc.id}/content`).expect(403);
        await client.patch(`${w.base}/staff/${s.id}/documents/${doc.id}`).send({ title: 'No' }).expect(403);
      }
      await as(app).get(`${w.base}/staff/${s.id}/documents`).expect(401);
      const manager = await uploader(w, 'admin', w.narrow['school.staff.documents.manage'].user.email);
      await manager(s.id, { title: 'Manager upload' }).expect(201);
      await (await uploader(w, 'reader'))(s.id).expect(403);
      await (await uploader(w, 'bare'))(s.id).expect(403);
      expect(await prisma.staffDocument.count()).toBe(2);
    });

    it('removes a newly stored object again when the upload cannot be recorded', async () => {
      const w = await world();
      const s = await makeStaff(w);
      const send = await uploader(w);
      const storage = app.get(DocumentStorage);
      const put = vi.spyOn(storage, 'put');
      vi.spyOn(app.get(AuditService), 'record').mockRejectedValueOnce(new Error('audit store unavailable'));
      await send(s.id).expect(500);
      vi.restoreAllMocks();
      const key = put.mock.calls[0]?.[0] as string;
      await expect(storage.get(key)).rejects.toBeInstanceOf(StorageObjectNotFoundError);
      expect(await prisma.staffDocument.count()).toBe(0);
    });

    it('holds a photograph the same way: private, verified, replaced cleanly, removed', async () => {
      const w = await world();
      const s = await makeStaff(w);
      const put = (bytes: Buffer, type = 'image/png') => w.admin.client.put(`${w.base}/staff/${s.id}/photo`).set('Content-Type', type).send(bytes);
      const added = await put(PNG).expect(200);
      expect(added.body.photo).toMatchObject({ contentType: 'image/png', sizeBytes: PNG.length });
      expect(JSON.stringify(added.body)).not.toContain('schools/');
      const first = await prisma.staff.findUniqueOrThrow({ where: { id: s.id } });
      expect(first.photoStorageKey).toMatch(new RegExp(`^schools/${w.id}/staff/${s.id}/photo/`));
      const served = await w.reader.client.get(`${w.base}/staff/${s.id}/photo`).expect(200);
      expect(Buffer.from(served.body as Buffer).equals(PNG)).toBe(true);
      await w.bare.client.get(`${w.base}/staff/${s.id}/photo`).expect(403);

      const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40, 2)]);
      await put(jpeg, 'image/jpeg').expect(200);
      await expect(app.get(DocumentStorage).get(first.photoStorageKey!)).rejects.toBeInstanceOf(StorageObjectNotFoundError);
      await put(Buffer.from('<svg/>')).expect(415);
      await put(PDF, 'application/pdf').expect(415);
      await put(Buffer.concat([PNG, Buffer.alloc(1024 * 1024)])).expect(413);
      await w.reader.client.put(`${w.base}/staff/${s.id}/photo`).set('Content-Type', 'image/png').send(PNG).expect(403);
      await w.admin.client.delete(`${w.base}/staff/${s.id}/photo`).expect(200);
      await w.admin.client.get(`${w.base}/staff/${s.id}/photo`).expect(404);
      expect(await actions(w.id, 'STAFF_CHANGED')).toEqual(['created', 'photo_added', 'photo_replaced', 'photo_removed']);
    });
  });

  describe('permissions', () => {
    it('denies every staff route to members without the matching permission, and to anyone not signed in', async () => {
      const w = await world();
      const s = await makeStaff(w);
      const a = await academics(w);
      const t = (await assign(w, { staffId: s.id, academicYearId: a.year.id, offeringIds: [a.mathsA] }).expect(201)).body[0];
      const dept = (await w.admin.client.post(`${w.base}/staff-departments`).send({ name: 'Dept' }).expect(201)).body;
      const desig = (await w.admin.client.post(`${w.base}/staff-designations`).send({ name: 'Dd' }).expect(201)).body;
      const b = w.base;
      const id = crypto.randomUUID();
      type Call = [string, (c: Client) => request.Test, string];
      const calls: Call[] = [
        ['school.staff.read', (c) => c.get(`${b}/staff`), 'list'],
        ['school.staff.read', (c) => c.get(`${b}/staff/${s.id}`), 'get'],
        ['school.staff.read', (c) => c.get(`${b}/staff-departments`), 'departments'],
        ['school.staff.read', (c) => c.get(`${b}/staff-departments/${dept.id}`), 'department'],
        ['school.staff.manage', (c) => c.post(`${b}/staff`).send({ firstName: 'N', lastName: 'M' }), 'create'],
        ['school.staff.manage', (c) => c.patch(`${b}/staff/${s.id}`).send({ town: 'X' }), 'update'],
        ['school.staff.manage', (c) => c.post(`${b}/staff/${s.id}/status`).send({ status: 'INACTIVE' }), 'status'],
        ['school.staff.manage', (c) => c.delete(`${b}/staff/${id}`), 'delete'],
        ['school.staff.manage', (c) => c.put(`${b}/staff/${s.id}/photo`).set('Content-Type', 'image/png').send(PNG), 'photo'],
        ['school.staff.accounts.manage', (c) => c.get(`${b}/staff/account-candidates`), 'candidates'],
        ['school.staff.accounts.manage', (c) => c.put(`${b}/staff/${s.id}/account`).send({ userId: id }), 'link'],
        ['school.staff.accounts.manage', (c) => c.delete(`${b}/staff/${s.id}/account`), 'unlink'],
        ['school.staff.departments.manage', (c) => c.post(`${b}/staff-departments`).send({ name: 'Zed' }), 'create department'],
        ['school.staff.departments.manage', (c) => c.patch(`${b}/staff-departments/${dept.id}`).send({ description: 'x' }), 'update department'],
        ['school.staff.departments.manage', (c) => c.delete(`${b}/staff-departments/${id}`), 'delete department'],
        ['school.staff.departments.manage', (c) => c.post(`${b}/staff-departments/${dept.id}/members`).send({ staffId: s.id }), 'add member'],
        ['school.staff.departments.manage', (c) => c.delete(`${b}/staff-departments/${dept.id}/members/${s.id}`), 'remove member'],
        ['school.staff.departments.manage', (c) => c.put(`${b}/staff/${s.id}/departments`).send({ departmentIds: [] }), 'set departments'],
        ['school.staff.departments.manage', (c) => c.post(`${b}/staff-designations`).send({ name: 'Zz' }), 'create designation'],
        ['school.staff.departments.manage', (c) => c.patch(`${b}/staff-designations/${desig.id}`).send({ name: 'Yy' }), 'update designation'],
        ['school.staff.departments.manage', (c) => c.delete(`${b}/staff-designations/${id}`), 'delete designation'],
        ['school.staff.reports.read', (c) => c.get(`${b}/staff/summary`), 'summary'],
        ['school.staff.reports.read', (c) => c.get(`${b}/staff/history`), 'history'],
        ['school.staff.reports.read', (c) => c.get(`${b}/staff/export`), 'export'],
        ['school.staff.documents.read', (c) => c.get(`${b}/staff/${s.id}/documents`), 'documents'],
        ['school.teaching.read', (c) => c.get(`${b}/teaching-assignments`), 'assignments'],
        ['school.teaching.read', (c) => c.get(`${b}/teaching-view`).query({ academicYearId: a.year.id }), 'teaching view'],
        ['school.teaching.manage', (c) => c.post(`${b}/teaching-assignments`).send({ staffId: s.id, academicYearId: a.year.id, offeringIds: [a.englishA] }), 'assign'],
        ['school.teaching.manage', (c) => c.patch(`${b}/teaching-assignments/${t.id}`).send({ note: 'n' }), 'update assignment'],
        ['school.teaching.manage', (c) => c.post(`${b}/teaching-assignments/${t.id}/end`).send({}), 'end assignment'],
      ];
      const holders = new Map(Object.entries(w.narrow));
      for (const [permission, call, label] of calls) {
        await call(as(app)).expect(401);
        await call(w.bare.client).expect(403);
        // Every other staff permission is not enough.
        for (const [key, who] of holders) if (key !== permission) {
          const status = (await call(who.client)).status;
          expect(status, `${label} with ${key}`).toBe(403);
        }
        // The matching permission is.
        const status = (await call(holders.get(permission)!.client)).status;
        expect(status, `${label} with ${permission}`).not.toBe(403);
        expect(status, `${label} with ${permission}`).not.toBe(401);
      }
    });

    it('lets the administrator role do everything and a read-only member only look', async () => {
      const w = await world();
      const s = await makeStaff(w);
      await w.reader.client.get(`${w.base}/staff`).expect(200);
      await w.reader.client.get(`${w.base}/staff/${s.id}`).expect(200);
      await w.reader.client.get(`${w.base}/teaching-assignments`).expect(200);
      await w.reader.client.post(`${w.base}/staff`).send({ firstName: 'X', lastName: 'Y' }).expect(403);
      await w.reader.client.patch(`${w.base}/staff/${s.id}`).send({ town: 'X' }).expect(403);
      await w.reader.client.get(`${w.base}/staff/summary`).expect(403);
      await w.reader.client.get(`${w.base}/staff/export`).expect(403);
      expect(await prisma.staff.count()).toBe(1);
    });

    it('is a school permission: platform roles grant nothing inside a school', async () => {
      const w = await world();
      const s = await makeStaff(w);
      const platform = await fixtures.user({ email: 'platform@example.test' });
      await fixtures.platformRole(platform.id, permissionCatalog.list('PLATFORM').map((p) => p.key));
      const client = as(app, await login(app, platform.email));
      await client.get(`${w.base}/staff`).expect(404);
      await client.get(`${w.base}/staff/${s.id}`).expect(404);
      await client.post(`${w.base}/staff`).send({ firstName: 'X', lastName: 'Y' }).expect(404);
    });

    it('registers every staff permission in the catalogue for the school scope, and gives them to the administrator role of new schools', async () => {
      expect(STAFF_PERMISSIONS.length).toBe(9);
      for (const key of STAFF_PERMISSIONS) expect(permissionCatalog.get(key)?.scope).toBe('SCHOOL');
      const school = await fixtures.school('New School');
      const roles = await import('../src/schools/school-roles.service.js');
      const service = new roles.SchoolRolesService();
      await prisma.$transaction((tx) => service.ensureAdministratorRole(tx, school.id));
      const granted = (await prisma.schoolRolePermission.findMany({ where: { schoolId: school.id } })).map((p) => p.permission);
      for (const key of STAFF_PERMISSIONS) expect(granted).toContain(key);
    });
  });

  describe('tenant isolation', () => {
    it('keeps every school\'s staff out of reach of every other school, by path and by id', async () => {
      const a = await world('School A');
      const b = await world('School B');
      const x = await academics(a);
      const s = await makeStaff(a, { staffNumber: 'A1' });
      const dept = (await a.admin.client.post(`${a.base}/staff-departments`).send({ name: 'Sci' }).expect(201)).body;
      const desig = (await a.admin.client.post(`${a.base}/staff-designations`).send({ name: 'Head' }).expect(201)).body;
      const row = (await assign(a, { staffId: s.id, academicYearId: x.year.id, offeringIds: [x.mathsA] }).expect(201)).body[0];
      const doc = (await (await uploader(a))(s.id).expect(201)).body;
      await a.admin.client.put(`${a.base}/staff/${s.id}/photo`).set('Content-Type', 'image/png').send(PNG).expect(200);

      for (const path of ['staff', 'staff-departments', `staff/${s.id}`, `staff/${s.id}/photo`, `staff/${s.id}/documents`, 'teaching-assignments', 'staff/summary', 'staff/history', 'staff/export', 'staff/account-candidates']) {
        await b.admin.client.get(`${a.base}/${path}`).expect(404);
      }
      await b.admin.client.post(`${a.base}/staff`).send({ firstName: 'X', lastName: 'Y' }).expect(404);

      // A's records are not visible or changeable through B's own school.
      await b.admin.client.get(`${b.base}/staff/${s.id}`).expect(404);
      await b.admin.client.patch(`${b.base}/staff/${s.id}`).send({ firstName: 'Hijack' }).expect(404);
      await b.admin.client.post(`${b.base}/staff/${s.id}/status`).send({ status: 'ARCHIVED' }).expect(404);
      await b.admin.client.delete(`${b.base}/staff/${s.id}`).expect(404);
      await b.admin.client.get(`${b.base}/staff/${s.id}/photo`).expect(404);
      await b.admin.client.put(`${b.base}/staff/${s.id}/account`).send({ userId: a.reader.user.id }).expect(404);
      await b.admin.client.put(`${b.base}/staff/${s.id}/departments`).send({ departmentIds: [] }).expect(404);
      await b.admin.client.get(`${b.base}/staff/${s.id}/documents`).expect(404);
      await b.admin.client.get(`${b.base}/staff/${s.id}/documents/${doc.id}/content`).expect(404);
      await b.admin.client.delete(`${b.base}/staff/${s.id}/documents/${doc.id}`).expect(404);
      await b.admin.client.get(`${b.base}/staff-departments/${dept.id}`).expect(404);
      await b.admin.client.patch(`${b.base}/staff-departments/${dept.id}`).send({ name: 'Hijack' }).expect(404);
      await b.admin.client.delete(`${b.base}/staff-departments/${dept.id}`).expect(404);
      await b.admin.client.patch(`${b.base}/staff-designations/${desig.id}`).send({ name: 'Hijack' }).expect(404);
      await b.admin.client.delete(`${b.base}/staff-designations/${desig.id}`).expect(404);
      await b.admin.client.patch(`${b.base}/teaching-assignments/${row.id}`).send({ note: 'Hijack' }).expect(404);
      await b.admin.client.post(`${b.base}/teaching-assignments/${row.id}/end`).send({}).expect(404);
      await b.admin.client.get(`${b.base}/teaching-view`).query({ academicYearId: x.year.id }).expect(404);

      // And cannot build on them.
      await b.admin.client.post(`${b.base}/staff`).send({ firstName: 'N', lastName: 'M', designationId: desig.id }).expect(400);
      await b.admin.client.post(`${b.base}/staff`).send({ firstName: 'N', lastName: 'M', departmentIds: [dept.id] }).expect(400);
      await b.admin.client.post(`${b.base}/staff-departments`).send({ name: 'Mine', headStaffId: s.id }).expect(400);
      await b.admin.client.post(`${b.base}/staff-departments/${dept.id}/members`).send({ staffId: s.id }).expect(404);
      const mine = await makeStaff(b, { firstName: 'Mine' });
      await b.admin.client.put(`${b.base}/staff/${mine.id}/account`).send({ userId: a.reader.user.id }).expect(400); // a user who is not B's member

      expect((await prisma.staff.findUniqueOrThrow({ where: { id: s.id } })).firstName).toBe('Kwame');
      expect(await prisma.staff.count({ where: { schoolId: b.id } })).toBe(1);
      expect((await b.admin.client.get(`${b.base}/staff`).expect(200)).body.items.map((i: { id: string }) => i.id)).not.toContain(s.id);
      expect((await b.admin.client.get(`${b.base}/staff/history`).expect(200)).body.events.every((e: { metadata: { staffId?: string } }) => e.metadata.staffId !== s.id)).toBe(true);
    });

    it('is enforced by the database too: a row cannot refer to another school\'s row', async () => {
      const a = await world('School A');
      const b = await world('School B');
      const s = await makeStaff(a);
      const bs = await makeStaff(b);
      const dept = (await b.admin.client.post(`${b.base}/staff-departments`).send({ name: 'Dept' }).expect(201)).body;
      const desig = (await b.admin.client.post(`${b.base}/staff-designations`).send({ name: 'Desig' }).expect(201)).body;
      const attempts = [
        `INSERT INTO staff_department_members (school_id, department_id, staff_id) VALUES ('${a.id}', '${dept.id}', '${s.id}')`,
        `INSERT INTO staff_department_members (school_id, department_id, staff_id) VALUES ('${a.id}', '${dept.id}', '${bs.id}')`,
        `UPDATE staff SET designation_id = '${desig.id}' WHERE id = '${s.id}'`,
        `UPDATE staff_departments SET head_staff_id = '${s.id}' WHERE id = '${dept.id}'`,
        `INSERT INTO staff_documents (id, school_id, staff_id, category, title, file_name, content_type, size_bytes, sha256, storage_key, updated_at)
           VALUES (gen_random_uuid(), '${b.id}', '${s.id}', 'c', 't', 'f', 'application/pdf', 1, 'x', 'k', now())`,
      ];
      for (const sql of attempts) await expect(migrator.query(sql), sql).rejects.toMatchObject({ code: '23503' });
    });
  });

  describe('audit', () => {
    it('attributes every kind of change to the person who made it, and keeps them per school', async () => {
      const a = await world('A');
      const b = await world('B');
      const x = await academics(a);
      const s = await makeStaff(a);
      const dept = (await a.admin.client.post(`${a.base}/staff-departments`).send({ name: 'Maths' }).expect(201)).body;
      await a.narrow['school.staff.departments.manage'].client.post(`${a.base}/staff-departments/${dept.id}/members`).send({ staffId: s.id }).expect(201);
      await a.narrow['school.staff.manage'].client.patch(`${a.base}/staff/${s.id}`).send({ town: 'Tema' }).expect(200);
      await a.narrow['school.staff.accounts.manage'].client.put(`${a.base}/staff/${s.id}/account`).send({ userId: a.reader.user.id }).expect(200);
      const [row] = (await a.narrow['school.teaching.manage'].client.post(`${a.base}/teaching-assignments`).send({ staffId: s.id, academicYearId: x.year.id, offeringIds: [x.mathsA] }).expect(201)).body;
      await a.narrow['school.teaching.manage'].client.post(`${a.base}/teaching-assignments/${row.id}/end`).send({}).expect(200);
      await (await uploader(a, 'admin', a.narrow['school.staff.documents.manage'].user.email))(s.id).expect(201);
      await makeStaff(b, { firstName: 'Other' });

      const history = (await a.admin.client.get(`${a.base}/staff/history`).expect(200)).body.events as { type: string; actor: { id: string }; metadata: { action: string } }[];
      const find = (type: string, action: string) => history.find((e) => e.type === type && e.metadata.action === action);
      expect(find('STAFF_CHANGED', 'created')?.actor.id).toBe(a.admin.user.id);
      expect(find('STAFF_DEPARTMENT_CHANGED', 'department_created')?.actor.id).toBe(a.admin.user.id);
      expect(find('STAFF_DEPARTMENT_CHANGED', 'member_added')?.actor.id).toBe(a.narrow['school.staff.departments.manage'].user.id);
      expect(find('STAFF_CHANGED', 'updated')?.actor.id).toBe(a.narrow['school.staff.manage'].user.id);
      expect(find('STAFF_CHANGED', 'account_linked')?.actor.id).toBe(a.narrow['school.staff.accounts.manage'].user.id);
      expect(find('TEACHING_ASSIGNMENT_CHANGED', 'assigned')?.actor.id).toBe(a.narrow['school.teaching.manage'].user.id);
      expect(find('TEACHING_ASSIGNMENT_CHANGED', 'ended')?.actor.id).toBe(a.narrow['school.teaching.manage'].user.id);
      expect(find('STAFF_DOCUMENT_CHANGED', 'uploaded')?.actor.id).toBe(a.narrow['school.staff.documents.manage'].user.id);
      expect(history.every((e) => e.actor)).toBe(true);

      const forStaff = (await a.admin.client.get(`${a.base}/staff/history`).query({ staffId: s.id }).expect(200)).body.events as unknown[];
      expect(forStaff.length).toBeGreaterThanOrEqual(6);
      expect((await b.admin.client.get(`${b.base}/staff/history`).expect(200)).body.events).toHaveLength(1);
      expect(JSON.stringify(await prisma.auditEvent.findMany({ where: { schoolId: a.id } }))).not.toMatch(/schools\/.*documents|password|storageKey|kwame@/i);
      await a.admin.client.get(`${a.base}/staff/history`).query({ limit: 9999 }).expect(400);
    });

    it('keeps the history of people who have left or been archived, and of removed documents', async () => {
      const w = await world();
      const s = await makeStaff(w);
      await w.admin.client.post(`${w.base}/staff/${s.id}/status`).send({ status: 'LEFT' }).expect(200);
      await w.admin.client.post(`${w.base}/staff/${s.id}/status`).send({ status: 'ARCHIVED' }).expect(200);
      const history = (await w.admin.client.get(`${w.base}/staff/history`).query({ staffId: s.id }).expect(200)).body.events as { metadata: { action: string; to?: string } }[];
      expect(history.map((e) => e.metadata.action)).toEqual(['archived', 'status_changed', 'created']);
      expect(history[1].metadata.to).toBe('LEFT');
    });
  });

  describe('reports and exports', () => {
    it('summarises staff by status, category, designation, and teaching load', async () => {
      const w = await world();
      const a = await academics(w);
      const desig = (await w.admin.client.post(`${w.base}/staff-designations`).send({ name: 'Teacher' }).expect(201)).body;
      const ama = await makeStaff(w, { firstName: 'Ama', designationId: desig.id });
      await makeStaff(w, { firstName: 'Kofi', staffType: 'NON_TEACHING' });
      const gone = await makeStaff(w, { firstName: 'Gone' });
      await w.admin.client.post(`${w.base}/staff/${gone.id}/status`).send({ status: 'LEFT' }).expect(200);
      await assign(w, { staffId: ama.id, academicYearId: a.year.id, offeringIds: [a.mathsA, a.mathsB], unitIds: [a.klass.id] }).expect(201);

      const s = (await w.admin.client.get(`${w.base}/staff/summary`).query({ academicYearId: a.year.id }).expect(200)).body;
      expect(s.byStatus).toEqual(expect.arrayContaining([{ status: 'ACTIVE', count: 2 }, { status: 'LEFT', count: 1 }]));
      expect(s.byType).toEqual(expect.arrayContaining([{ staffType: 'TEACHING', count: 1 }, { staffType: 'NON_TEACHING', count: 1 }]));
      expect(s.byDesignation).toEqual(expect.arrayContaining([{ id: desig.id, name: 'Teacher', count: 1 }, { id: null, name: 'No designation', count: 1 }]));
      expect(s.teaching).toMatchObject({ teachers: 1, openAssignments: 3, load: [{ name: 'Ama Asante', classes: 2, subjects: 1, offerings: 2 }] });
      expect(s.teaching.offeringsWithoutTeacher).toBe(2); // maths in Grade 1 and English in 1A; maths in 1A and 1B are staffed
      expect((await w.admin.client.get(`${w.base}/staff/summary`).expect(200)).body.teaching).toBeNull();
      await w.admin.client.get(`${w.base}/staff/summary`).query({ academicYearId: crypto.randomUUID() }).expect(404);
    });

    it('exports the filtered directory as CSV, neutralises spreadsheet formulas, and audits the export', async () => {
      const w = await world();
      await makeStaff(w, { firstName: '=HYPERLINK("http://evil.test")', lastName: 'Cell', staffNumber: 'E1', phone: '+233 24 000 1111' });
      await makeStaff(w, { firstName: '+cmd', lastName: 'Plus', otherNames: '-1+1', staffType: 'NON_TEACHING' });
      await makeStaff(w, { firstName: 'Comma, Name', lastName: 'Quote"d' });
      await makeStaff(w, { firstName: 'Archived', lastName: 'Gone' }).then((s) => w.admin.client.post(`${w.base}/staff/${s.id}/status`).send({ status: 'ARCHIVED' }).expect(200));

      const res = await w.admin.client.get(`${w.base}/staff/export`).expect(200);
      expect(res.headers['content-type']).toContain('text/csv');
      expect(res.headers['content-disposition']).toContain('attachment');
      const text = res.text;
      const lines = text.replace(/^\uFEFF/, '').trim().split('\r\n');
      expect(lines[0]).toBe('Staff number,First name,Other names,Last name,Gender,Category,Designation,Departments,Status,Email,Phone,Town,Region,Date joined,Date left,Has account');
      expect(lines).toHaveLength(4); // header and the three current people; the archived one is filtered out
      expect(text).toContain(`"'=HYPERLINK(""http://evil.test"")"`);
      expect(text).toContain(`'+cmd`);
      expect(text).toContain(`'-1+1`);
      expect(text).toContain(`"Comma, Name"`);
      expect(text).toContain(`"Quote""d"`);
      expect(text).not.toMatch(/(^|,)[=+\-@]/m);

      const filtered = await w.admin.client.get(`${w.base}/staff/export`).query({ type: 'NON_TEACHING' }).expect(200);
      expect(filtered.text.trim().split('\r\n')).toHaveLength(2);
      const exported = (await events(w.id, 'STAFF_CHANGED')).filter((e) => (e.metadata as { action: string }).action === 'exported');
      expect(exported).toHaveLength(2);
      expect(exported[0]).toMatchObject({ actorUserId: w.admin.user.id });
      expect(exported[1].metadata).toMatchObject({ rows: 1, filters: { type: 'NON_TEACHING' } });
      expect(JSON.stringify(exported)).not.toContain('000 1111');
    });
  });

  describe('concurrency and transactions', () => {
    it('lets only one of several simultaneous creations with the same staff number through', async () => {
      const w = await world();
      const results = await Promise.all(Array.from({ length: 6 }, (_, i) => staff(w, { firstName: `P${i}`, staffNumber: 'RACE-1' })));
      expect(results.map((r) => r.status).sort((x, y) => x - y)).toEqual([201, 409, 409, 409, 409, 409]);
      expect(await prisma.staff.count()).toBe(1);
    });

    it('lets only one of several simultaneous links of the same account through', async () => {
      const w = await world();
      const people = await Promise.all(Array.from({ length: 4 }, (_, i) => makeStaff(w, { firstName: `L${i}` })));
      const results = await Promise.all(people.map((p) => w.admin.client.put(`${w.base}/staff/${p.id}/account`).send({ userId: w.reader.user.id })));
      expect(results.map((r) => r.status).sort((x, y) => x - y)).toEqual([200, 409, 409, 409]);
      expect(await prisma.staff.count({ where: { userId: w.reader.user.id } })).toBe(1);
    });

    it('lets only one of several simultaneous identical assignments through', async () => {
      const w = await world();
      const a = await academics(w);
      const t = await makeStaff(w);
      const results = await Promise.all(Array.from({ length: 5 }, () => assign(w, { staffId: t.id, academicYearId: a.year.id, offeringIds: [a.mathsA] })));
      expect(results.map((r) => r.status).sort((x, y) => x - y)).toEqual([201, 409, 409, 409, 409]);
      expect(await prisma.teachingAssignment.count()).toBe(1);
    });

    it('serialises updates to one record: of several stale edits only the first stands', async () => {
      const w = await world();
      const s = await makeStaff(w);
      const edits = await Promise.all(['A', 'B', 'C'].map((n) => w.admin.client.patch(`${w.base}/staff/${s.id}`).send({ town: `Town ${n}`, expectedUpdatedAt: s.updatedAt })));
      expect(edits.map((e) => e.status).sort((x, y) => x - y)).toEqual([200, 409, 409]);
    });

    it('does not let an assignment race with a person leaving: either order leaves no open assignment for a person who left', async () => {
      const w = await world();
      const a = await academics(w);
      const t = await makeStaff(w);
      const [leave, give] = await Promise.all([
        w.admin.client.post(`${w.base}/staff/${t.id}/status`).send({ status: 'LEFT', endAssignments: true }),
        assign(w, { staffId: t.id, academicYearId: a.year.id, offeringIds: [a.mathsA] }),
      ]);
      expect(leave.status).toBe(200);
      expect([201, 409]).toContain(give.status);
      expect(await prisma.teachingAssignment.count({ where: { staffId: t.id, endedOn: null } })).toBe(0);
    });

    it('leaves nothing behind when a change fails part-way: the change and its audit event stand or fall together', async () => {
      const w = await world();
      const audit = app.get(AuditService);
      const dept = (await w.admin.client.post(`${w.base}/staff-departments`).send({ name: 'Keep' }).expect(201)).body;

      // Creating a person with department memberships.
      vi.spyOn(audit, 'record').mockRejectedValueOnce(new Error('audit store unavailable'));
      await staff(w, { departmentIds: [dept.id], staffNumber: 'ROLL' }).expect(500);
      vi.restoreAllMocks();
      expect(await prisma.staff.count()).toBe(0);
      expect(await prisma.staffDepartmentMember.count()).toBe(0);
      await staff(w, { staffNumber: 'ROLL' }).expect(201); // the number was not left reserved

      // Leaving ends assignments and headships; a failure keeps everything as it was.
      const a = await academics(w);
      const t = await makeStaff(w, { firstName: 'Head' });
      await assign(w, { staffId: t.id, academicYearId: a.year.id, offeringIds: [a.mathsA, a.mathsB] }).expect(201);
      await w.admin.client.patch(`${w.base}/staff-departments/${dept.id}`).send({ headStaffId: t.id }).expect(200);
      const calls = vi.spyOn(audit, 'record');
      calls.mockImplementation(async () => {
        if (calls.mock.calls.length >= 3) throw new Error('audit store unavailable');
      });
      await w.admin.client.post(`${w.base}/staff/${t.id}/status`).send({ status: 'LEFT', endAssignments: true }).expect(500);
      vi.restoreAllMocks();
      expect((await prisma.staff.findUniqueOrThrow({ where: { id: t.id } })).status).toBe('ACTIVE');
      expect(await prisma.teachingAssignment.count({ where: { staffId: t.id, endedOn: null } })).toBe(2);
      expect((await prisma.staffDepartment.findUniqueOrThrow({ where: { id: dept.id } })).headStaffId).toBe(t.id);

      // A multi-target assignment fails as a whole.
      const u = await makeStaff(w, { firstName: 'Multi' });
      vi.spyOn(audit, 'record').mockRejectedValueOnce(new Error('audit store unavailable'));
      await assign(w, { staffId: u.id, academicYearId: a.year.id, offeringIds: [a.mathsA, a.englishA] }).expect(500);
      vi.restoreAllMocks();
      expect(await prisma.teachingAssignment.count({ where: { staffId: u.id } })).toBe(0);

      // Replacing a person's departments.
      const other = (await w.admin.client.post(`${w.base}/staff-departments`).send({ name: 'Other' }).expect(201)).body;
      vi.spyOn(audit, 'record').mockRejectedValueOnce(new Error('audit store unavailable'));
      await w.admin.client.put(`${w.base}/staff/${t.id}/departments`).send({ departmentIds: [other.id] }).expect(500);
      vi.restoreAllMocks();
      expect((await prisma.staffDepartmentMember.findMany({ where: { staffId: t.id } })).map((m) => m.departmentId)).toEqual([dept.id]);
    });

    it('removes a newly stored photograph again when the change cannot be recorded', async () => {
      const w = await world();
      const s = await makeStaff(w);
      const storage = app.get(DocumentStorage);
      const put = vi.spyOn(storage, 'put');
      vi.spyOn(app.get(AuditService), 'record').mockRejectedValueOnce(new Error('audit store unavailable'));
      await w.admin.client.put(`${w.base}/staff/${s.id}/photo`).set('Content-Type', 'image/png').send(PNG).expect(500);
      vi.restoreAllMocks();
      await expect(storage.get(put.mock.calls[0]?.[0] as string)).rejects.toBeInstanceOf(StorageObjectNotFoundError);
      expect((await prisma.staff.findUniqueOrThrow({ where: { id: s.id } })).photoStorageKey).toBeNull();
    });
  });
});
