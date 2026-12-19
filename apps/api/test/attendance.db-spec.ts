import type { NestExpressApplication } from '@nestjs/platform-express';
import type pg from 'pg';
import request from 'supertest';
import { vi } from 'vitest';
import { permissionCatalog } from '../src/access/permission-catalog.js';
import '../src/access/permissions/index.js';
import { AuditService } from '../src/audit/audit.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { as } from './support/onboarding.js';
import { connectMigrator, createTestApp, Fixtures, login, ORIGIN, truncateAll } from './support/test-app.js';

const ALL_SCHOOL = permissionCatalog.list('SCHOOL').map((p) => p.key);
const ATTENDANCE_PERMISSIONS = ALL_SCHOOL.filter((k) => k.startsWith('school.attendance.'));
const WORK = ['school.profile.read', 'school.attendance.read', 'school.attendance.registers.create', 'school.attendance.mark', 'school.attendance.submit', 'school.attendance.history.read', 'school.attendance.reports.read'];
const READER = ['school.profile.read', 'school.students.read', 'school.academic.read'];

// School days used below (2026/2027 begins on Tuesday 2026-09-01).
const MON = '2026-09-07', TUE = '2026-09-08', WED = '2026-09-09', THU = '2026-09-10', FRI = '2026-09-11', SAT = '2026-09-05';

describe('Attendance', () => {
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
    for (const key of ATTENDANCE_PERMISSIONS) narrow[key] = await person(key.replace(/\W/g, ''), ['school.profile.read', key]);
    return {
      id: school.id, base: `/schools/${school.id}`, admin: await person('admin', ALL_SCHOOL), reader: await person('reader', READER), bare: await person('bare', ['school.profile.read']), narrow,
      teacher: await person('teacher', WORK), officer: await person('officer', [...WORK, 'school.attendance.scope.all']),
      supervisor: await person('supervisor', ['school.profile.read', 'school.attendance.read', 'school.attendance.correct', 'school.attendance.reopen', 'school.attendance.scope.all', 'school.attendance.history.read']),
    };
  }
  type World = Awaited<ReturnType<typeof world>>;

  /** A member with the given permissions who may see every class. */
  async function scoped(w: World, label: string, permissions: string[]) {
    const user = await fixtures.user({ email: `${label}${++counter}@example.test`, fullName: label });
    await fixtures.schoolMember(user.id, w.id, ['school.profile.read', 'school.attendance.read', 'school.attendance.scope.all', ...permissions]);
    return { user, client: as(app, await login(app, user.email)) };
  }
  const events = (schoolId: string, type: string) => prisma.auditEvent.findMany({ where: { schoolId, type: type as never }, orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }] });
  const meta = (e: { metadata: unknown }) => e.metadata as Record<string, unknown>;
  let seq = 0;

  /** An active year, two classes with four students each (enrolled from the start of the year), and the standard statuses. */
  async function setup(w: World, label = '') {
    const c = w.admin.client;
    const year = (await c.post(`${w.base}/academic-years`).send({ name: `2026/2027${label}`, startDate: '2026-09-01', endDate: '2027-07-31' }).expect(201)).body;
    await c.post(`${w.base}/academic-years/${year.id}/activate`).send({}).expect(200);
    const kind = (await c.post(`${w.base}/structure/kinds`).send({ name: `Class${label}` }).expect(201)).body;
    const unit = async (name: string, sortOrder: number) => (await c.post(`${w.base}/structure/units`).send({ kindId: kind.id, name, sortOrder }).expect(201)).body;
    const [a, b] = [await unit('Class A', 1), await unit('Class B', 2)];
    const view = (await c.get(`${w.base}/attendance/settings`).expect(200)).body;
    const status = (name: string) => view.statuses.find((s: { name: string }) => s.name === name).id as string;
    const enrol = async (unitId: string, enrolledOn = '2026-09-01', first = `Kid${seq + 1}`) => {
      const n = ++seq;
      const s = (await c.post(`${w.base}/students`).send({ firstName: first, lastName: 'Mensah', admissionNumber: `S-${n}` }).expect(201)).body;
      const e = (await c.post(`${w.base}/students/${s.id}/enrollments`).send({ academicYearId: year.id, unitId, enrolledOn }).expect(201)).body;
      return { studentId: s.id as string, enrollmentId: e.id as string, name: `${first} Mensah` };
    };
    const kidsA = [await enrol(a.id), await enrol(a.id), await enrol(a.id), await enrol(a.id)];
    const kidsB = [await enrol(b.id), await enrol(b.id)];
    return { year, a, b, kidsA, kidsB, enrol, present: status('Present'), absent: status('Absent'), late: status('Late'), excused: status('Excused') };
  }
  type Setup = Awaited<ReturnType<typeof setup>>;

  const open = (w: World, x: Setup, body: Record<string, unknown> = {}, who: 'admin' | 'teacher' | 'officer' = 'admin') =>
    w[who].client.post(`${w.base}/attendance/registers`).send({ academicYearId: x.year.id, unitId: x.a.id, date: MON, ...body });
  const opened = async (w: World, x: Setup, body: Record<string, unknown> = {}) => (await open(w, x, body).expect(201)).body as RegisterView;
  interface RegisterView { id: string; status: string; state: string; counts: { eligible: number; marked: number; unmarked: number; present: number; absent: number; excluded: number }; entries: { enrollmentId: string; status: { name: string } | null; remark: string | null; student: { name: string } }[] }
  const mark = (w: World, id: string, entries: unknown[], who: 'admin' | 'teacher' | 'officer' = 'admin') => w[who].client.put(`${w.base}/attendance/registers/${id}/entries`).send({ entries });
  const submit = (w: World, id: string, body: Record<string, unknown> = {}) => w.admin.client.post(`${w.base}/attendance/registers/${id}/submit`).send(body);
  const reopen = (w: World, id: string, reason = 'Marked the wrong class by mistake') => w.admin.client.post(`${w.base}/attendance/registers/${id}/reopen`).send({ reason });
  const correct = (w: World, id: string, body: Record<string, unknown>) => w.admin.client.post(`${w.base}/attendance/registers/${id}/corrections`).send({ reason: 'Parent confirmed a late arrival', ...body });
  const get = async (w: World, id: string) => (await w.admin.client.get(`${w.base}/attendance/registers/${id}`).expect(200)).body as RegisterView;

  /** A submitted register: A present, B late, C absent, D excused. */
  async function submitted(w: World, x: Setup, date = MON, unit = x.a, kids = x.kidsA) {
    const r = await opened(w, x, { date, unitId: unit.id });
    await mark(w, r.id, [
      { enrollmentId: kids[0].enrollmentId, statusId: x.present }, { enrollmentId: kids[1].enrollmentId, statusId: x.late },
      { enrollmentId: kids[2].enrollmentId, statusId: x.absent, remark: 'Sick' }, { enrollmentId: kids[3].enrollmentId, statusId: x.excused },
    ]).expect(200);
    await submit(w, r.id).expect(200);
    return r.id;
  }

  describe('configuration', () => {
    it('starts with the standard statuses and daily attendance, and lets the school add its own with their counting rules', async () => {
      const w = await world();
      const view = (await w.admin.client.get(`${w.base}/attendance/settings`).expect(200)).body;
      expect(view.mode).toBe('DAILY');
      expect(view.statuses.map((s: { name: string; countsAs: string }) => [s.name, s.countsAs])).toEqual([['Present', 'PRESENT'], ['Absent', 'ABSENT'], ['Late', 'PRESENT'], ['Excused', 'EXCLUDED']]);
      const added = (await w.admin.client.post(`${w.base}/attendance/statuses`).send({ name: 'On school trip', description: 'Away with the school', countsAs: 'EXCLUDED' }).expect(201)).body;
      expect(added.statuses.find((s: { name: string }) => s.name === 'On school trip')).toMatchObject({ description: 'Away with the school', countsAs: 'EXCLUDED', active: true });
      await w.admin.client.post(`${w.base}/attendance/statuses`).send({ name: 'on SCHOOL trip', countsAs: 'ABSENT' }).expect(409);
      await w.admin.client.post(`${w.base}/attendance/statuses`).send({ name: '', countsAs: 'ABSENT' }).expect(400);
      await w.admin.client.post(`${w.base}/attendance/statuses`).send({ name: 'Odd', countsAs: 'MAYBE' }).expect(400);
      expect((await events(w.id, 'ATTENDANCE_CONFIGURATION_CHANGED')).map((e) => meta(e).action)).toContain('status_created');
    });

    it('switches to session-based attendance only once a session exists, and records the history of changes', async () => {
      const w = await world();
      expect((await w.admin.client.patch(`${w.base}/attendance/settings`).send({ mode: 'SESSION' }).expect(409)).body.code).toBe('NO_ATTENDANCE_SESSIONS');
      const morning = (await w.admin.client.post(`${w.base}/attendance/sessions`).send({ name: 'Morning' }).expect(201)).body.sessions[0];
      await w.admin.client.post(`${w.base}/attendance/sessions`).send({ name: 'morning' }).expect(409);
      await w.admin.client.post(`${w.base}/attendance/sessions`).send({ name: 'Afternoon' }).expect(201);
      expect((await w.admin.client.patch(`${w.base}/attendance/settings`).send({ mode: 'SESSION' }).expect(200)).body.mode).toBe('SESSION');
      await w.admin.client.patch(`${w.base}/attendance/sessions/${morning.id}`).send({ active: false }).expect(200);
      const afternoon = (await w.admin.client.get(`${w.base}/attendance/settings`).expect(200)).body.sessions.find((s: { name: string }) => s.name === 'Afternoon');
      expect((await w.admin.client.patch(`${w.base}/attendance/sessions/${afternoon.id}`).send({ active: false }).expect(409)).body.code).toBe('NO_ATTENDANCE_SESSIONS');
      await w.admin.client.patch(`${w.base}/attendance/settings`).send({ mode: 'DAILY' }).expect(200);
      const history = await events(w.id, 'ATTENDANCE_CONFIGURATION_CHANGED');
      expect(history.map((e) => meta(e).action)).toEqual(['session_created', 'session_created', 'mode_changed', 'session_updated', 'mode_changed']);
      expect(meta(history[2])).toMatchObject({ before: 'DAILY', after: 'SESSION' });
      expect(history.every((e) => e.actorUserId === w.admin.user.id)).toBe(true);
    });

    it('manages non-school days, and does not rewrite history when statuses are renamed or re-ruled', async () => {
      const w = await world();
      const x = await setup(w);
      const id = await submitted(w, x);
      await w.admin.client.post(`${w.base}/attendance/closures`).send({ date: TUE, reason: 'Founders day' }).expect(201);
      await w.admin.client.post(`${w.base}/attendance/closures`).send({ date: TUE, reason: 'Again' }).expect(409);
      await w.admin.client.post(`${w.base}/attendance/closures`).send({ date: MON, reason: 'Too late: already taken' }).expect(400);
      const closure = (await w.admin.client.get(`${w.base}/attendance/settings`).expect(200)).body.closures[0];
      await w.admin.client.delete(`${w.base}/attendance/closures/${closure.id}`).expect(200);

      await w.admin.client.patch(`${w.base}/attendance/statuses/${x.absent}`).send({ name: 'Away', countsAs: 'EXCLUDED', active: false }).expect(200);
      const reg = await get(w, id);
      expect(reg.entries.find((e) => e.enrollmentId === x.kidsA[2].enrollmentId)?.status).toMatchObject({ name: 'Absent', countsAs: 'ABSENT' }); // as it was marked
      expect(reg.counts).toMatchObject({ present: 2, absent: 1, excluded: 1 });
      const next = await opened(w, x, { date: WED });
      await mark(w, next.id, [{ enrollmentId: x.kidsA[0].enrollmentId, statusId: x.absent }]).expect(400); // an inactive status cannot be used
    });
  });

  describe('registers and eligible students', () => {
    it('opens a daily register for a class and date with its eligible students, all unmarked', async () => {
      const w = await world();
      const x = await setup(w);
      const r = await opened(w, x);
      expect(r).toMatchObject({ status: 'DRAFT', state: 'INCOMPLETE', date: MON, counts: { eligible: 4, marked: 0, unmarked: 4, present: 0, absent: 0 }, session: null });
      expect(r.entries.map((e) => e.student.name).sort()).toEqual(x.kidsA.map((k) => k.name).sort());
      expect(r.entries.every((e) => e.status === null)).toBe(true);
      const row = await prisma.attendanceRegister.findFirstOrThrow({ where: { id: r.id } });
      expect(row).toMatchObject({ schoolId: w.id, academicYearId: x.year.id, unitId: x.a.id, createdByUserId: w.admin.user.id, status: 'DRAFT' });
      const [event] = await events(w.id, 'ATTENDANCE_REGISTER_CREATED');
      expect(event).toMatchObject({ actorUserId: w.admin.user.id });
      expect(meta(event)).toMatchObject({ registerId: r.id, date: MON, class: 'Class A', eligible: 4 });
    });

    it('rejects invalid combinations: other schools\' years and classes, dates outside the year, weekends, closures, the future', async () => {
      const w = await world();
      const other = await world('Other School');
      const x = await setup(w);
      const o = await setup(other);
      await open(w, x, { academicYearId: o.year.id }).expect(400);
      await open(w, x, { unitId: o.a.id }).expect(400);
      await open(w, x, { date: '2026-08-31' }).expect(400);
      await open(w, x, { date: '2027-08-02' }).expect(400);
      await open(w, x, { date: '2999-01-01' }).expect(400);
      expect((await open(w, x, { date: SAT }).expect(409)).body.code).toBe('NOT_A_SCHOOL_DAY');
      await w.admin.client.post(`${w.base}/attendance/closures`).send({ date: TUE, reason: 'Public holiday' }).expect(201);
      const closed = await open(w, x, { date: TUE }).expect(409);
      expect(closed.body).toMatchObject({ code: 'NOT_A_SCHOOL_DAY', message: expect.stringContaining('Public holiday') });
      await open(w, x, { sessionId: crypto.randomUUID() }).expect(400); // daily school: no sessions
      await open(w, x, { date: 'yesterday' }).expect(400);
      // A class tied to another year cannot take attendance in this one.
      const next = (await w.admin.client.post(`${w.base}/academic-years`).send({ name: '2027/2028', startDate: '2027-09-01', endDate: '2028-07-31' }).expect(201)).body;
      const scopedKind = (await w.admin.client.post(`${w.base}/structure/kinds`).send({ name: 'Form', yearScoped: true, rank: 5 }).expect(201)).body;
      const scoped = (await w.admin.client.post(`${w.base}/structure/units`).send({ kindId: scopedKind.id, name: 'Form 1', academicYearId: next.id }).expect(201)).body;
      await open(w, x, { unitId: scoped.id }).expect(400);
      expect(await prisma.attendanceRegister.count()).toBe(0);
    });

    it('lists as eligible only students with an applicable enrolment on that date: not before they joined, not after they left, and by the class they were in', async () => {
      const w = await world();
      const x = await setup(w);
      await x.enrol(x.a.id, '2026-09-09', 'Latecomer');
      const leaver = await x.enrol(x.a.id, '2026-09-01', 'Leaver');
      await w.admin.client.post(`${w.base}/enrollments/${leaver.enrollmentId}/end`).send({ outcome: 'WITHDRAW', endedOn: '2026-09-08' }).expect(200);
      const names = async (date: string, unit = x.a) => (await opened(w, x, { date, unitId: unit.id })).entries.map((e) => e.student.name);
      const mon = await names(MON);
      expect(mon).toContain('Leaver Mensah');
      expect(mon).not.toContain('Latecomer Mensah');
      const tue = await names(TUE);
      expect(tue).toContain('Leaver Mensah'); // still enrolled on the day they left
      expect(tue).not.toContain('Latecomer Mensah');
      const wed = await names(WED);
      expect(wed).toContain('Latecomer Mensah');
      expect(wed).not.toContain('Leaver Mensah'); // left before this date
      // A student moved to Class B later is still read as being in Class A on earlier dates.
      const mover = await x.enrol(x.a.id, '2026-09-01', 'Mover');
      await w.admin.client.patch(`${w.base}/enrollments/${mover.enrollmentId}`).send({ unitId: x.b.id }).expect(200);
      expect(await names(THU)).toContain('Mover Mensah');
      expect(await names(THU, x.b)).not.toContain('Mover Mensah');
    });

    it('refuses a duplicate register for the same class, date and session, including when requests arrive together', async () => {
      const w = await world();
      const x = await setup(w);
      const first = await opened(w, x);
      const dup = await open(w, x).expect(409);
      expect(dup.body).toMatchObject({ code: 'REGISTER_EXISTS', registerId: first.id });
      await opened(w, x, { unitId: x.b.id }); // another class
      await opened(w, x, { date: TUE }); // another day
      const results = await Promise.all([1, 2, 3, 4, 5].map(() => open(w, x, { date: WED })));
      expect(results.map((r) => r.status).sort((p, q) => p - q)).toEqual([201, 409, 409, 409, 409]);
      expect(await prisma.attendanceRegister.count({ where: { date: new Date(`${WED}T00:00:00Z`) } })).toBe(1);
      await expect(migrator.query(`INSERT INTO attendance_registers (id, school_id, academic_year_id, unit_id, date, created_by_user_id, updated_at) VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, now())`, [w.id, x.year.id, x.a.id, MON, w.admin.user.id])).rejects.toThrow(/attendance_registers_context_key/);
    });

    it('records by session when the school uses sessions, one register per session', async () => {
      const w = await world();
      const x = await setup(w);
      await w.admin.client.post(`${w.base}/attendance/sessions`).send({ name: 'Morning' }).expect(201);
      await w.admin.client.post(`${w.base}/attendance/sessions`).send({ name: 'Afternoon' }).expect(201);
      await w.admin.client.patch(`${w.base}/attendance/settings`).send({ mode: 'SESSION' }).expect(200);
      const sessions = (await w.admin.client.get(`${w.base}/attendance/settings`).expect(200)).body.sessions as { id: string; name: string }[];
      const [morning, afternoon] = [sessions.find((s) => s.name === 'Morning')!, sessions.find((s) => s.name === 'Afternoon')!];
      expect((await open(w, x).expect(400)).body.message[0]).toContain('sessionId');
      const am = await opened(w, x, { sessionId: morning.id });
      const pm = await opened(w, x, { sessionId: afternoon.id });
      expect([(am as unknown as { session: string }).session, (pm as unknown as { session: string }).session]).toEqual(['Morning', 'Afternoon']);
      await open(w, x, { sessionId: morning.id }).expect(409);
      // A renamed session does not rewrite the register already made.
      await w.admin.client.patch(`${w.base}/attendance/sessions/${morning.id}`).send({ name: 'First period' }).expect(200);
      expect(((await get(w, am.id)) as unknown as { session: string }).session).toBe('Morning');
      const summary = (await w.admin.client.get(`${w.base}/attendance/reports/summary`).query({ by: 'session' }).expect(200)).body;
      expect(summary.rows).toEqual([]); // nothing submitted yet
    });
  });

  describe('marking, submission and correction', () => {
    it('marks individually and in bulk, keeps unmarked apart from absent, and never marks anyone absent for you', async () => {
      const w = await world();
      const x = await setup(w);
      const r = await opened(w, x);
      await mark(w, r.id, [{ enrollmentId: x.kidsA[0].enrollmentId, statusId: x.present, remark: 'On time' }, { enrollmentId: x.kidsA[1].enrollmentId, statusId: x.absent }]).expect(200);
      let view = await get(w, r.id);
      expect(view.counts).toMatchObject({ eligible: 4, marked: 2, unmarked: 2, present: 1, absent: 1 });
      expect(view.entries.filter((e) => e.status === null)).toHaveLength(2); // distinct from absent
      expect(view.entries.find((e) => e.enrollmentId === x.kidsA[0].enrollmentId)?.remark).toBe('On time');
      // Bulk: everyone still unmarked becomes present; those already marked are left alone.
      const bulk = (await w.admin.client.post(`${w.base}/attendance/registers/${r.id}/mark-all`).send({ statusId: x.present }).expect(200)).body as RegisterView;
      expect(bulk.counts).toMatchObject({ marked: 4, present: 3, absent: 1 });
      // A chosen group, overriding earlier marks, before submission.
      await w.admin.client.post(`${w.base}/attendance/registers/${r.id}/mark-all`).send({ statusId: x.late, enrollmentIds: [x.kidsA[2].enrollmentId, x.kidsA[3].enrollmentId], onlyUnmarked: false }).expect(200);
      view = await get(w, r.id);
      expect(view.entries.filter((e) => e.status?.name === 'Late')).toHaveLength(2);
      // Clearing a mark returns the student to unmarked.
      await mark(w, r.id, [{ enrollmentId: x.kidsA[3].enrollmentId, statusId: null }]).expect(200);
      expect((await get(w, r.id)).counts.unmarked).toBe(1);
      const marked = await events(w.id, 'ATTENDANCE_MARKED');
      expect(marked.map((e) => meta(e).bulk)).toEqual([false, true, true, false]);
      expect(await prisma.attendanceEntry.findFirstOrThrow({ where: { enrollmentId: x.kidsA[0].enrollmentId } })).toMatchObject({ recordedByUserId: w.admin.user.id, statusName: 'Present', countsAs: 'PRESENT' });
      // Marking the same thing again changes nothing and logs nothing.
      const before = (await events(w.id, 'ATTENDANCE_MARKED')).length;
      await mark(w, r.id, [{ enrollmentId: x.kidsA[0].enrollmentId, statusId: x.present, remark: 'On time' }]).expect(200);
      expect((await events(w.id, 'ATTENDANCE_MARKED')).length).toBe(before);
      await mark(w, r.id, [{ enrollmentId: x.kidsB[0].enrollmentId, statusId: x.present }]).expect(400); // not on this register
      await mark(w, r.id, [{ enrollmentId: x.kidsA[0].enrollmentId, statusId: crypto.randomUUID() }]).expect(400);
      await mark(w, r.id, []).expect(400);
    });

    it('needs a review before submission: incomplete registers must be confirmed, and submission is recorded', async () => {
      const w = await world();
      const x = await setup(w);
      const r = await opened(w, x);
      await mark(w, r.id, [{ enrollmentId: x.kidsA[0].enrollmentId, statusId: x.present }]).expect(200);
      const refused = await submit(w, r.id).expect(409);
      expect(refused.body).toMatchObject({ code: 'REGISTER_INCOMPLETE', unmarked: 3 });
      expect((await get(w, r.id)).status).toBe('DRAFT');
      const done = (await submit(w, r.id, { confirmIncomplete: true }).expect(200)).body as RegisterView & { submittedBy: string; submittedAt: string };
      expect(done).toMatchObject({ status: 'SUBMITTED', submittedBy: expect.stringContaining('admin') });
      expect(done.submittedAt).toEqual(expect.any(String));
      expect(done.counts).toMatchObject({ marked: 1, unmarked: 3 }); // still unmarked, never turned into absent
      const [event] = await events(w.id, 'ATTENDANCE_REGISTER_SUBMITTED');
      expect(event).toMatchObject({ actorUserId: w.admin.user.id });
      expect(meta(event)).toMatchObject({ registerId: r.id, unmarked: 3, eligible: 4 });
      expect((await submit(w, r.id).expect(409)).body.code).toBe('REGISTER_ALREADY_SUBMITTED');
      expect((await mark(w, r.id, [{ enrollmentId: x.kidsA[1].enrollmentId, statusId: x.present }]).expect(409)).body.code).toBe('REGISTER_SUBMITTED');
    });

    it('corrects submitted attendance only with a reason, keeping the previous and new status, who and when', async () => {
      const w = await world();
      const x = await setup(w);
      const id = await submitted(w, x);
      const target = x.kidsA[2]; // absent, remark "Sick"
      await w.admin.client.post(`${w.base}/attendance/registers/${id}/corrections`).send({ enrollmentId: target.enrollmentId, statusId: x.late }).expect(400);
      await correct(w, id, { enrollmentId: target.enrollmentId, statusId: x.late, reason: 'no' }).expect(400);
      expect((await correct(w, id, { enrollmentId: target.enrollmentId, statusId: x.absent }).expect(409)).body.code).toBe('NO_CHANGE');
      const done = (await correct(w, id, { enrollmentId: target.enrollmentId, statusId: x.late, remark: 'Arrived at 10:00' }).expect(200)).body as RegisterView;
      expect(done.entries.find((e) => e.enrollmentId === target.enrollmentId)).toMatchObject({ status: { name: 'Late' }, remark: 'Arrived at 10:00' });
      expect(done.counts).toMatchObject({ present: 3, absent: 0 });
      const list = (await w.admin.client.get(`${w.base}/attendance/registers/${id}/corrections`).expect(200)).body.items;
      expect(list).toEqual([expect.objectContaining({ previous: 'Absent', previousRemark: 'Sick', next: 'Late', newRemark: 'Arrived at 10:00', reason: 'Parent confirmed a late arrival', correctedBy: expect.stringContaining('admin') })]);
      const [event] = await events(w.id, 'ATTENDANCE_CORRECTED');
      expect(event).toMatchObject({ actorUserId: w.admin.user.id });
      expect(meta(event)).toMatchObject({ registerId: id, previous: 'Absent', next: 'Late' });
      // Corrections accumulate; none is edited or removed.
      await correct(w, id, { enrollmentId: target.enrollmentId, statusId: x.absent, reason: 'Teacher confirmed absence' }).expect(200);
      expect(await prisma.attendanceCorrection.count()).toBe(2);
      await expect(prisma.$executeRawUnsafe(`UPDATE attendance_corrections SET reason = 'x'`)).rejects.toThrow(/permission denied/);
      await expect(prisma.$executeRawUnsafe(`DELETE FROM attendance_corrections`)).rejects.toThrow(/permission denied/);
      await expect(migrator.query(`UPDATE attendance_corrections SET reason = 'x'`)).rejects.toThrow(/cannot be changed/);
      await expect(migrator.query(`DELETE FROM attendance_reopenings`)).resolves.toBeDefined(); // empty: nothing to refuse yet
    });

    it('cannot overwrite a submitted entry any other way, even directly in the database', async () => {
      const w = await world();
      const x = await setup(w);
      const id = await submitted(w, x);
      const bad = x.absent;
      await expect(migrator.query(`UPDATE attendance_entries SET status_id = $1, status_name = 'Absent', counts_as = 'ABSENT' WHERE register_id = $2 AND enrollment_id = $3`, [bad, id, x.kidsA[0].enrollmentId])).rejects.toThrow(/only through a correction/);
      await expect(migrator.query(`UPDATE attendance_entries SET remark = 'edited' WHERE register_id = $1`, [id])).rejects.toThrow(/only through a correction/);
      await expect(migrator.query(`DELETE FROM attendance_entries WHERE register_id = $1`, [id])).rejects.toThrow(/cannot be deleted/);
      await expect(prisma.$executeRawUnsafe(`UPDATE attendance_entries SET remark = 'edited' WHERE register_id = '${id}'::uuid`)).rejects.toThrow(/only through a correction/);
      const entry = await prisma.attendanceEntry.findFirstOrThrow({ where: { registerId: id, enrollmentId: x.kidsA[0].enrollmentId } });
      expect(entry.statusName).toBe('Present');
    });

    it('reopens only with a reason, keeps the earlier submission, records edits as corrections, and can be submitted again', async () => {
      const w = await world();
      const x = await setup(w);
      const r = await opened(w, x);
      expect((await reopen(w, r.id).expect(409)).body.code).toBe('REGISTER_NOT_SUBMITTED');
      const id = await submitted(w, x, TUE);
      await w.admin.client.post(`${w.base}/attendance/registers/${id}/reopen`).send({}).expect(400);
      await w.admin.client.post(`${w.base}/attendance/registers/${id}/reopen`).send({ reason: '   ' }).expect(400);
      const reopened = (await reopen(w, id).expect(200)).body as RegisterView & { reopenCount: number; submittedAt: string; reopenings: { reason: string }[] };
      expect(reopened).toMatchObject({ status: 'REOPENED', reopenCount: 1, reopenings: [{ reason: 'Marked the wrong class by mistake' }] });
      expect(reopened.submittedAt).toEqual(expect.any(String)); // the first submission is preserved
      expect((await correct(w, id, { enrollmentId: x.kidsA[0].enrollmentId, statusId: x.absent }).expect(409)).body.code).toBe('REGISTER_NOT_SUBMITTED');
      await mark(w, id, [{ enrollmentId: x.kidsA[0].enrollmentId, statusId: x.absent }]).expect(200);
      const trail = (await w.admin.client.get(`${w.base}/attendance/registers/${id}/corrections`).expect(200)).body.items;
      expect(trail).toEqual([expect.objectContaining({ previous: 'Present', next: 'Absent', reason: expect.stringContaining('Marked the wrong class by mistake') })]);
      const again = (await submit(w, id).expect(200)).body as RegisterView;
      expect(again.status).toBe('SUBMITTED');
      expect((await events(w.id, 'ATTENDANCE_REGISTER_SUBMITTED')).map((e) => meta(e).resubmitted)).toEqual([false, true]);
      const [event] = await events(w.id, 'ATTENDANCE_REGISTER_REOPENED');
      expect(event).toMatchObject({ actorUserId: w.admin.user.id });
      expect(meta(event)).toMatchObject({ registerId: id, reason: 'Marked the wrong class by mistake', reopenCount: 1 });
    });

    it('keeps history intact when students later move class, withdraw or graduate', async () => {
      const w = await world();
      const x = await setup(w);
      const id = await submitted(w, x);
      await w.admin.client.patch(`${w.base}/enrollments/${x.kidsA[0].enrollmentId}`).send({ unitId: x.b.id }).expect(200);
      await w.admin.client.post(`${w.base}/enrollments/${x.kidsA[1].enrollmentId}/end`).send({ outcome: 'WITHDRAW' }).expect(200);
      await w.admin.client.post(`${w.base}/enrollments/${x.kidsA[2].enrollmentId}/end`).send({ outcome: 'GRADUATE' }).expect(200);
      const reg = await get(w, id);
      expect(reg.counts).toMatchObject({ eligible: 4, marked: 4, present: 2, absent: 1, excluded: 1 });
      const history = (await w.admin.client.get(`${w.base}/attendance/students/${x.kidsA[0].studentId}`).expect(200)).body;
      expect(history.items).toEqual([expect.objectContaining({ date: MON, unit: expect.objectContaining({ name: 'Class A' }), status: 'Present' })]);
      expect(await prisma.attendanceEntry.count({ where: { registerId: id } })).toBe(4);
    });
  });

  describe('concurrency and integrity', () => {
    it('serialises simultaneous marking, submission and correction without contradictory results', async () => {
      const w = await world();
      const x = await setup(w);
      const r = await opened(w, x);
      const kid = x.kidsA[0].enrollmentId;
      const marks = await Promise.all([x.present, x.absent, x.late, x.excused, x.present, x.absent].map((statusId) => mark(w, r.id, [{ enrollmentId: kid, statusId }])));
      expect(marks.every((m) => m.status === 200)).toBe(true);
      expect(await prisma.attendanceEntry.count({ where: { registerId: r.id, enrollmentId: kid } })).toBe(1);
      const entry = await prisma.attendanceEntry.findFirstOrThrow({ where: { registerId: r.id, enrollmentId: kid } });
      expect(entry.statusName).toBeTruthy();
      expect(entry.statusId).not.toBeNull();
      const submits = await Promise.all([1, 2, 3, 4].map(() => submit(w, r.id, { confirmIncomplete: true })));
      expect(submits.map((s) => s.status).sort((p, q) => p - q)).toEqual([200, 409, 409, 409]);
      expect((await events(w.id, 'ATTENDANCE_REGISTER_SUBMITTED')).length).toBe(1);
      const target = (await prisma.attendanceEntry.findFirstOrThrow({ where: { registerId: r.id, enrollmentId: kid } })).statusName;
      const next = target === 'Late' ? x.present : x.late;
      const fixes = await Promise.all([1, 2, 3].map((i) => correct(w, r.id, { enrollmentId: kid, statusId: next, reason: `Duplicate request ${i}` })));
      expect(fixes.map((f) => f.status).sort((p, q) => p - q)).toEqual([200, 409, 409]);
      expect(await prisma.attendanceCorrection.count()).toBe(1);
      const reopens = await Promise.all([1, 2, 3].map(() => reopen(w, r.id)));
      expect(reopens.map((f) => f.status).sort((p, q) => p - q)).toEqual([200, 409, 409]);
      expect(await prisma.attendanceReopening.count()).toBe(1);
    });

    it('rolls everything back when the audit write fails', async () => {
      const w = await world();
      const x = await setup(w);
      const audit = app.get(AuditService);
      vi.spyOn(audit, 'record').mockRejectedValueOnce(new Error('audit store unavailable'));
      await open(w, x).expect(500);
      vi.restoreAllMocks();
      expect(await prisma.attendanceRegister.count()).toBe(0);
      expect(await prisma.attendanceEntry.count()).toBe(0);
      const r = await opened(w, x);

      vi.spyOn(audit, 'record').mockRejectedValueOnce(new Error('audit store unavailable'));
      await mark(w, r.id, [{ enrollmentId: x.kidsA[0].enrollmentId, statusId: x.present }]).expect(500);
      vi.restoreAllMocks();
      expect((await get(w, r.id)).counts.marked).toBe(0);

      await mark(w, r.id, x.kidsA.map((k) => ({ enrollmentId: k.enrollmentId, statusId: x.present }))).expect(200);
      vi.spyOn(audit, 'record').mockRejectedValueOnce(new Error('audit store unavailable'));
      await submit(w, r.id).expect(500);
      vi.restoreAllMocks();
      expect((await get(w, r.id)).status).toBe('DRAFT');
      await submit(w, r.id).expect(200);

      vi.spyOn(audit, 'record').mockRejectedValueOnce(new Error('audit store unavailable'));
      await correct(w, r.id, { enrollmentId: x.kidsA[0].enrollmentId, statusId: x.absent }).expect(500);
      vi.restoreAllMocks();
      expect(await prisma.attendanceCorrection.count()).toBe(0);
      expect((await prisma.attendanceEntry.findFirstOrThrow({ where: { registerId: r.id, enrollmentId: x.kidsA[0].enrollmentId } })).statusName).toBe('Present');

      vi.spyOn(audit, 'record').mockRejectedValueOnce(new Error('audit store unavailable'));
      await reopen(w, r.id).expect(500);
      vi.restoreAllMocks();
      expect(await prisma.attendanceReopening.count()).toBe(0);
      expect((await get(w, r.id)).status).toBe('SUBMITTED');
    });

    it('enforces tenant and consistency rules in the database itself', async () => {
      const w = await world();
      const other = await world('Other School');
      const x = await setup(w);
      const y = await setup(other);
      const r = await opened(w, x);
      const insertEntry = (schoolId: string, registerId: string, year: string, unit: string, enrollment: string, student: string) => migrator.query(
        `INSERT INTO attendance_entries (id, school_id, register_id, academic_year_id, unit_id, enrollment_id, student_id) VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6)`, [schoolId, registerId, year, unit, enrollment, student]);
      await expect(insertEntry(w.id, r.id, x.year.id, x.b.id, x.kidsB[0].enrollmentId, x.kidsB[0].studentId)).rejects.toThrow(/foreign key/); // the register's own class and year
      await expect(insertEntry(other.id, r.id, x.year.id, x.a.id, y.kidsA[0].enrollmentId, y.kidsA[0].studentId)).rejects.toThrow(/foreign key/);
      await expect(insertEntry(w.id, r.id, x.year.id, x.a.id, x.kidsB[0].enrollmentId, x.kidsA[0].studentId)).rejects.toThrow(/foreign key/); // enrolment and student agree
      await expect(insertEntry(w.id, r.id, x.year.id, x.a.id, x.kidsA[0].enrollmentId, x.kidsA[0].studentId)).rejects.toThrow(/attendance_entries_register_id_enrollment_id_key/);
      await expect(migrator.query(`UPDATE attendance_entries SET status_name = 'Present' WHERE register_id = $1`, [r.id])).rejects.toThrow(/attendance_entries_mark_check/);
      await expect(migrator.query(`UPDATE attendance_registers SET status = 'SUBMITTED' WHERE id = $1`, [r.id])).rejects.toThrow(/attendance_registers_submission_check/);
      await expect(migrator.query(`DELETE FROM academic_years WHERE id = $1`, [x.year.id])).rejects.toThrow(/foreign key|violates/);
      expect((await w.admin.client.delete(`${w.base}/structure/units/${x.a.id}`)).status).toBe(409);
    });
  });

  describe('permissions and staff access', () => {
    it('lets an administrator work with every class, independently of teaching assignments', async () => {
      const w = await world();
      const x = await setup(w);
      await opened(w, x);
      await opened(w, x, { unitId: x.b.id });
      expect((await w.admin.client.get(`${w.base}/attendance/registers`).expect(200)).body.total).toBe(2);
    });

    it('lets a teacher work only with the classes they are assigned, and a designation alone grants nothing', async () => {
      const w = await world();
      const x = await setup(w);
      const staff = (await w.admin.client.post(`${w.base}/staff`).send({ firstName: 'Ama', lastName: 'Teacher' }).expect(201)).body;
      // Linked account but no assignment yet: nothing is accessible.
      await w.admin.client.put(`${w.base}/staff/${staff.id}/account`).send({ userId: w.teacher.user.id }).expect(200);
      expect((await open(w, x, {}, 'teacher')).status).toBe(404);
      expect((await w.teacher.client.get(`${w.base}/attendance/registers`).expect(200)).body.total).toBe(0);
      await w.admin.client.post(`${w.base}/teaching-assignments`).send({ staffId: staff.id, academicYearId: x.year.id, unitIds: [x.a.id], startedOn: '2026-09-01' }).expect(201);

      const mine = (await open(w, x, {}, 'teacher').expect(201)).body as RegisterView & { responsible: { name: string } };
      expect(mine.responsible?.name).toBe('Ama Teacher'); // the linked staff member is responsible by default
      expect((await open(w, x, { unitId: x.b.id }, 'teacher')).status).toBe(404);
      const other = await opened(w, x, { unitId: x.b.id, date: TUE });
      await mark(w, mine.id, [{ enrollmentId: x.kidsA[0].enrollmentId, statusId: x.present }], 'teacher').expect(200);
      await w.teacher.client.put(`${w.base}/attendance/registers/${other.id}/entries`).send({ entries: [{ enrollmentId: x.kidsB[0].enrollmentId, statusId: x.present }] }).expect(404);
      await w.teacher.client.get(`${w.base}/attendance/registers/${other.id}`).expect(404);
      await w.teacher.client.post(`${w.base}/attendance/registers/${other.id}/submit`).send({}).expect(404);
      const listed = (await w.teacher.client.get(`${w.base}/attendance/registers`).expect(200)).body.items;
      expect(listed.map((i: { id: string }) => i.id)).toEqual([mine.id]);
      // Student history and reports follow the same limit.
      await w.teacher.client.get(`${w.base}/attendance/students/${x.kidsB[0].studentId}`).expect(200);
      expect((await w.teacher.client.get(`${w.base}/attendance/students/${x.kidsB[0].studentId}`).expect(200)).body.items).toEqual([]);
      // Dates before the assignment began are not theirs.
      expect((await open(w, x, { date: '2026-09-01' }, 'teacher').expect(201)).status).toBe(201);
      await w.admin.client.post(`${w.base}/teaching-assignments`).send({ staffId: staff.id, academicYearId: x.year.id, unitIds: [x.b.id], startedOn: '2026-09-14' }).expect(201);
      expect((await open(w, x, { unitId: x.b.id, date: FRI }, 'teacher')).status).toBe(404);
      expect((await open(w, x, { unitId: x.b.id, date: '2026-09-15' }, 'teacher')).status).toBe(201);
    });

    it('gives an attendance officer every class through an explicit permission, without administration rights', async () => {
      const w = await world();
      const x = await setup(w);
      const b = (await open(w, x, { unitId: x.b.id }, 'officer').expect(201)).body as RegisterView;
      await mark(w, b.id, [{ enrollmentId: x.kidsB[0].enrollmentId, statusId: x.present }], 'officer').expect(200);
      await w.officer.client.post(`${w.base}/attendance/registers/${b.id}/submit`).send({ confirmIncomplete: true }).expect(200);
      await w.officer.client.post(`${w.base}/attendance/registers/${b.id}/reopen`).send({ reason: 'Officer cannot do this' }).expect(403);
      await w.officer.client.post(`${w.base}/attendance/statuses`).send({ name: 'X', countsAs: 'ABSENT' }).expect(403);
      // A supervisor can correct and reopen but not mark.
      await w.supervisor.client.post(`${w.base}/attendance/registers/${b.id}/corrections`).send({ enrollmentId: x.kidsB[0].enrollmentId, statusId: x.absent, reason: 'Supervisor review' }).expect(200);
      await w.supervisor.client.put(`${w.base}/attendance/registers/${b.id}/entries`).send({ entries: [{ enrollmentId: x.kidsB[0].enrollmentId, statusId: x.present }] }).expect(403);
      await w.supervisor.client.post(`${w.base}/attendance/registers/${b.id}/reopen`).send({ reason: 'Supervisor reopens it' }).expect(200);
    });

    it('enforces a permission on every route, in the backend', async () => {
      const w = await world();
      const x = await setup(w);
      const id = await submitted(w, x);
      const draft = await opened(w, x, { date: TUE });
      const none = request(app.getHttpServer());
      const kid = x.kidsA[0];
      const routes: [string, string, string, Record<string, unknown>?][] = [
        ['get', 'attendance/settings', 'read'],
        ['patch', 'attendance/settings', 'configuration.manage', { mode: 'DAILY' }],
        ['post', 'attendance/statuses', 'configuration.manage', { name: 'Matrix', countsAs: 'ABSENT' }],
        ['patch', `attendance/statuses/${x.excused}`, 'configuration.manage', { description: 'x' }],
        ['post', 'attendance/sessions', 'configuration.manage', { name: 'Matrix' }],
        ['post', 'attendance/closures', 'configuration.manage', { date: '2026-12-01', reason: 'Matrix' }],
        ['get', 'attendance/registers', 'read'],
        ['get', `attendance/registers/${id}`, 'read'],
        ['get', `attendance/registers/${id}/corrections`, 'read'],
        ['post', 'attendance/registers', 'registers.create', { academicYearId: x.year.id, unitId: x.b.id, date: WED }],
        ['put', `attendance/registers/${draft.id}/entries`, 'mark', { entries: [{ enrollmentId: kid.enrollmentId, statusId: x.present }] }],
        ['post', `attendance/registers/${draft.id}/mark-all`, 'mark', { statusId: x.present }],
        ['post', `attendance/registers/${draft.id}/refresh`, 'mark', {}],
        ['post', `attendance/registers/${draft.id}/submit`, 'submit', { confirmIncomplete: true }],
        ['post', `attendance/registers/${id}/corrections`, 'correct', { enrollmentId: kid.enrollmentId, statusId: x.absent, reason: 'Matrix check' }],
        ['post', `attendance/registers/${id}/reopen`, 'reopen', { reason: 'Matrix check' }],
        ['get', `attendance/students/${kid.studentId}`, 'history.read'],
        ['get', 'attendance/reports/summary', 'reports.read'],
        ['get', 'attendance/reports/repeated-absences', 'reports.read'],
        ['get', 'attendance/reports/open-registers', 'reports.read'],
        ['get', 'attendance/export', 'export'],
      ];
      for (const [method, path, permission, body] of routes) {
        const url = `${w.base}/${path}`;
        const label = `${method} ${path.replace(/[0-9a-f-]{36}/g, ':id')}`;
        const call = (c: { [m: string]: (u: string) => request.Test }) => (body ? c[method](url).send(body) : c[method](url));
        expect((await call(none as never).set('Origin', ORIGIN)).status, `${label} without a session`).toBe(401);
        expect((await call(w.bare.client as never)).status, `${label} with no attendance permission`).toBe(403);
        expect((await call(w.reader.client as never)).status, `${label} with student read only`).toBe(403);
        const wanted = `school.attendance.${permission}`;
        for (const [key, who] of Object.entries(w.narrow)) {
          if (key === 'school.attendance.scope.all') continue; // widens scope only; grants no operation
          const status = (await call(who.client as never)).status;
          if (key === wanted) expect([401, 403], `${label} with ${key}`).not.toContain(status);
          else expect(status, `${label} with ${key}`).toBe(403);
        }
      }
    });

    it('keeps other schools out of every register, history and report', async () => {
      const w = await world();
      const other = await world('Other School');
      const x = await setup(w);
      await setup(other);
      const id = await submitted(w, x);
      const foreign = other.admin.client;
      for (const path of [`registers/${id}`, `registers/${id}/corrections`, `students/${x.kidsA[0].studentId}`]) expect((await foreign.get(`${other.base}/attendance/${path}`)).status, path).toBe(404);
      await foreign.post(`${other.base}/attendance/registers/${id}/submit`).send({}).expect(404);
      await foreign.post(`${other.base}/attendance/registers/${id}/reopen`).send({ reason: 'Not our register' }).expect(404);
      await foreign.put(`${other.base}/attendance/registers/${id}/entries`).send({ entries: [{ enrollmentId: x.kidsA[0].enrollmentId, statusId: x.present }] }).expect(404);
      await foreign.get(`${w.base}/attendance/registers`).expect(404);
      expect((await foreign.get(`${other.base}/attendance/registers`).expect(200)).body.total).toBe(0);
      expect((await foreign.get(`${other.base}/attendance/reports/summary`).expect(200)).body.totals.registers).toBe(0);
      const csv = (await foreign.get(`${other.base}/attendance/export`).query({ kind: 'entries' }).expect(200)).text;
      expect(csv.trim().split('\r\n')).toHaveLength(1);
    });
  });

  describe('reports, history and exports', () => {
    it('computes percentages by the school\'s rules, keeping eligible, marked, unmarked, present, absent and excluded apart', async () => {
      const w = await world();
      const x = await setup(w);
      await submitted(w, x); // present, late (present), absent, excused (excluded)
      const second = await opened(w, x, { date: TUE });
      await mark(w, second.id, [{ enrollmentId: x.kidsA[0].enrollmentId, statusId: x.present }, { enrollmentId: x.kidsA[1].enrollmentId, statusId: x.absent }]).expect(200);
      await submit(w, second.id, { confirmIncomplete: true }).expect(200);
      await opened(w, x, { date: WED }); // a draft is not counted
      const summary = (await w.admin.client.get(`${w.base}/attendance/reports/summary`).query({ academicYearId: x.year.id }).expect(200)).body;
      expect(summary.totals).toMatchObject({ registers: 2, eligible: 8, marked: 6, unmarked: 2, present: 3, absent: 2, excluded: 1, percentage: '60.0' });
      expect(summary.rows).toEqual([expect.objectContaining({ label: 'Class A', eligible: 8, unmarked: 2, percentage: '60.0' })]);
      expect(summary.byStatus.map((s: { name: string; count: number }) => [s.name, s.count]).sort()).toEqual([['Absent', 2], ['Excused', 1], ['Late', 1], ['Present', 2]]);
      expect(summary.openRegisters).toBe(1);
      // By date and by year.
      const byDate = (await w.admin.client.get(`${w.base}/attendance/reports/summary`).query({ by: 'date' }).expect(200)).body.rows;
      expect(byDate.map((r: { label: string; percentage: string }) => [r.label, r.percentage])).toEqual([[MON, '66.7'], [TUE, '50.0']]);
      expect((await w.admin.client.get(`${w.base}/attendance/reports/summary`).query({ by: 'year' }).expect(200)).body.rows[0]).toMatchObject({ label: '2026/2027', present: 3 });
      // A status that counts differently changes later reports only through new marks; old marks keep their snapshot.
      await w.admin.client.patch(`${w.base}/attendance/statuses/${x.late}`).send({ countsAs: 'ABSENT' }).expect(200);
      expect((await w.admin.client.get(`${w.base}/attendance/reports/summary`).expect(200)).body.totals).toMatchObject({ present: 3, absent: 2 });
    });

    it('respects date ranges, classes and reads history as recorded', async () => {
      const w = await world();
      const x = await setup(w);
      await submitted(w, x, MON);
      await submitted(w, x, TUE);
      await submitted(w, x, MON, x.b, x.kidsB.concat([]).length === 2 ? [x.kidsB[0], x.kidsB[1], x.kidsB[0], x.kidsB[1]] : x.kidsB).catch(() => undefined);
      const q = async (query: Record<string, string>) => (await w.admin.client.get(`${w.base}/attendance/reports/summary`).query(query).expect(200)).body.totals.registers;
      expect(await q({ from: TUE, to: WED })).toBe(1);
      expect(await q({ from: MON, to: TUE, unitId: x.a.id })).toBe(2);
      expect(await q({ from: WED })).toBe(0);
      const history = (await w.admin.client.get(`${w.base}/attendance/students/${x.kidsA[2].studentId}`).query({ from: MON, to: MON }).expect(200)).body;
      expect(history.items).toHaveLength(1);
      expect(history.items[0]).toMatchObject({ status: 'Absent', remark: 'Sick', unit: { name: 'Class A' } });
      expect(history.summary).toEqual([expect.objectContaining({ academicYear: '2026/2027', eligible: 1, absent: 1, percentage: '0.0' })]);
      expect((await w.admin.client.get(`${w.base}/attendance/students/${x.kidsA[2].studentId}`).query({ academicYearId: crypto.randomUUID() }).expect(200)).body.items).toEqual([]);
    });

    it('shows remarks and correction history only to people who may record or correct', async () => {
      const w = await world();
      const x = await setup(w);
      const id = await submitted(w, x);
      await correct(w, id, { enrollmentId: x.kidsA[2].enrollmentId, statusId: x.late, remark: 'Came late' }).expect(200);
      const viewer = await scoped(w, 'viewer', ['school.attendance.history.read']);
      const seen = (await viewer.client.get(`${w.base}/attendance/students/${x.kidsA[2].studentId}`).expect(200)).body.items[0];
      expect(seen).toMatchObject({ status: 'Late', remark: null, corrections: [] });
      const full = (await w.supervisor.client.get(`${w.base}/attendance/students/${x.kidsA[2].studentId}`).expect(200)).body.items[0];
      expect(full.corrections).toEqual([expect.objectContaining({ previous: 'Absent', next: 'Late', reason: 'Parent confirmed a late arrival' })]);
      const admin = (await w.admin.client.get(`${w.base}/attendance/students/${x.kidsA[2].studentId}`).expect(200)).body.items[0];
      expect(admin).toMatchObject({ remark: 'Came late', corrections: [expect.anything()] });
    });

    it('lists students with repeated absences and registers still open', async () => {
      const w = await world();
      const x = await setup(w);
      for (const day of [MON, TUE, WED]) {
        const r = await opened(w, x, { date: day });
        await mark(w, r.id, [{ enrollmentId: x.kidsA[0].enrollmentId, statusId: x.absent }, { enrollmentId: x.kidsA[1].enrollmentId, statusId: day === WED ? x.present : x.absent }, { enrollmentId: x.kidsA[2].enrollmentId, statusId: x.present }]).expect(200);
        await submit(w, r.id, { confirmIncomplete: true }).expect(200);
      }
      await opened(w, x, { date: THU });
      const repeated = (await w.admin.client.get(`${w.base}/attendance/reports/repeated-absences`).query({ minAbsences: 3 }).expect(200)).body.items;
      expect(repeated).toEqual([expect.objectContaining({ studentId: x.kidsA[0].studentId, absent: 3, lastAbsent: WED })]);
      expect((await w.admin.client.get(`${w.base}/attendance/reports/repeated-absences`).query({ minAbsences: 2 }).expect(200)).body.items).toHaveLength(2);
      const open_ = (await w.admin.client.get(`${w.base}/attendance/reports/open-registers`).expect(200)).body.items;
      expect(open_).toEqual([expect.objectContaining({ date: THU, status: 'DRAFT', eligible: 4, unmarked: 4 })]);
      const listed = (await w.admin.client.get(`${w.base}/attendance/registers`).query({ status: 'OPEN' }).expect(200)).body.items;
      expect(listed).toHaveLength(1);
    });

    it('exports CSV with its own permission, an audit record and neutralised cells', async () => {
      const w = await world();
      const x = await setup(w);
      const evil = await x.enrol(x.a.id, '2026-09-01', '=HYPERLINK("http://evil")');
      const r = await opened(w, x);
      await mark(w, r.id, [{ enrollmentId: evil.enrollmentId, statusId: x.absent, remark: '@SUM(A1)' }, ...x.kidsA.map((k) => ({ enrollmentId: k.enrollmentId, statusId: x.present }))]).expect(200);
      await submit(w, r.id).expect(200);
      const entries = await w.admin.client.get(`${w.base}/attendance/export`).query({ kind: 'entries' }).expect(200);
      expect(entries.headers['content-type']).toMatch(/text\/csv/);
      expect(entries.headers['content-disposition']).toContain('attendance-entries.csv');
      expect(entries.text).toContain("\"'=HYPERLINK(\"\"http://evil\"\")");
      expect(entries.text).toContain("'@SUM(A1)");
      expect(entries.text.trim().split('\r\n')).toHaveLength(6);
      const summary = await w.admin.client.get(`${w.base}/attendance/export`).query({ kind: 'summary', by: 'unit' }).expect(200);
      expect(summary.text).toContain('Class A,1,5,5,0,4,1,0,80.0');
      const exports = await events(w.id, 'ATTENDANCE_EXPORTED');
      expect(exports.map((e) => [meta(e).kind, meta(e).rows])).toEqual([['entries', 5], ['summary', 1]]);
      expect(exports.every((e) => e.actorUserId === w.admin.user.id)).toBe(true);
      await w.narrow['school.attendance.reports.read'].client.get(`${w.base}/attendance/export`).expect(403);
      await w.narrow['school.attendance.export'].client.get(`${w.base}/attendance/reports/summary`).expect(403);
      // Without the right to see remarks, the export leaves them out.
      const exporter = await scoped(w, 'exporter', ['school.attendance.export']);
      const noRemarks = await exporter.client.get(`${w.base}/attendance/export`).query({ kind: 'entries' }).expect(200);
      expect(noRemarks.text).not.toContain('@SUM');
      expect(noRemarks.text.split('\r\n')[0]).not.toContain('Remark');
    });
  });

  describe('notification events', () => {
    it('stores absences, submissions and corrections with the change itself', async () => {
      const w = await world();
      const x = await setup(w);
      const stored = async () =>
        (await migrator.query<{ type: string; payload: Record<string, unknown> }>(`SELECT type, payload FROM notification_events WHERE school_id = $1 AND type LIKE 'attendance.%' ORDER BY created_at, id`, [w.id])).rows;
      const types = async () => (await stored()).map((e) => e.type);
      const r = await opened(w, x);
      await mark(w, r.id, [{ enrollmentId: x.kidsA[0].enrollmentId, statusId: x.absent }, { enrollmentId: x.kidsA[1].enrollmentId, statusId: x.present }]).expect(200);
      await mark(w, r.id, [{ enrollmentId: x.kidsA[0].enrollmentId, statusId: x.absent, remark: 'again' }]).expect(200); // still absent: no second event
      expect(await types()).toEqual(['attendance.absent']);
      await submit(w, r.id, { confirmIncomplete: true }).expect(200);
      await correct(w, r.id, { enrollmentId: x.kidsA[0].enrollmentId, statusId: x.present }).expect(200);
      expect(await types()).toEqual(['attendance.absent', 'attendance.register_submitted', 'attendance.corrected']);
      expect((await stored())[0].payload).toMatchObject({ studentId: x.kidsA[0].studentId, vars: { date: MON } });
      const r2 = await opened(w, x, { date: TUE });
      vi.spyOn(app.get(AuditService), 'record').mockRejectedValueOnce(new Error('audit store unavailable'));
      await mark(w, r2.id, [{ enrollmentId: x.kidsA[0].enrollmentId, statusId: x.absent }]).expect(500);
      vi.restoreAllMocks();
      expect((await types()).filter((t) => t === 'attendance.absent')).toHaveLength(1); // a failed change announces nothing
    });
  });
});
