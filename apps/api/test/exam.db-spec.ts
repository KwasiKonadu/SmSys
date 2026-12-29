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
const EXAM_PERMISSIONS = ALL_SCHOOL.filter((k) => k.startsWith('school.exams.'));
const TEACHER = ['school.profile.read', 'school.exams.read', 'school.exams.scores.enter', 'school.exams.results.review', 'school.exams.history.read', 'school.exams.reports.read'];
const READER = ['school.profile.read', 'school.students.read', 'school.academic.read'];

const BANDS = [
  { label: 'F', description: 'Fail', minScore: 0, gradePoints: 0, remark: 'Needs support' },
  { label: 'D', minScore: 40, gradePoints: 1 },
  { label: 'C', minScore: 50, gradePoints: 2 },
  { label: 'B', minScore: 60, gradePoints: 3 },
  { label: 'A', description: 'Excellent', minScore: 75, gradePoints: 4, remark: 'Outstanding' },
];

describe('Examinations, grading and results', () => {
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
    for (const key of EXAM_PERMISSIONS) narrow[key] = await person(key.replace(/\W/g, ''), ['school.profile.read', key]);
    return {
      id: school.id, base: `/schools/${school.id}`, admin: await person('admin', ALL_SCHOOL), reader: await person('reader', READER), bare: await person('bare', ['school.profile.read']), narrow,
      teacher: await person('teacher', TEACHER), classTeacher: await person('classteacher', [...TEACHER, 'school.exams.results.approve', 'school.exams.results.finalize', 'school.exams.results.correct']), officer: await person('officer', [...TEACHER, 'school.exams.scope.all']),
      approver: await person('approver', ['school.profile.read', 'school.exams.read', 'school.exams.results.approve', 'school.exams.results.finalize', 'school.exams.results.correct', 'school.exams.scope.all', 'school.exams.history.read']),
    };
  }
  type World = Awaited<ReturnType<typeof world>>;
  type Who = 'admin' | 'teacher' | 'classTeacher' | 'officer' | 'approver';

  const events = (schoolId: string, type: string) => prisma.auditEvent.findMany({ where: { schoolId, type: type as never }, orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }] });
  const meta = (e: { metadata: unknown }) => e.metadata as Record<string, unknown>;
  let seq = 0;

  /**
   * An active year with two periods, a grade with classes 1A and 1B under it, Mathematics and English offered at the
   * grade, a grading system, and four students in 1A and one in 1B enrolled from the start of the year.
   */
  async function setup(w: World, label = '') {
    const c = w.admin.client;
    const year = (await c.post(`${w.base}/academic-years`).send({ name: label ? `Parallel year${label}` : '2026/2027', startDate: '2026-09-01', endDate: '2027-07-31' }).expect(201)).body;
    await c.post(`${w.base}/academic-years/${year.id}/activate`).send({}).expect(200);
    const term1 = (await c.post(`${w.base}/academic-years/${year.id}/periods`).send({ name: 'Term 1', startDate: '2026-09-01', endDate: '2026-12-15' }).expect(201)).body;
    const term2 = (await c.post(`${w.base}/academic-years/${year.id}/periods`).send({ name: 'Term 2', startDate: '2027-01-05', endDate: '2027-04-10' }).expect(201)).body;
    const gradeKind = (await c.post(`${w.base}/structure/kinds`).send({ name: `Grade${label}`, rank: label ? 2 : 1 }).expect(201)).body;
    const classKind = (await c.post(`${w.base}/structure/kinds`).send({ name: `Class${label}`, yearScoped: true, rank: label ? 6 : 5 }).expect(201)).body;
    const grade = (await c.post(`${w.base}/structure/units`).send({ kindId: gradeKind.id, name: `Grade 1${label}` }).expect(201)).body;
    const a = (await c.post(`${w.base}/structure/units`).send({ kindId: classKind.id, name: `1A${label}`, academicYearId: year.id, parentIds: [grade.id] }).expect(201)).body;
    const b = (await c.post(`${w.base}/structure/units`).send({ kindId: classKind.id, name: `1B${label}`, academicYearId: year.id, parentIds: [grade.id] }).expect(201)).body;
    const maths = (await c.post(`${w.base}/subjects`).send({ name: `Mathematics${label}` }).expect(201)).body;
    const english = (await c.post(`${w.base}/subjects`).send({ name: `English${label}` }).expect(201)).body;
    for (const s of [maths, english]) await c.post(`${w.base}/subjects/${s.id}/offerings`).send({ unitIds: [grade.id] }).expect(201);
    const grading = (await c.post(`${w.base}/exams/grading-systems`).send({ name: `Percent${label}`, description: 'Standard', bands: BANDS }).expect(201)).body;
    const enrol = async (unitId: string, first = `Kid${seq + 1}`, enrolledOn = '2026-09-01') => {
      const n = ++seq;
      const s = (await c.post(`${w.base}/students`).send({ firstName: first, lastName: 'Mensah', admissionNumber: `E-${n}` }).expect(201)).body;
      const e = (await c.post(`${w.base}/students/${s.id}/enrollments`).send({ academicYearId: year.id, unitId, enrolledOn }).expect(201)).body;
      return { studentId: s.id as string, enrollmentId: e.id as string, name: `${first} Mensah` };
    };
    const kidsA = [await enrol(a.id, 'Ama'), await enrol(a.id, 'Kofi'), await enrol(a.id, 'Esi'), await enrol(a.id, 'Yaw')];
    const kidsB = [await enrol(b.id, 'Efua')];
    return { year, term1, term2, grade, a, b, maths, english, grading, enrol, kidsA, kidsB };
  }
  type Setup = Awaited<ReturnType<typeof setup>>;

  interface ExamView { id: string; status: string; components: { id: string; name: string }[]; problems: string[] }
  /** An examination in Term 1 for the whole grade, with a class assessment (30%, out of 40) and an exam (70%, out of 100). */
  async function exam(w: World, x: Setup, over: Record<string, unknown> = {}, activate = true) {
    const c = w.admin.client;
    const body = { academicYearId: x.year.id, academicPeriodId: x.term1.id, name: 'End of term 1', gradingSystemId: x.grading.id, absentPolicy: 'INCOMPLETE', unitIds: [x.grade.id], subjectIds: [], ...over };
    const made = (await c.post(`${w.base}/exams/examinations`).send(body).expect(201)).body as ExamView;
    if (!over.copyComponentsFrom) {
      await c.post(`${w.base}/exams/examinations/${made.id}/components`).send({ name: 'Class assessment', maxScore: 40, weight: 30 }).expect(201);
      await c.post(`${w.base}/exams/examinations/${made.id}/components`).send({ name: 'Examination', maxScore: 100, weight: 70 }).expect(201);
    }
    if (activate) await c.post(`${w.base}/exams/examinations/${made.id}/activate`).send({}).expect(200);
    return (await c.get(`${w.base}/exams/examinations/${made.id}`).expect(200)).body as ExamView;
  }

  const entries = (cid: { ca: string; ex: string }, rows: [string, string | number, string | number][]) =>
    rows.flatMap(([enrollmentId, ca, ex]) =>
      ([['ca', ca], ['ex', ex]] as const).map(([k, v]) => ({
        enrollmentId, componentId: cid[k],
        ...(v === 'A' ? { state: 'ABSENT' } : v === 'E' ? { state: 'EXEMPT' } : v === '-' ? { state: 'NOT_ENTERED' } : { state: 'ENTERED', score: v }),
      })));
  const ids = (e: ExamView) => ({ ca: e.components.find((x) => x.name === 'Class assessment')!.id, ex: e.components.find((x) => x.name === 'Examination')!.id });
  const put = (w: World, e: ExamView, x: Setup, rows: unknown[], subject = x.maths, unit = x.a, who: Who = 'admin') =>
    w[who].client.put(`${w.base}/exams/examinations/${e.id}/scores`).send({ subjectId: subject.id, unitId: unit.id, entries: rows });
  const step = (w: World, e: ExamView, x: Setup, action: string, subject = x.maths, unit = x.a, who: Who = 'admin', extra: Record<string, unknown> = {}) =>
    w[who].client.post(`${w.base}/exams/examinations/${e.id}/results/${action}`).send({ subjectId: subject.id, unitId: unit.id, ...extra });
  const batch = async (w: World, e: ExamView, x: Setup, subject = x.maths, unit = x.a) =>
    (await w.admin.client.get(`${w.base}/exams/examinations/${e.id}/results`).query({ subjectId: subject.id, unitId: unit.id }).expect(200)).body as { counts: Record<string, number>; problems: string[]; results: { id: string; name: string; status: string; total: string | null; grade: string | null; stale: boolean; reasons: string[]; enrollmentId: string }[] };

  /** Everyone in 1A scored for Mathematics: Ama 78.50 (A), Kofi 93.00 (A), Esi 35.50 (F), Yaw 53.50 (C). */
  async function scored(w: World, x: Setup, e: ExamView) {
    const k = x.kidsA.map((s) => s.enrollmentId);
    await put(w, e, x, entries(ids(e), [[k[0], 30, 80], [k[1], 40, 90], [k[2], 10, 40], [k[3], 20, 55]])).expect(200);
  }
  const finalizedBatch = async (w: World, x: Setup, e: ExamView) => {
    await scored(w, x, e);
    await step(w, e, x, 'calculate').expect(200);
    await step(w, e, x, 'review').expect(200);
    await step(w, e, x, 'approve').expect(200);
    await step(w, e, x, 'finalize').expect(200);
    return batch(w, e, x);
  };

  describe('configuration', () => {
    it('keeps school-defined assessment categories and different grading systems, with the school\'s own terminology', async () => {
      const w = await world();
      const c = w.admin.client;
      await c.post(`${w.base}/exams/categories`).send({ name: 'Continuous assessment', description: 'Marked through the term' }).expect(201);
      await c.post(`${w.base}/exams/categories`).send({ name: 'continuous ASSESSMENT' }).expect(409);
      await c.post(`${w.base}/exams/categories`).send({ name: '' }).expect(400);
      expect((await c.get(`${w.base}/exams/categories`).expect(200)).body.items).toHaveLength(1);
      const letters = (await c.post(`${w.base}/exams/grading-systems`).send({ name: 'Letters', bands: BANDS }).expect(201)).body;
      const points = (await c.post(`${w.base}/exams/grading-systems`).send({ name: 'Honours', bands: [{ label: 'Pass', description: 'Satisfactory', minScore: 0 }, { label: 'Distinction', minScore: 70, gradePoints: 5, remark: 'Well done' }] }).expect(201)).body;
      expect(letters.current.bands.map((b: { label: string; minScore: string; maxScore: string }) => [b.label, b.minScore, b.maxScore])).toEqual([['F', '0.00', 'below 40.00'], ['D', '40.00', 'below 50.00'], ['C', '50.00', 'below 60.00'], ['B', '60.00', 'below 75.00'], ['A', '75.00', '100.00']]);
      expect(points.current.bands.map((b: { label: string }) => b.label)).toEqual(['Pass', 'Distinction']);
      await c.post(`${w.base}/exams/grading-systems`).send({ name: 'letters', bands: BANDS }).expect(409);
      expect((await events(w.id, 'GRADING_CONFIGURATION_CHANGED')).map((e) => meta(e).action)).toEqual(['system_created', 'system_created']);
    });

    it('rejects grade bands that cannot grade every score', async () => {
      const w = await world();
      const post = (bands: unknown[]) => w.admin.client.post(`${w.base}/exams/grading-systems`).send({ name: `S${++seq}`, bands });
      expect((await post([{ label: 'A', minScore: 10 }]).expect(400)).body.message[0]).toContain('lowest band must start at 0');
      expect((await post([{ label: 'A', minScore: 0 }, { label: 'B', minScore: 0 }]).expect(400)).body.message.join()).toContain('Two bands start at 0.00');
      expect((await post([{ label: 'A', minScore: 0 }, { label: 'a', minScore: 50 }]).expect(400)).body.message.join()).toContain('used twice');
      expect((await post([{ label: 'A', minScore: 0 }, { label: 'B', minScore: 100 }]).expect(400)).body.message.join()).toContain('below 100');
      await post([{ label: 'A', minScore: 0 }, { label: 'B', minScore: '12.345' }]).expect(400);
      await post([]).expect(400);
      expect(await prisma.gradingSystem.count()).toBe(0);
    });

    it('versions a grading system, keeping every earlier version as it was', async () => {
      const w = await world();
      const g = (await w.admin.client.post(`${w.base}/exams/grading-systems`).send({ name: 'Letters', bands: BANDS }).expect(201)).body;
      const v2 = (await w.admin.client.post(`${w.base}/exams/grading-systems/${g.id}/versions`).send({ bands: [{ label: 'Fail', minScore: 0 }, { label: 'Pass', minScore: 45 }], note: 'New policy' }).expect(201)).body;
      expect(v2.current).toMatchObject({ version: 2, note: 'New policy' });
      expect(v2.versions.map((v: { version: number; bands: unknown[] }) => [v.version, v.bands.length])).toEqual([[2, 2], [1, 5]]);
      await w.admin.client.patch(`${w.base}/exams/grading-systems/${g.id}`).send({ name: 'Letters (revised)', active: true }).expect(200);
      await expect(prisma.$executeRawUnsafe(`UPDATE grade_bands SET label = 'Z'`)).rejects.toThrow(/permission denied/);
      await expect(migrator.query(`UPDATE grade_bands SET label = 'Z'`)).rejects.toThrow(/cannot be changed or removed/);
      await expect(migrator.query(`DELETE FROM grading_versions`)).rejects.toThrow(/cannot be changed or removed/);
      await expect(migrator.query(`INSERT INTO grading_versions (id, school_id, grading_system_id, version, created_by_user_id) VALUES (gen_random_uuid(), $1, $2, 9, $3)`, [w.id, g.id, w.admin.user.id])).rejects.toThrow(/needs a band that starts at 0/);
    });

    it('creates examinations for a year and period with school-chosen scope, and refuses invalid arrangements', async () => {
      const w = await world();
      const other = await world('Other School');
      const x = await setup(w);
      const o = await setup(other);
      const c = w.admin.client;
      const base = { academicYearId: x.year.id, name: 'Mock', gradingSystemId: x.grading.id, unitIds: [x.grade.id] };
      const post = (over: Record<string, unknown>) => c.post(`${w.base}/exams/examinations`).send({ ...base, ...over });
      const made = (await post({ academicPeriodId: x.term1.id, description: 'Mock exams' }).expect(201)).body;
      expect(made).toMatchObject({ status: 'DRAFT', startsOn: '2026-09-01', endsOn: '2026-12-15', absentPolicy: 'INCOMPLETE', academicPeriod: { name: 'Term 1' }, units: [{ name: 'Grade 1' }] });
      await post({}).expect(409); // the same name in the same year
      await post({ name: 'Other', academicYearId: o.year.id }).expect(400);
      await post({ name: 'Other', unitIds: [o.a.id] }).expect(400);
      await post({ name: 'Other', gradingSystemId: o.grading.id }).expect(400);
      await post({ name: 'Other', academicPeriodId: o.term1.id }).expect(400);
      await post({ name: 'Other', startsOn: '2026-08-01' }).expect(400);
      await post({ name: 'Other', startsOn: '2026-12-01', endsOn: '2026-11-01' }).expect(400);
      await post({ name: 'Other', subjectIds: [o.maths.id] }).expect(400);
      await post({ name: 'Other', absentPolicy: 'MAYBE' }).expect(400);
      await w.admin.client.patch(`${w.base}/exams/grading-systems/${x.grading.id}`).send({ active: false }).expect(200);
      await post({ name: 'Other' }).expect(400); // an inactive grading system
      expect((await events(w.id, 'EXAM_CONFIGURATION_CHANGED')).map((e) => meta(e).action)).toEqual(['examination_created']);
    });

    it('validates components and weights, and activates only a usable structure', async () => {
      const w = await world();
      const x = await setup(w);
      const c = w.admin.client;
      const e = await exam(w, x, { name: 'Draft' }, false);
      const comp = (body: Record<string, unknown>) => c.post(`${w.base}/exams/examinations/${e.id}/components`).send(body);
      await comp({ name: 'Bad', maxScore: 0, weight: 10 }).expect(400);
      await comp({ name: 'Bad', maxScore: -5, weight: 10 }).expect(400);
      await comp({ name: 'Bad', maxScore: 10.123, weight: 10 }).expect(400);
      await comp({ name: 'Bad', maxScore: 10, weight: 0 }).expect(400);
      await comp({ name: 'Bad', maxScore: 10, weight: 101 }).expect(400);
      await comp({ name: 'class assessment', maxScore: 10, weight: 5 }).expect(409); // conflicting definition
      await comp({ name: 'Too much', maxScore: 10, weight: 5 }).expect(400); // would take the shared total above 100
      await comp({ name: 'Practical', maxScore: 10, weight: 5, subjectIds: [crypto.randomUUID()] }).expect(400);
      // 30 + 70 = 100 works. Removing one leaves an unusable total, which blocks activation with the reason.
      const detail = (await c.get(`${w.base}/exams/examinations/${e.id}`).expect(200)).body as ExamView;
      expect(detail.problems).toEqual([]);
      await c.delete(`${w.base}/exams/examinations/${e.id}/components/${ids(detail).ex}`).expect(200);
      const blocked = await c.post(`${w.base}/exams/examinations/${e.id}/activate`).send({}).expect(400);
      expect(blocked.body).toMatchObject({ code: 'EXAM_STRUCTURE_INVALID' });
      expect(blocked.body.problems.join()).toContain('component weights total 30.00, they must total 100');
      await comp({ name: 'Examination', maxScore: 100, weight: 70 }).expect(201);
      const active = (await c.post(`${w.base}/exams/examinations/${e.id}/activate`).send({}).expect(200)).body;
      expect(active.status).toBe('ACTIVE');
      // Once active, the structure cannot change, in the API or the database.
      await comp({ name: 'Late', maxScore: 10, weight: 1 }).expect(409);
      await c.patch(`${w.base}/exams/examinations/${e.id}`).send({ absentPolicy: 'ZERO' }).expect(409);
      await c.patch(`${w.base}/exams/examinations/${e.id}`).send({ description: 'Still editable' }).expect(200);
      await c.delete(`${w.base}/exams/examinations/${e.id}`).expect(409);
      await expect(migrator.query(`UPDATE exam_components SET weight = 10 WHERE examination_id = $1`, [e.id])).rejects.toThrow(/cannot change/);
      await expect(migrator.query(`UPDATE examinations SET absent_policy = 'ZERO' WHERE id = $1`, [e.id])).rejects.toThrow(/are fixed/);
      await expect(migrator.query(`UPDATE examinations SET status = 'DRAFT' WHERE id = $1`, [e.id])).rejects.toThrow(/cannot return to draft/);
    });

    it('lets the structure differ by subject and period, and be shared by copying', async () => {
      const w = await world();
      const x = await setup(w);
      const c = w.admin.client;
      // English has a practical; Mathematics does not. Each subject's own components total 100.
      const e = (await c.post(`${w.base}/exams/examinations`).send({ academicYearId: x.year.id, name: 'Mixed', gradingSystemId: x.grading.id, unitIds: [x.grade.id], subjectIds: [x.maths.id, x.english.id] }).expect(201)).body as ExamView;
      const add = (body: Record<string, unknown>) => c.post(`${w.base}/exams/examinations/${e.id}/components`).send(body).expect(201);
      await add({ name: 'Written', maxScore: 100, weight: 70, subjectIds: [x.english.id] });
      await add({ name: 'Practical', maxScore: 20, weight: 30, subjectIds: [x.english.id] });
      await add({ name: 'Paper', maxScore: 100, weight: 100, subjectIds: [x.maths.id] });
      expect((await c.post(`${w.base}/exams/examinations/${e.id}/activate`).send({}).expect(200)).body.status).toBe('ACTIVE');
      const sheet = async (subject: { id: string }) => (await c.get(`${w.base}/exams/examinations/${e.id}/sheet`).query({ subjectId: subject.id, unitId: x.a.id }).expect(200)).body.components.map((k: { name: string }) => k.name);
      expect(await sheet(x.maths)).toEqual(['Paper']);
      expect((await sheet(x.english)).sort((a: string, b: string) => a.localeCompare(b))).toEqual(['Practical', 'Written']);
      // A second examination in another period reuses the first one's structure.
      const copy = (await c.post(`${w.base}/exams/examinations`).send({ academicYearId: x.year.id, academicPeriodId: x.term2.id, name: 'Term 2 mixed', gradingSystemId: x.grading.id, unitIds: [x.b.id], copyComponentsFrom: e.id }).expect(201)).body as ExamView;
      expect(copy.components.map((k) => k.name).sort((a, b) => a.localeCompare(b))).toEqual(['Paper', 'Practical', 'Written']);
      expect(copy).toMatchObject({ startsOn: '2027-01-05', endsOn: '2027-04-10' });
    });
  });

  describe('score entry', () => {
    it('lists only eligible students, by enrolment dates and the class they were in at the time', async () => {
      const w = await world();
      const x = await setup(w);
      const e = await exam(w, x); // Term 1: 2026-09-01 to 2026-12-15
      await x.enrol(x.a.id, 'Later', '2026-12-20'); // joined after the term ended
      const mover = await x.enrol(x.a.id, 'Mover');
      await w.admin.client.patch(`${w.base}/enrollments/${mover.enrollmentId}`).send({ unitId: x.b.id }).expect(200); // changed class today, after the term
      const names = async (ex: ExamView, unit: { id: string }) => (await w.admin.client.get(`${w.base}/exams/examinations/${ex.id}/sheet`).query({ subjectId: x.maths.id, unitId: unit.id }).expect(200)).body.students.map((s: { name: string }) => s.name);
      const a1 = await names(e, x.a);
      expect(a1).toContain('Mover Mensah'); // read as the class they were in for Term 1
      expect(a1).not.toContain('Later Mensah');
      expect(await names(e, x.b)).not.toContain('Mover Mensah');
      // A student who left before Term 2 began is not in Term 2; one who changed class before the reference date is in the new class.
      const left = await x.enrol(x.b.id, 'Leaver');
      await w.admin.client.post(`${w.base}/enrollments/${left.enrollmentId}/end`).send({ outcome: 'WITHDRAW', endedOn: '2026-12-10' }).expect(200);
      const e2 = await exam(w, x, { name: 'Term 2 exam', academicPeriodId: x.term2.id, copyComponentsFrom: e.id }, false);
      await w.admin.client.post(`${w.base}/exams/examinations/${e2.id}/activate`).send({}).expect(200);
      const b2 = await names(e2, x.b);
      expect(b2).toContain('Mover Mensah');
      expect(b2).not.toContain('Leaver Mensah');
      expect(await names(e2, x.a)).not.toContain('Mover Mensah');
    });

    it('records scores, absence and exemption separately from "not entered", and never stores a missing score as zero', async () => {
      const w = await world();
      const x = await setup(w);
      const e = await exam(w, x);
      const k = x.kidsA.map((s) => s.enrollmentId);
      const sheet = await put(w, e, x, entries(ids(e), [[k[0], 30, 80], [k[1], 'A', 55], [k[2], 'E', 60]])).expect(200);
      const by = (name: string) => sheet.body.students.find((s: { name: string }) => s.name === name).scores;
      expect(by('Ama Mensah')).toEqual({ [ids(e).ca]: { state: 'ENTERED', score: '30.00' }, [ids(e).ex]: { state: 'ENTERED', score: '80.00' } });
      expect(by('Kofi Mensah')[ids(e).ca]).toEqual({ state: 'ABSENT', score: null });
      expect(by('Esi Mensah')[ids(e).ca]).toEqual({ state: 'EXEMPT', score: null });
      expect(by('Yaw Mensah')).toEqual({ [ids(e).ca]: null, [ids(e).ex]: null }); // nothing entered: no row at all
      expect(await prisma.examScore.count()).toBe(6);
      expect(await prisma.examScore.count({ where: { score: 0 } })).toBe(0);
      // A zero is a score; clearing one returns it to "not entered".
      await put(w, e, x, entries(ids(e), [[k[3], 0, '-']])).expect(200);
      expect(await prisma.examScore.count({ where: { enrollmentId: k[3], state: 'ENTERED', score: 0 } })).toBe(1);
      await put(w, e, x, entries(ids(e), [[k[3], '-', '-']])).expect(200);
      expect(await prisma.examScore.count({ where: { enrollmentId: k[3] } })).toBe(0);
      const [first] = await events(w.id, 'EXAM_SCORES_ENTERED');
      expect(first).toMatchObject({ actorUserId: w.admin.user.id });
      expect(meta(first)).toMatchObject({ changed: 6, entered: 4, absent: 1, exempt: 1 });
      expect(JSON.stringify(meta(first))).not.toMatch(/Mensah|Ama/); // no student names in the audit trail
      expect(await prisma.examScore.findFirstOrThrow({ where: { enrollmentId: k[0] } })).toMatchObject({ enteredByUserId: w.admin.user.id, updatedByUserId: w.admin.user.id, schoolId: w.id, academicYearId: x.year.id, unitId: x.a.id });
      // Saving the same thing again changes and logs nothing.
      const before = (await events(w.id, 'EXAM_SCORES_ENTERED')).length;
      await put(w, e, x, entries(ids(e), [[k[0], 30, 80]])).expect(200);
      expect((await events(w.id, 'EXAM_SCORES_ENTERED')).length).toBe(before);
    });

    it('validates every score against the component, the class and the school, and saves nothing if any entry is wrong', async () => {
      const w = await world();
      const other = await world('Other School');
      const x = await setup(w);
      const y = await setup(other);
      const e = await exam(w, x);
      const k = x.kidsA.map((s) => s.enrollmentId);
      const bad = (rows: unknown[]) => put(w, e, x, rows).expect(400);
      expect((await bad(entries(ids(e), [[k[0], 41, 50]]))).body.problems[0]).toContain('above the maximum of 40.00');
      await bad(entries(ids(e), [[k[0], -1, 50]]));
      await bad(entries(ids(e), [[k[0], 10.555, 50]]));
      await bad([{ enrollmentId: k[0], componentId: ids(e).ca, state: 'ENTERED' }]); // a score is needed
      await bad([{ enrollmentId: k[0], componentId: ids(e).ca, state: 'ABSENT', score: 5 }]);
      await bad(entries(ids(e), [[x.kidsB[0].enrollmentId, 10, 10]])); // a student of another class
      await bad(entries(ids(e), [[y.kidsA[0].enrollmentId, 10, 10]])); // another school's enrolment
      await bad([{ enrollmentId: k[0], componentId: crypto.randomUUID(), state: 'ENTERED', score: 1 }]);
      await bad([{ enrollmentId: k[0], componentId: ids(e).ca, state: 'ENTERED', score: 5 }, { enrollmentId: k[0], componentId: ids(e).ca, state: 'ENTERED', score: 6 }]);
      await bad([]);
      await bad([...entries(ids(e), [[k[1], 20, 60]]), ...entries(ids(e), [[k[0], 99, 50]])]);
      expect(await prisma.examScore.count()).toBe(0); // all or nothing
      await w.admin.client.put(`${w.base}/exams/examinations/${e.id}/scores`).send({ subjectId: y.maths.id, unitId: x.a.id, entries: entries(ids(e), [[k[0], 1, 1]]) }).expect(404);
      await w.admin.client.put(`${w.base}/exams/examinations/${e.id}/scores`).send({ subjectId: x.maths.id, unitId: y.a.id, entries: entries(ids(e), [[k[0], 1, 1]]) }).expect(404);
      // Draft and closed examinations take no scores, nor does the database accept them.
      const draft = await exam(w, x, { name: 'Draft one' }, false);
      expect((await put(w, draft, x, entries(ids(draft), [[k[0], 1, 1]])).expect(409)).body.code).toBe('EXAM_NOT_ACTIVE');
      await expect(migrator.query(`INSERT INTO exam_scores (id, school_id, examination_id, academic_year_id, component_id, subject_id, enrollment_id, student_id, unit_id, state, score, entered_by_user_id, updated_by_user_id, updated_at)
        VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, 'ENTERED', 5, $9, $9, now())`, [w.id, draft.id, x.year.id, ids(draft).ca, x.maths.id, k[0], x.kidsA[0].studentId, x.a.id, w.admin.user.id])).rejects.toThrow(/before the examination is active/);
      await expect(migrator.query(`INSERT INTO exam_scores (id, school_id, examination_id, academic_year_id, component_id, subject_id, enrollment_id, student_id, unit_id, state, score, entered_by_user_id, updated_by_user_id, updated_at)
        VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, 'ENTERED', 41, $9, $9, now())`, [w.id, e.id, x.year.id, ids(e).ca, x.maths.id, k[0], x.kidsA[0].studentId, x.a.id, w.admin.user.id])).rejects.toThrow(/above the component maximum/);
      await w.admin.client.post(`${w.base}/exams/examinations/${e.id}/close`).send({}).expect(200);
      expect((await put(w, e, x, entries(ids(e), [[k[0], 1, 1]])).expect(409)).body.code).toBe('EXAM_CLOSED');
    });

    it('keeps classes, years, periods and subjects that have examination records', async () => {
      const w = await world();
      const x = await setup(w);
      const e = await exam(w, x);
      await put(w, e, x, entries(ids(e), [[x.kidsA[0].enrollmentId, 30, 80]])).expect(200);
      expect((await w.admin.client.delete(`${w.base}/academic-periods/${x.term1.id}`).expect(409)).body.code).toBe('ACADEMIC_PERIOD_IN_USE');
      expect((await w.admin.client.delete(`${w.base}/subjects/${x.maths.id}`).expect(409)).body.code).toBe('SUBJECT_IN_USE');
      expect((await w.admin.client.delete(`${w.base}/structure/units/${x.a.id}`).expect(409)).body.code).toBe('UNIT_IN_USE');
      expect((await w.admin.client.delete(`${w.base}/academic-years/${x.year.id}`).expect(409)).body.code).toBe('ACADEMIC_YEAR_IN_USE');
    });

    it('shows how complete each sheet is', async () => {
      const w = await world();
      const x = await setup(w);
      const e = await exam(w, x);
      await put(w, e, x, entries(ids(e), [[x.kidsA[0].enrollmentId, 30, 80], [x.kidsA[1].enrollmentId, 'A', '-']])).expect(200);
      const { items } = (await w.admin.client.get(`${w.base}/exams/examinations/${e.id}/sheets`).expect(200)).body;
      const maths = items.find((i: { unit: { name: string }; subject: { name: string } }) => i.unit.name === '1A' && i.subject.name === 'Mathematics');
      expect(maths).toMatchObject({ students: 4, components: 2, expected: 8, recorded: 3, scored: 2, absent: 1, exempt: 0, notEntered: 5 });
      expect(items).toHaveLength(4); // two subjects in each of two classes
    });
  });

  describe('calculation', () => {
    it('calculates weighted totals and grades, explains them, and reports incomplete results without a total', async () => {
      const w = await world();
      const x = await setup(w);
      const e = await exam(w, x);
      const k = x.kidsA.map((s) => s.enrollmentId);
      await put(w, e, x, entries(ids(e), [[k[0], 30, 80], [k[1], 40, 90], [k[2], 10, 40], [k[3], 20, '-']])).expect(200);
      const done = (await step(w, e, x, 'calculate').expect(200)).body;
      expect(done.summary).toMatchObject({ students: 4, calculated: 4, incomplete: 1, unchanged: 0, skippedFinalized: 0 });
      const rows = Object.fromEntries(done.results.map((r: { name: string }) => [r.name, r]));
      expect(rows['Ama Mensah']).toMatchObject({ status: 'CALCULATED', total: '78.50', grade: 'A', gradeDescription: 'Excellent', gradePoints: '4.00', stale: false });
      expect(rows['Kofi Mensah']).toMatchObject({ total: '93.00', grade: 'A' });
      expect(rows['Esi Mensah']).toMatchObject({ total: '35.50', grade: 'F', gradeDescription: 'Fail' });
      expect(rows['Yaw Mensah']).toMatchObject({ status: 'INCOMPLETE', total: null, grade: null, reasons: ['Examination: score not yet entered'] });
      expect(done.problems).toEqual(['1 result(s) are incomplete']);
      // The breakdown keeps how Ama's total was made.
      const stored = await prisma.examResult.findFirstOrThrow({ where: { enrollmentId: k[0] } });
      expect(stored.breakdown).toEqual([
        expect.objectContaining({ name: 'Class assessment', state: 'ENTERED', score: '30.00', maxScore: '40.00', weight: '30.00', treatment: 'SCORED', contribution: '22.50' }),
        expect.objectContaining({ name: 'Examination', score: '80.00', weight: '70.00', contribution: '56.00' }),
      ]);
      expect(stored).toMatchObject({ unitId: x.a.id, academicYearId: x.year.id, calculatedByUserId: w.admin.user.id, absentPolicy: 'INCOMPLETE' });
      expect(stored.gradingVersionId).not.toBeNull();
      // Calculating again changes nothing; a new score does, and marks the old result out of date first.
      expect((await step(w, e, x, 'calculate').expect(200)).body.summary).toMatchObject({ calculated: 0, unchanged: 4 });
      await put(w, e, x, entries(ids(e), [[k[3], 20, 55]])).expect(200);
      expect((await prisma.examResult.findFirstOrThrow({ where: { enrollmentId: k[3] } })).stale).toBe(true);
      expect((await step(w, e, x, 'calculate').expect(200)).body.summary).toMatchObject({ calculated: 1, unchanged: 3, incomplete: 0 });
      expect((await batch(w, e, x)).results.find((r) => r.name === 'Yaw Mensah')).toMatchObject({ total: '53.50', grade: 'C', stale: false });
      expect((await events(w.id, 'EXAM_RESULTS_CALCULATED')).map((ev) => meta(ev).calculated)).toEqual([4, 0, 1]);
    });

    it('treats absence and exemption by the examination\'s policy, never as a silent zero', async () => {
      const w = await world();
      const x = await setup(w);
      const base = await exam(w, x, { name: 'Strict' });
      const zero = await exam(w, x, { name: 'Zero', absentPolicy: 'ZERO', copyComponentsFrom: base.id });
      const exclude = await exam(w, x, { name: 'Exclude', absentPolicy: 'EXCLUDE', copyComponentsFrom: base.id });
      const k = x.kidsA.map((s) => s.enrollmentId);
      for (const ex of [base, zero, exclude]) {
        await put(w, ex, x, entries(ids(ex), [[k[0], 'A', 80], [k[1], 'E', 55], [k[2], 'A', 'A'], [k[3], 30, 'E']])).expect(200);
        await step(w, ex, x, 'calculate').expect(200);
      }
      const totals = async (ex: ExamView) => Object.fromEntries((await batch(w, ex, x)).results.map((r) => [r.name.split(' ')[0], r.total]));
      // Strict: an absence is missing data, so Ama and Esi are incomplete; an exemption is left out and re-scaled.
      expect(await totals(base)).toEqual({ Ama: null, Kofi: '55.00', Esi: null, Yaw: '75.00' });
      const strict = (await batch(w, base, x)).results.find((r) => r.name.startsWith('Ama'))!;
      expect(strict.reasons[0]).toContain('absent');
      // Zero: an absence counts as zero of its weight. Excluding: it is left out like an exemption.
      expect(await totals(zero)).toEqual({ Ama: '56.00', Kofi: '55.00', Esi: '0.00', Yaw: '75.00' });
      expect(await totals(exclude)).toEqual({ Ama: '80.00', Kofi: '55.00', Esi: null, Yaw: '75.00' }); // nothing left to score for Esi
      expect((await batch(w, exclude, x)).results.find((r) => r.name.startsWith('Esi'))!.reasons[0]).toContain('No component is left to score');
      expect((await prisma.examResult.findFirstOrThrow({ where: { examinationId: zero.id, enrollmentId: k[0] } })).breakdown).toEqual([expect.objectContaining({ state: 'ABSENT', treatment: 'ZERO', contribution: '0.00' }), expect.anything()]);
    });

    it('keeps results with the grading version they were calculated with, and uses a new version only when recalculated', async () => {
      const w = await world();
      const x = await setup(w);
      const e = await exam(w, x);
      await scored(w, x, e);
      await step(w, e, x, 'calculate').expect(200);
      const v1 = (await prisma.examResult.findFirstOrThrow({ where: { examinationId: e.id } })).gradingVersionId;
      const strict = BANDS.map((b) => ({ ...b, minScore: b.label === 'A' ? 90 : b.label === 'B' ? 75 : b.minScore }));
      await w.admin.client.post(`${w.base}/exams/grading-systems/${x.grading.id}/versions`).send({ bands: strict, note: 'Stricter' }).expect(201);
      expect((await batch(w, e, x)).results.find((r) => r.name.startsWith('Ama'))).toMatchObject({ grade: 'A' }); // unchanged until recalculated
      expect((await step(w, e, x, 'calculate').expect(200)).body.summary).toMatchObject({ calculated: 4 });
      const after = await batch(w, e, x);
      expect(after.results.find((r) => r.name.startsWith('Ama'))).toMatchObject({ total: '78.50', grade: 'B' });
      expect((await prisma.examResult.findFirstOrThrow({ where: { examinationId: e.id } })).gradingVersionId).not.toBe(v1);
    });
  });

  describe('review, approval and finalization', () => {
    it('moves results through review, approval and finalization with the right permissions, recording who and when', async () => {
      const w = await world();
      const x = await setup(w);
      const e = await exam(w, x);
      const k = x.kidsA.map((s) => s.enrollmentId);
      await put(w, e, x, entries(ids(e), [[k[0], 30, 80], [k[1], 40, 90], [k[2], 10, 40], [k[3], 20, '-']])).expect(200);
      await step(w, e, x, 'calculate').expect(200);
      expect((await step(w, e, x, 'review').expect(409)).body).toMatchObject({ code: 'RESULTS_NOT_READY', problems: ['1 result(s) are incomplete'] });
      await put(w, e, x, entries(ids(e), [[k[3], 20, 55]])).expect(200);
      expect((await step(w, e, x, 'review').expect(409)).body.problems.join()).toContain('out of date'); // stale until calculated
      await step(w, e, x, 'calculate', x.maths, x.a, 'teacher').expect(404); // no teaching assignment
      await step(w, e, x, 'calculate', x.maths, x.a, 'officer').expect(200);
      await step(w, e, x, 'approve', x.maths, x.a, 'officer').expect(403); // review is not approval
      expect((await step(w, e, x, 'approve').expect(409)).body.problems[0]).toContain('not under review');
      const reviewed = (await step(w, e, x, 'review', x.maths, x.a, 'officer').expect(200)).body;
      expect(reviewed.counts).toEqual({ UNDER_REVIEW: 4 });
      await step(w, e, x, 'finalize', x.maths, x.a, 'approver').expect(409); // approval first
      const approved = (await step(w, e, x, 'approve', x.maths, x.a, 'approver').expect(200)).body;
      expect(approved.counts).toEqual({ APPROVED: 4 });
      const back = (await step(w, e, x, 'return', x.maths, x.a, 'officer', { reason: 'Re-check Esi\'s paper' }).expect(200)).body;
      expect(back.counts).toEqual({ CALCULATED: 4 });
      await step(w, e, x, 'return', x.maths, x.a, 'officer', { reason: 'No' }).expect(400);
      await step(w, e, x, 'review', x.maths, x.a, 'officer').expect(200);
      await step(w, e, x, 'approve', x.maths, x.a, 'approver').expect(200);
      await step(w, e, x, 'finalize', x.maths, x.a, 'officer').expect(403);
      const done = (await step(w, e, x, 'finalize', x.maths, x.a, 'approver').expect(200)).body;
      expect(done.counts).toEqual({ FINALIZED: 4 });
      expect(done.results[0]).toMatchObject({ calculatedBy: expect.any(String), reviewedBy: expect.stringContaining('officer'), approvedBy: expect.stringContaining('approver'), finalizedBy: expect.stringContaining('approver') });
      const row = await prisma.examResult.findFirstOrThrow({ where: { enrollmentId: k[0] } });
      expect([row.reviewedAt, row.approvedAt, row.finalizedAt].every((d) => d instanceof Date)).toBe(true);
      expect((await events(w.id, 'EXAM_RESULTS_REVIEWED')).map((ev) => meta(ev).action ?? 'review')).toEqual(['review', 'returned', 'review']);
      expect((await events(w.id, 'EXAM_RESULTS_APPROVED')).length).toBe(2);
      const [fin] = await events(w.id, 'EXAM_RESULTS_FINALIZED');
      expect(fin).toMatchObject({ actorUserId: w.approver.user.id });
      expect(meta(fin)).toMatchObject({ results: 4, subjectId: x.maths.id });
      expect((await step(w, e, x, 'finalize', x.maths, x.a, 'approver').expect(409)).body.problems[0]).toContain('nothing to move');
      // One message for each student whose results are all final (the overall result), not one for every subject.
      expect((await prisma.notificationEvent.findMany({ where: { type: 'exam.results_approved' } })).length).toBe(0);
      expect(await prisma.notificationEvent.count({ where: { type: 'exam.results_finalized' } })).toBe(await prisma.examOverallResult.count());
    });

    it('stops a finalized result changing in any other way, in the API and in the database', async () => {
      const w = await world();
      const x = await setup(w);
      const e = await exam(w, x);
      const done = await finalizedBatch(w, x, e);
      const k = x.kidsA.map((s) => s.enrollmentId);
      const problems = (await put(w, e, x, entries(ids(e), [[k[0], 5, 5]])).expect(400)).body.problems as string[];
      expect(problems[0]).toContain('finalized');
      expect((await step(w, e, x, 'calculate').expect(200)).body.summary).toMatchObject({ skippedFinalized: 4, calculated: 0 });
      expect((await batch(w, e, x)).results.map((r) => r.total)).toEqual(done.results.map((r) => r.total));
      const q = (sql: string, args: unknown[] = []) => migrator.query(sql, args);
      await expect(q(`UPDATE exam_scores SET score = 1 WHERE enrollment_id = $1 AND state = 'ENTERED'`, [k[0]])).rejects.toThrow(/only through a correction/);
      await expect(q(`DELETE FROM exam_scores WHERE enrollment_id = $1`, [k[0]])).rejects.toThrow(/cannot be added or removed/);
      await expect(q(`UPDATE exam_results SET total = 99, grade_label = 'A' WHERE enrollment_id = $1`, [k[2]])).rejects.toThrow(/only through a correction/);
      await expect(q(`UPDATE exam_results SET status = 'CALCULATED' WHERE enrollment_id = $1`, [k[2]])).rejects.toThrow(/only through a correction/);
      await expect(q(`DELETE FROM exam_results WHERE enrollment_id = $1`, [k[2]])).rejects.toThrow(/cannot be deleted/);
      await expect(prisma.examResult.update({ where: { id: done.results[0].id }, data: { total: 100 } })).rejects.toThrow();
      await expect(prisma.examScore.deleteMany({ where: { enrollmentId: k[1] } })).rejects.toThrow();
      expect((await batch(w, e, x)).results.map((r) => r.total)).toEqual(done.results.map((r) => r.total));
    });

    it('lets the database refuse skipped steps, stale approvals and results that start finalized', async () => {
      const w = await world();
      const x = await setup(w);
      const e = await exam(w, x);
      await scored(w, x, e);
      await step(w, e, x, 'calculate').expect(200);
      const q = (sql: string, args: unknown[] = []) => migrator.query(sql, args);
      await expect(q(`UPDATE exam_results SET status = 'FINALIZED', reviewed_at = now(), approved_at = now(), finalized_at = now(), reviewed_by_user_id = $1, approved_by_user_id = $1, finalized_by_user_id = $1 WHERE examination_id = $2`, [w.admin.user.id, e.id])).rejects.toThrow(/cannot move from CALCULATED to FINALIZED/);
      await expect(q(`UPDATE exam_results SET status = 'UNDER_REVIEW' WHERE examination_id = $1`, [e.id])).rejects.toThrow(/exam_results_lifecycle_check/);
      await step(w, e, x, 'review').expect(200);
      await q(`UPDATE exam_results SET stale = true WHERE examination_id = $1`, [e.id]);
      await expect(q(`UPDATE exam_results SET status = 'APPROVED', approved_at = now(), approved_by_user_id = $1 WHERE examination_id = $2`, [w.admin.user.id, e.id])).rejects.toThrow(/calculated again first/);
      await expect(q(`UPDATE exam_results SET total = 120 WHERE examination_id = $1`, [e.id])).rejects.toThrow(/exam_results_calculated_check/);
      const one = await prisma.examResult.findFirstOrThrow({ where: { examinationId: e.id } });
      await expect(q(`INSERT INTO exam_results (id, school_id, examination_id, academic_year_id, subject_id, enrollment_id, student_id, unit_id, status, absent_policy, breakdown, incomplete_reasons, calculated_by_user_id, calculated_at, updated_at, total, grade_label, grading_version_id, reviewed_at, reviewed_by_user_id, approved_at, approved_by_user_id, finalized_at, finalized_by_user_id)
        VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, 'FINALIZED', 'ZERO', '[]', '[]', $8, now(), now(), 50, 'C', $9, now(), $8, now(), $8, now(), $8)`,
        [w.id, e.id, x.year.id, x.english.id, one.enrollmentId, one.studentId, x.a.id, w.admin.user.id, one.gradingVersionId])).rejects.toThrow(/starts as incomplete or calculated/);
    });

    it('corrects a finalized result only with a reason, keeping the original values and the grading it was finalized with', async () => {
      const w = await world();
      const x = await setup(w);
      const e = await exam(w, x);
      const done = await finalizedBatch(w, x, e);
      const esi = done.results.find((r) => r.name.startsWith('Esi'))!;
      expect(esi).toMatchObject({ total: '35.50', grade: 'F' });
      // A newer, stricter grading version must not touch finalized results or their correction.
      await w.admin.client.post(`${w.base}/exams/grading-systems/${x.grading.id}/versions`).send({ bands: [{ label: 'Fail', minScore: 0 }, { label: 'Pass', minScore: 40 }] }).expect(201);
      const fix = (body: Record<string, unknown>, who: Who = 'approver') => w[who].client.post(`${w.base}/exams/results/${esi.id}/corrections`).send({ componentId: ids(e).ex, state: 'ENTERED', score: 80, reason: 'Marking error found on re-mark', ...body });
      await fix({ reason: 'oops' }).expect(400);
      await fix({ reason: undefined }).expect(400);
      await fix({ score: 101 }).expect(400);
      await fix({ state: 'ABSENT', score: 5 }).expect(400);
      await fix({ score: 40 }).expect(409); // unchanged
      await fix({ state: 'ABSENT', score: null }).expect(409); // would leave the result incomplete under this policy
      await fix({}, 'officer').expect(403);
      await fix({}, 'teacher').expect(403);
      const corrected = (await fix({}).expect(200)).body;
      expect(corrected.results.find((r: { name: string }) => r.name.startsWith('Esi'))).toMatchObject({ status: 'FINALIZED', total: '63.50', grade: 'B', correctionCount: 1, finalizedBy: expect.stringContaining('admin') });
      expect(await prisma.examResult.count({ where: { status: 'FINALIZED' } })).toBe(4);
      expect(await prisma.examScore.findFirstOrThrow({ where: { enrollmentId: x.kidsA[2].enrollmentId, componentId: ids(e).ex } })).toMatchObject({ updatedByUserId: w.approver.user.id });
      const history = await prisma.examResultCorrection.findMany();
      expect(history).toEqual([expect.objectContaining({ componentName: 'Examination', previousState: 'ENTERED', newState: 'ENTERED', reason: 'Marking error found on re-mark', correctedByUserId: w.approver.user.id })]);
      expect([history[0].previousScore?.toFixed(2), history[0].newScore?.toFixed(2), history[0].previousTotal?.toFixed(2), history[0].newTotal?.toFixed(2), history[0].previousGrade, history[0].newGrade]).toEqual(['40.00', '80.00', '35.50', '63.50', 'F', 'B']);
      const [event] = await events(w.id, 'EXAM_RESULT_CORRECTED');
      expect(meta(event)).toMatchObject({ previous: '40.00', next: '80.00', previousGrade: 'F', newGrade: 'B', reason: 'Marking error found on re-mark' });
      // The history cannot be rewritten.
      await expect(prisma.$executeRawUnsafe(`UPDATE exam_result_corrections SET reason = 'edited'`)).rejects.toThrow(/permission denied/);
      await expect(migrator.query(`DELETE FROM exam_result_corrections`)).rejects.toThrow(/cannot be changed or removed/);
      await expect(migrator.query(`INSERT INTO exam_result_corrections (id, school_id, result_id, component_id, component_name, previous_state, new_state, reason, corrected_by_user_id) VALUES (gen_random_uuid(), $1, $2, $3, 'x', 'ENTERED', 'ENTERED', 'abc', $4)`, [w.id, esi.id, ids(e).ex, w.admin.user.id])).rejects.toThrow(/exam_result_corrections_reason_check/);
      // Only finalized results are corrected.
      const other = await exam(w, x, { name: 'Other', copyComponentsFrom: e.id });
      await scored(w, x, other);
      await step(w, other, x, 'calculate').expect(200);
      const draftRow = (await batch(w, other, x)).results[0];
      expect((await w.approver.client.post(`${w.base}/exams/results/${draftRow.id}/corrections`).send({ componentId: ids(other).ex, state: 'ENTERED', score: 10, reason: 'Not final yet' }).expect(409)).body.code).toBe('RESULT_NOT_FINALIZED');
      // A correction sends no message.
      expect(await prisma.notificationEvent.findMany({ where: { type: 'exam.result_corrected' } })).toHaveLength(0);
    });
  });

  describe('access', () => {
    async function teacherOf(w: World, x: Setup, startedOn = '2026-09-01') {
      const staff = (await w.admin.client.post(`${w.base}/staff`).send({ firstName: 'Ama', lastName: 'Teacher' }).expect(201)).body;
      await w.admin.client.put(`${w.base}/staff/${staff.id}/account`).send({ userId: w.teacher.user.id }).expect(200);
      const offering = await prisma.subjectOffering.findFirstOrThrow({ where: { schoolId: w.id, subjectId: x.maths.id } });
      return { staff, assign: () => w.admin.client.post(`${w.base}/teaching-assignments`).send({ staffId: staff.id, academicYearId: x.year.id, offeringIds: [offering.id], startedOn }) };
    }

    it('lets a teacher enter and review only the subjects and classes they teach, and a designation alone grants nothing', async () => {
      const w = await world();
      const x = await setup(w);
      const e = await exam(w, x);
      const k = x.kidsA.map((s) => s.enrollmentId);
      const { assign } = await teacherOf(w, x); // a linked, active teacher with no assignment yet
      const sheets = async () => (await w.teacher.client.get(`${w.base}/exams/examinations/${e.id}/sheets`).expect(200)).body.items as { unit: { name: string }; subject: { name: string } }[];
      expect(await sheets()).toEqual([]);
      await put(w, e, x, entries(ids(e), [[k[0], 1, 1]]), x.maths, x.a, 'teacher').expect(404);
      await assign().expect(201);
      expect((await sheets()).map((s) => `${s.unit.name} ${s.subject.name}`).sort()).toEqual(['1A Mathematics', '1B Mathematics']); // the grade's offering covers both classes
      await put(w, e, x, entries(ids(e), [[k[0], 30, 80]]), x.maths, x.a, 'teacher').expect(200);
      await put(w, e, x, entries(ids(e), [[x.kidsB[0].enrollmentId, 20, 70]]), x.maths, x.b, 'teacher').expect(200);
      await put(w, e, x, entries(ids(e), [[k[0], 30, 80]]), x.english, x.a, 'teacher').expect(404); // not their subject
      await w.teacher.client.get(`${w.base}/exams/examinations/${e.id}/sheet`).query({ subjectId: x.english.id, unitId: x.a.id }).expect(404);
      await w.teacher.client.get(`${w.base}/exams/examinations/${e.id}/results`).query({ subjectId: x.english.id, unitId: x.a.id }).expect(404);
      await w.teacher.client.get(`${w.base}/exams/reports/results`).expect(200).then((r) => expect(r.body.items).toEqual([]));
      expect((await w.officer.client.get(`${w.base}/exams/examinations/${e.id}/sheets`).expect(200)).body.items).toHaveLength(4);
      await w.teacher.client.post(`${w.base}/exams/examinations`).send({ academicYearId: x.year.id, name: 'Nope', unitIds: [] }).expect(403);
    });

    it('lets the subject teacher enter and send for review, and only the class teacher approve and finalize their class', async () => {
      const w = await world();
      const x = await setup(w);
      const e = await exam(w, x);
      const { assign } = await teacherOf(w, x); // the teacher takes Mathematics
      await assign().expect(201);
      await scored(w, x, e);
      await step(w, e, x, 'calculate').expect(200);
      await step(w, e, x, 'review', x.maths, x.a, 'teacher').expect(200);
      // Teaching the subject does not let them approve their own work, even with the permission.
      await step(w, e, x, 'approve', x.maths, x.a, 'classTeacher').expect(404); // not yet the class teacher
      const staff = (await w.admin.client.post(`${w.base}/staff`).send({ firstName: 'Kojo', lastName: 'Class' }).expect(201)).body;
      await w.admin.client.put(`${w.base}/staff/${staff.id}/account`).send({ userId: w.classTeacher.user.id }).expect(200);
      await prisma.teachingAssignment.create({ data: { schoolId: w.id, staffId: staff.id, academicYearId: x.year.id, unitId: x.a.id, offeringId: null, startedOn: new Date('2026-09-01T00:00:00Z') } });
      // The class teacher sees every subject of their class and none of another class.
      const own = (await w.classTeacher.client.get(`${w.base}/exams/examinations/${e.id}/sheets`).expect(200)).body.items as { unit: { name: string } }[];
      expect(own.length).toBeGreaterThan(0);
      expect(new Set(own.map((s) => s.unit.name))).toEqual(new Set(['1A']));
      await step(w, e, x, 'approve', x.maths, x.b, 'classTeacher').expect(404);
      await step(w, e, x, 'approve', x.maths, x.a, 'classTeacher').expect(200);
      await step(w, e, x, 'finalize', x.maths, x.a, 'classTeacher').expect(200);
      // They oversee but do not enter scores for a subject they do not teach.
      await put(w, e, x, entries(ids(e), [[x.kidsA[0].enrollmentId, 1, 1]]), x.maths, x.a, 'classTeacher').expect(404);
      // The subject teacher cannot approve, finalize or send back.
      const second = await exam(w, x, { name: 'Second', copyComponentsFrom: e.id });
      await scored(w, x, second);
      await step(w, second, x, 'calculate').expect(200);
      await step(w, second, x, 'review', x.maths, x.a, 'teacher').expect(200);
      await step(w, second, x, 'approve', x.maths, x.a, 'teacher').expect(403); // lacks the permission
    });

    it('does not count assignments that had not started, had ended, or belong to inactive staff', async () => {
      const w = await world();
      const x = await setup(w);
      const e = await exam(w, x); // Term 1 ends 2026-12-15
      const { staff, assign } = await teacherOf(w, x, '2026-12-20');
      await assign().expect(201);
      await w.teacher.client.get(`${w.base}/exams/examinations/${e.id}/sheet`).query({ subjectId: x.maths.id, unitId: x.a.id }).expect(404); // began after the term
      const early = await prisma.teachingAssignment.findFirstOrThrow({ where: { staffId: staff.id } });
      await prisma.teachingAssignment.update({ where: { id: early.id }, data: { startedOn: new Date('2026-09-01T00:00:00Z') } });
      await w.teacher.client.get(`${w.base}/exams/examinations/${e.id}/sheet`).query({ subjectId: x.maths.id, unitId: x.a.id }).expect(200);
      await prisma.teachingAssignment.update({ where: { id: early.id }, data: { endedOn: new Date('2026-10-01T00:00:00Z') } });
      await w.teacher.client.get(`${w.base}/exams/examinations/${e.id}/sheet`).query({ subjectId: x.maths.id, unitId: x.a.id }).expect(404);
      await prisma.teachingAssignment.update({ where: { id: early.id }, data: { endedOn: null } });
      await prisma.staff.update({ where: { id: staff.id }, data: { status: 'INACTIVE' } });
      await w.teacher.client.get(`${w.base}/exams/examinations/${e.id}/sheet`).query({ subjectId: x.maths.id, unitId: x.a.id }).expect(404);
    });

    it('enforces a permission on every route, in the backend', async () => {
      const w = await world();
      const x = await setup(w);
      const e = await exam(w, x);
      const done = await finalizedBatch(w, x, e);
      const category = (await w.admin.client.post(`${w.base}/exams/categories`).send({ name: 'Matrix' }).expect(201)).body.items[0];
      const none = request(app.getHttpServer());
      const kid = x.kidsA[0];
      const sheet = { subjectId: x.maths.id, unitId: x.a.id };
      const routes: [string, string, string, Record<string, unknown>?, Record<string, string>?][] = [
        ['get', 'categories', 'read'], ['post', 'categories', 'manage', { name: 'M2' }], ['patch', `categories/${category.id}`, 'manage', { description: 'x' }],
        ['get', 'grading-systems', 'read'], ['post', 'grading-systems', 'grading.manage', { name: 'M', bands: [{ label: 'A', minScore: 0 }] }],
        ['get', `grading-systems/${x.grading.id}`, 'read'], ['patch', `grading-systems/${x.grading.id}`, 'grading.manage', { description: 'x' }],
        ['post', `grading-systems/${x.grading.id}/versions`, 'grading.manage', { bands: [{ label: 'A', minScore: 0 }] }],
        ['get', 'examinations', 'read'], ['post', 'examinations', 'manage', { academicYearId: x.year.id, name: 'Matrix', unitIds: [x.grade.id] }], ['get', `examinations/${e.id}`, 'read'],
        ['patch', `examinations/${e.id}`, 'manage', { description: 'x' }], ['delete', `examinations/${e.id}`, 'manage'], ['post', `examinations/${e.id}/activate`, 'manage', {}], ['post', `examinations/${e.id}/close`, 'manage', {}],
        ['post', `examinations/${e.id}/components`, 'manage', { name: 'M', maxScore: 10, weight: 5 }], ['patch', `examinations/${e.id}/components/${ids(e).ca}`, 'manage', { weight: 30 }], ['delete', `examinations/${e.id}/components/${ids(e).ca}`, 'manage'],
        ['get', `examinations/${e.id}/sheets`, 'read'], ['get', `examinations/${e.id}/sheet`, 'read', undefined, sheet], ['put', `examinations/${e.id}/scores`, 'scores.enter', { ...sheet, entries: entries(ids(e), [[kid.enrollmentId, 1, 1]]) }],
        ['get', `examinations/${e.id}/results`, 'read', undefined, sheet], ['post', `examinations/${e.id}/results/calculate`, 'results.review', sheet], ['post', `examinations/${e.id}/results/review`, 'results.review', sheet],
        ['post', `examinations/${e.id}/results/return`, 'results.review', { ...sheet, reason: 'Matrix check' }], ['post', `examinations/${e.id}/results/approve`, 'results.approve', sheet], ['post', `examinations/${e.id}/results/finalize`, 'results.finalize', sheet],
        ['post', `results/${done.results[0].id}/corrections`, 'results.correct', { componentId: ids(e).ex, state: 'ENTERED', score: 81, reason: 'Matrix check' }],
        ['get', `students/${kid.studentId}`, 'history.read'], ['get', 'reports/results', 'reports.read'], ['get', 'reports/summary', 'reports.read'], ['get', 'reports/missing-scores', 'reports.read'], ['get', 'export', 'export'],
      ];
      for (const [method, path, permission, body, query] of routes) {
        const url = `${w.base}/exams/${path}`;
        const label = `${method} ${path.replace(/[0-9a-f-]{36}/g, ':id')}`;
        const call = (c: { [m: string]: (u: string) => request.Test }) => {
          let r = c[method](url);
          if (query) r = r.query(query);
          return body ? r.send(body) : r;
        };
        expect((await call(none as never).set('Origin', ORIGIN)).status, `${label} without a session`).toBe(401);
        expect((await call(w.bare.client as never)).status, `${label} with no exam permission`).toBe(403);
        expect((await call(w.reader.client as never)).status, `${label} with student read only`).toBe(403);
        const wanted = `school.exams.${permission}`;
        for (const [key, who] of Object.entries(w.narrow)) {
          if (key === 'school.exams.scope.all') continue;
          const status = (await call(who.client as never)).status;
          if (key === wanted) expect([401, 403], `${label} with ${key}`).not.toContain(status);
          else expect(status, `${label} with ${key}`).toBe(403);
        }
      }
    });

    it('keeps other schools out of every examination, sheet, result, history and report', async () => {
      const w = await world();
      const other = await world('Other School');
      const x = await setup(w);
      await setup(other);
      const e = await exam(w, x);
      const done = await finalizedBatch(w, x, e);
      const f = other.admin.client;
      const sheet = { subjectId: x.maths.id, unitId: x.a.id };
      for (const path of [`examinations/${e.id}`, `grading-systems/${x.grading.id}`]) expect((await f.get(`${other.base}/exams/${path}`)).status, path).toBe(404);
      for (const path of [`examinations/${e.id}/sheet`, `examinations/${e.id}/results`]) expect((await f.get(`${other.base}/exams/${path}`).query(sheet)).status, path).toBe(404);
      expect((await f.get(`${other.base}/exams/examinations/${e.id}/sheets`)).status).toBe(404);
      expect((await f.get(`${other.base}/exams/students/${x.kidsA[0].studentId}`)).status).toBe(404);
      expect((await f.put(`${other.base}/exams/examinations/${e.id}/scores`).send({ ...sheet, entries: entries(ids(e), [[x.kidsA[0].enrollmentId, 1, 1]]) })).status).toBe(404);
      expect((await f.post(`${other.base}/exams/examinations/${e.id}/results/finalize`).send(sheet)).status).toBe(404);
      expect((await f.post(`${other.base}/exams/results/${done.results[0].id}/corrections`).send({ componentId: ids(e).ex, state: 'ENTERED', score: 1, reason: 'Not our result' })).status).toBe(404);
      await f.get(`${w.base}/exams/examinations`).expect(404);
      expect((await f.get(`${other.base}/exams/examinations`).expect(200)).body.items).toEqual([]);
      expect((await f.get(`${other.base}/exams/reports/results`).expect(200)).body.total).toBe(0);
      expect((await f.get(`${other.base}/exams/export`).expect(200)).text.trim().split('\r\n')).toHaveLength(1);
    });
  });

  describe('concurrency and audit', () => {
    it('serialises simultaneous score entry, calculation, approval and finalization', async () => {
      const w = await world();
      const x = await setup(w);
      const e = await exam(w, x);
      const kid = x.kidsA[0].enrollmentId;
      const writes = await Promise.all([10, 20, 30, 35, 40, 5].map((score) => put(w, e, x, entries(ids(e), [[kid, score, 50]]))));
      expect(writes.every((r) => r.status === 200)).toBe(true);
      expect(await prisma.examScore.count({ where: { enrollmentId: kid } })).toBe(2);
      await scored(w, x, e);
      const calcs = await Promise.all([1, 2, 3].map(() => step(w, e, x, 'calculate')));
      expect(calcs.every((r) => r.status === 200)).toBe(true);
      expect(await prisma.examResult.count()).toBe(4);
      expect((await Promise.all([1, 2, 3].map(() => step(w, e, x, 'review')))).map((r) => r.status).sort((a, b) => a - b)).toEqual([200, 409, 409]);
      expect((await Promise.all([1, 2, 3].map(() => step(w, e, x, 'approve')))).map((r) => r.status).sort((a, b) => a - b)).toEqual([200, 409, 409]);
      // Finalization races with a late score change: whichever goes first, no finalized result disagrees with its scores.
      const race = await Promise.all([step(w, e, x, 'finalize'), step(w, e, x, 'finalize'), step(w, e, x, 'finalize'), put(w, e, x, entries(ids(e), [[x.kidsA[1].enrollmentId, 1, 1]]))]);
      expect(race.slice(0, 3).map((r) => r.status).filter((s) => s === 200).length).toBeLessThanOrEqual(1);
      const results = await prisma.examResult.findMany({ include: { corrections: true } });
      const finalized = results.filter((r) => r.status === 'FINALIZED');
      expect([0, 4]).toContain(finalized.length);
      for (const r of finalized) {
        const scores = await prisma.examScore.findMany({ where: { enrollmentId: r.enrollmentId } });
        const byName = Object.fromEntries(scores.map((s) => [s.componentId === ids(e).ca ? 'ca' : 'ex', Number(s.score)]));
        expect(r.total?.toFixed(2)).toBe((((byName.ca / 40) * 30) + ((byName.ex / 100) * 70)).toFixed(2));
      }
      expect((await events(w.id, 'EXAM_RESULTS_FINALIZED')).length).toBe(finalized.length ? 1 : 0);
    });

    it('rolls everything back when the audit write fails', async () => {
      const w = await world();
      const x = await setup(w);
      const audit = app.get(AuditService);
      const failNext = () => vi.spyOn(audit, 'record').mockRejectedValueOnce(new Error('audit store unavailable'));
      failNext();
      await w.admin.client.post(`${w.base}/exams/grading-systems`).send({ name: 'Lost', bands: BANDS }).expect(500);
      vi.restoreAllMocks();
      expect(await prisma.gradingSystem.count({ where: { name: 'Lost' } })).toBe(0);
      expect(await prisma.gradingVersion.count({ where: { gradingSystemId: { not: x.grading.id } } })).toBe(0);
      failNext();
      await w.admin.client.post(`${w.base}/exams/examinations`).send({ academicYearId: x.year.id, name: 'Lost', unitIds: [x.grade.id] }).expect(500);
      vi.restoreAllMocks();
      expect(await prisma.examination.count()).toBe(0);
      const e = await exam(w, x);
      const k = x.kidsA.map((s) => s.enrollmentId);
      failNext();
      await put(w, e, x, entries(ids(e), [[k[0], 30, 80]])).expect(500);
      vi.restoreAllMocks();
      expect(await prisma.examScore.count()).toBe(0);
      await scored(w, x, e);
      failNext();
      await step(w, e, x, 'calculate').expect(500);
      vi.restoreAllMocks();
      expect(await prisma.examResult.count()).toBe(0);
      await step(w, e, x, 'calculate').expect(200);
      failNext();
      await step(w, e, x, 'review').expect(500);
      vi.restoreAllMocks();
      expect((await batch(w, e, x)).counts).toEqual({ CALCULATED: 4 });
      await step(w, e, x, 'review').expect(200);
      await step(w, e, x, 'approve').expect(200);
      failNext();
      await step(w, e, x, 'finalize').expect(500);
      vi.restoreAllMocks();
      expect((await batch(w, e, x)).counts).toEqual({ APPROVED: 4 });
      await step(w, e, x, 'finalize').expect(200);
      const target = (await batch(w, e, x)).results[0];
      failNext();
      await w.admin.client.post(`${w.base}/exams/results/${target.id}/corrections`).send({ componentId: ids(e).ex, state: 'ENTERED', score: 1, reason: 'Audit will fail' }).expect(500);
      vi.restoreAllMocks();
      expect(await prisma.examResultCorrection.count()).toBe(0);
      expect(await prisma.examScore.count({ where: { enrollmentId: target.enrollmentId, componentId: ids(e).ex, score: 1 } })).toBe(0);
      expect((await prisma.examResult.findFirstOrThrow({ where: { id: target.id } })).correctionCount).toBe(0);
    });
  });

  describe('student history, parallel calendars and reports', () => {
    it('shows a student\'s results in the class and year they belong to, with an overall result only when every subject is complete', async () => {
      const w = await world();
      const x = await setup(w);
      const e = await exam(w, x);
      await finalizedBatch(w, x, e);
      await w.admin.client.patch(`${w.base}/enrollments/${x.kidsA[0].enrollmentId}`).send({ unitId: x.b.id }).expect(200); // moves class afterwards
      const ama = x.kidsA[0].studentId;
      const history = (await w.approver.client.get(`${w.base}/exams/students/${ama}`).expect(200)).body;
      expect(history.items).toEqual([expect.objectContaining({
        subject: expect.objectContaining({ name: 'Mathematics' }), unit: expect.objectContaining({ name: '1A' }), academicYear: expect.objectContaining({ name: '2026/2027' }), academicPeriod: expect.objectContaining({ name: 'Term 1' }),
        examination: expect.objectContaining({ name: 'End of term 1' }), status: 'FINALIZED', total: '78.50', grade: 'A', gradeDescription: 'Excellent', gradePoints: '4.00', remark: 'Outstanding', finalizedBy: expect.stringContaining('admin'),
        components: [expect.objectContaining({ name: 'Class assessment', score: '30.00' }), expect.objectContaining({ name: 'Examination', score: '80.00' })],
      })]);
      expect(history.overall).toEqual([expect.objectContaining({ complete: false, total: null, missingSubjects: 1, status: 'INCOMPLETE' })]); // English has no result
      // English completes the picture: the overall result is the mean of the subject totals.
      await scoredFor(w, x, e, x.english, x.a);
      expect((await w.approver.client.get(`${w.base}/exams/students/${ama}`).expect(200)).body.overall).toEqual([expect.objectContaining({ complete: true, total: '67.75', grade: 'B', subjects: 2, missingSubjects: 0, status: 'CALCULATED' })]); // the weakest subject status shows
    });

    async function scoredFor(w: World, x: Setup, e: ExamView, subject: { id: string }, unit: { id: string }) {
      const k = x.kidsA.map((s) => s.enrollmentId);
      await put(w, e, x, entries(ids(e), [[k[0], 20, 60], [k[1], 20, 60], [k[2], 20, 60], [k[3], 20, 60]]), subject as never, unit as never).expect(200);
      await step(w, e, x, 'calculate', subject as never, unit as never).expect(200);
    }

    it('shows correction history only to people who may correct, and keeps teachers to their own subjects', async () => {
      const w = await world();
      const x = await setup(w);
      const e = await exam(w, x);
      const done = await finalizedBatch(w, x, e);
      const target = done.results.find((r) => r.name.startsWith('Esi'))!;
      await w.approver.client.post(`${w.base}/exams/results/${target.id}/corrections`).send({ componentId: ids(e).ex, state: 'ENTERED', score: 70, reason: 'Re-marked paper' }).expect(200);
      const esi = x.kidsA[2].studentId;
      const fromApprover = (await w.approver.client.get(`${w.base}/exams/students/${esi}`).expect(200)).body.items[0];
      expect(fromApprover.corrections).toEqual([expect.objectContaining({ component: 'Examination', previous: '40.00', next: '70.00', previousTotal: '35.50', newTotal: '56.50', previousGrade: 'F', newGrade: 'C', reason: 'Re-marked paper', correctedBy: expect.stringContaining('approver') })]);
      expect(fromApprover.correctionCount).toBe(1);
      const viewer = (await w.officer.client.get(`${w.base}/exams/students/${esi}`).expect(200)).body.items[0];
      expect(viewer.corrections).toEqual([]);
      const teacher = (await w.teacher.client.get(`${w.base}/exams/students/${esi}`).expect(200)).body;
      expect(teacher.items).toEqual([]); // no teaching assignment
    });

    it('keeps parallel academic calendars apart', async () => {
      const w = await world();
      const x = await setup(w);
      await w.admin.client.patch(`${w.base}/settings`).send({ allowOverlappingYears: true }).expect(200);
      const y = await setup(w, ' B'); // a second year running alongside the first
      const ex = await exam(w, x);
      const ey = await exam(w, y, { name: 'End of term 1' });
      await finalizedBatch(w, x, ex);
      await scored(w, y, ey);
      await step(w, ey, y, 'calculate').expect(200);
      const summary = async (query: Record<string, string>) => (await w.admin.client.get(`${w.base}/exams/reports/summary`).query(query).expect(200)).body.rows;
      expect((await summary({ academicYearId: x.year.id })).map((r: { examination: string; unit: string }) => `${r.examination}/${r.unit}`)).toEqual(['End of term 1/1A']);
      expect((await summary({ academicYearId: y.year.id })).map((r: { unit: string }) => r.unit)).toEqual(['1A B']);
      expect((await summary({ academicYearId: x.year.id }))[0]).toMatchObject({ finalized: 4, results: 4 });
      expect((await summary({ academicYearId: y.year.id }))[0]).toMatchObject({ calculated: 4, finalized: 0 });
      const history = (await w.admin.client.get(`${w.base}/exams/students/${x.kidsA[0].studentId}`).expect(200)).body.items;
      expect(history).toHaveLength(1);
      expect(history[0].academicYear.name).toBe('2026/2027');
      // A subject offered only in the other year's units is not offered here.
      await w.admin.client.get(`${w.base}/exams/examinations/${ex.id}/sheet`).query({ subjectId: y.maths.id, unitId: x.a.id }).expect(404);
    });

    it('reports by examination, class and subject with drafts, incomplete, approved and finalized kept apart, and shows missing scores', async () => {
      const w = await world();
      const x = await setup(w);
      const e = await exam(w, x);
      await finalizedBatch(w, x, e);
      const k = x.kidsA.map((s) => s.enrollmentId);
      await put(w, e, x, entries(ids(e), [[k[0], 30, 80], [k[1], 40, '-'], [k[2], 10, 40], [k[3], 20, 55]]), x.english).expect(200);
      await step(w, e, x, 'calculate', x.english).expect(200);
      const summary = (await w.admin.client.get(`${w.base}/exams/reports/summary`).query({ examinationId: e.id }).expect(200)).body;
      const maths = summary.rows.find((r: { subject: string }) => r.subject === 'Mathematics');
      const english = summary.rows.find((r: { subject: string }) => r.subject === 'English');
      expect(maths).toMatchObject({ results: 4, finalized: 4, incomplete: 0, calculated: 0, average: '65.13', highest: '93.00', lowest: '35.50' });
      expect(english).toMatchObject({ results: 4, finalized: 0, incomplete: 1, calculated: 3 });
      expect(summary.distribution.filter((d: { subject: string }) => d.subject === 'Mathematics').map((d: { grade: string; count: number }) => [d.grade, d.count]).sort()).toEqual([['A', 2], ['C', 1], ['F', 1]]);
      const results = (await w.admin.client.get(`${w.base}/exams/reports/results`).query({ examinationId: e.id, status: 'INCOMPLETE' }).expect(200)).body;
      expect(results).toMatchObject({ total: 1, items: [expect.objectContaining({ status: 'INCOMPLETE', total: null, grade: null, subject: 'English' })] });
      const missing = (await w.admin.client.get(`${w.base}/exams/reports/missing-scores`).expect(200)).body.items;
      expect(missing.map((m: { unit: { name: string }; subject: { name: string }; notEntered: number }) => [m.unit.name, m.subject.name, m.notEntered])).toEqual(expect.arrayContaining([['1A', 'English', 1], ['1B', 'Mathematics', 2]]));
    });

    it('exports CSV with its own permission, an audit record, status in every row and neutralised cells', async () => {
      const w = await world();
      const x = await setup(w);
      const evil = await x.enrol(x.a.id, '=HYPERLINK("http://evil")');
      const e = await exam(w, x);
      const k = [...x.kidsA, evil].map((s) => s.enrollmentId);
      await put(w, e, x, entries(ids(e), k.map((id) => [id, 30, 80] as [string, number, number]))).expect(200);
      await step(w, e, x, 'calculate').expect(200);
      const csv = await w.admin.client.get(`${w.base}/exams/export`).query({ examinationId: e.id }).expect(200);
      expect(csv.headers['content-type']).toMatch(/text\/csv/);
      expect(csv.headers['content-disposition']).toContain('results-results.csv');
      expect(csv.text).toContain("\"'=HYPERLINK(\"\"http://evil\"\")");
      expect(csv.text.trim().split('\r\n')).toHaveLength(6);
      expect(csv.text.split('\r\n')[1]).toContain('CALCULATED');
      const summary = await w.admin.client.get(`${w.base}/exams/export`).query({ kind: 'summary' }).expect(200);
      expect(summary.text).toContain('End of term 1,1A,Mathematics,5,0,5,0,0,0,78.50,78.50,78.50');
      const exports = await events(w.id, 'EXAM_EXPORTED');
      expect(exports.map((ev) => [meta(ev).kind, meta(ev).rows])).toEqual([['results', 5], ['summary', 1]]);
      expect(exports.every((ev) => ev.actorUserId === w.admin.user.id)).toBe(true);
      await w.narrow['school.exams.reports.read'].client.get(`${w.base}/exams/export`).expect(403);
      await w.narrow['school.exams.export'].client.get(`${w.base}/exams/reports/summary`).expect(403);
    });
  });

  describe('overall result grading history', () => {
    /** Both subjects of 1A scored and finalized, so each student has an overall result. */
    async function finalizedBoth(w: World, x: Setup, e: ExamView) {
      const k = x.kidsA.map((s) => s.enrollmentId);
      await scored(w, x, e);
      await put(w, e, x, entries(ids(e), [[k[0], 20, 60], [k[1], 40, 100], [k[2], 20, 60], [k[3], 20, 60]]), x.english).expect(200);
      for (const subject of [x.maths, x.english]) {
        await step(w, e, x, 'calculate', subject).expect(200);
        await step(w, e, x, 'review', subject).expect(200);
        await step(w, e, x, 'approve', subject).expect(200);
        await step(w, e, x, 'finalize', subject, x.a, 'admin').expect(200);
      }
    }
    const overallOf = async (w: World, studentId: string, who: Who = 'approver') => (await w[who].client.get(`${w.base}/exams/students/${studentId}`).expect(200)).body.overall[0];
    const stricter = BANDS.map((b) => ({ ...b, minScore: b.label === 'A' ? 95 : b.label === 'B' ? 85 : b.label === 'C' ? 70 : b.minScore }));

    it('records the overall result with its grading version when the last subject is finalized, and keeps it when the grading changes', async () => {
      const w = await world();
      const x = await setup(w);
      const e = await exam(w, x);
      const ama = x.kidsA[0].studentId;
      await scored(w, x, e);
      for (const a of ['calculate', 'review', 'approve', 'finalize'] as const) await step(w, e, x, a, x.maths).expect(200);
      expect(await prisma.examOverallResult.count()).toBe(0); // English is not finalized yet
      const k = x.kidsA.map((s) => s.enrollmentId);
      await put(w, e, x, entries(ids(e), [[k[0], 20, 60], [k[1], 40, 100], [k[2], 20, 60], [k[3], 20, 60]]), x.english).expect(200);
      for (const a of ['calculate', 'review', 'approve', 'finalize'] as const) await step(w, e, x, a, x.english).expect(200);
      const stored = await prisma.examOverallResult.findFirstOrThrow({ where: { enrollmentId: k[0] }, include: { gradingVersion: true } });
      expect(stored).toMatchObject({ subjectCount: 2, gradeLabel: 'B', gradingVersion: expect.objectContaining({ version: 1 }) });
      expect(stored.total.toFixed(2)).toBe('67.75'); // the mean of 78.50 and 57.00
      expect(await prisma.examOverallResult.count()).toBe(4);
      expect(await overallOf(w, ama)).toMatchObject({ total: '67.75', grade: 'B', gradingVersion: 1, gradingBasis: 'RECORDED', status: 'FINALIZED', complete: true });
      expect(((await events(w.id, 'EXAM_RESULTS_FINALIZED')).at(-1)!.metadata as Record<string, unknown>).overallRecorded).toBe(4);

      // A stricter grading version later: neither the subject grades nor the overall grade move, and recalculating is refused for final results.
      await w.admin.client.post(`${w.base}/exams/grading-systems/${x.grading.id}/versions`).send({ bands: stricter, note: 'Stricter' }).expect(201);
      expect(await overallOf(w, ama)).toMatchObject({ total: '67.75', grade: 'B', gradingVersion: 1, gradingBasis: 'RECORDED' });
      expect((await step(w, e, x, 'calculate').expect(200)).body.summary).toMatchObject({ skippedFinalized: 4 });
      expect(await overallOf(w, ama)).toMatchObject({ grade: 'B', gradingVersion: 1 });
      expect((await prisma.examOverallResult.findFirstOrThrow({ where: { enrollmentId: k[0] } })).gradeLabel).toBe('B');

      // An examination that is not final yet is read with the current version, as a recalculation would be.
      const draft = await exam(w, x, { name: 'Mock', copyComponentsFrom: e.id });
      await scored(w, x, draft);
      await put(w, draft, x, entries(ids(draft), [[k[0], 20, 60]]), x.english).expect(200);
      for (const subject of [x.maths, x.english]) await step(w, draft, x, 'calculate', subject).expect(200);
      const mock = (await w.approver.client.get(`${w.base}/exams/students/${ama}`).expect(200)).body.overall.find((o: { examination: string }) => o.examination === 'Mock');
      expect(mock).toMatchObject({ total: '67.75', grade: 'D', gradingVersion: 2, gradingBasis: 'CURRENT' });
    });

    it('lets only a correction change the overall result, keeping the original, the version and the history', async () => {
      const w = await world();
      const x = await setup(w);
      const e = await exam(w, x);
      await finalizedBoth(w, x, e);
      const k = x.kidsA.map((s) => s.enrollmentId);
      await w.admin.client.post(`${w.base}/exams/grading-systems/${x.grading.id}/versions`).send({ bands: stricter }).expect(201);
      const esi = x.kidsA[2].studentId; // Mathematics 35.50, English 57.00: overall 46.25, D
      expect(await overallOf(w, esi)).toMatchObject({ total: '46.25', grade: 'D', gradingVersion: 1 });
      const maths = (await batch(w, e, x)).results.find((r) => r.name.startsWith('Esi'))!;
      await w.approver.client.post(`${w.base}/exams/results/${maths.id}/corrections`).send({ componentId: ids(e).ex, state: 'ENTERED', score: 80, reason: 'Re-marked paper' }).expect(200);
      // 63.50 and 57.00: overall 60.25, graded with version 1 (B from 60), not version 2 (which would give D).
      expect(await overallOf(w, esi)).toMatchObject({ total: '60.25', grade: 'B', gradingVersion: 1, gradingBasis: 'RECORDED', correctionCount: 1 });
      const [fix] = await prisma.examResultCorrection.findMany();
      expect([fix.previousOverallTotal?.toFixed(2), fix.previousOverallGrade, fix.newOverallTotal?.toFixed(2), fix.newOverallGrade]).toEqual(['46.25', 'D', '60.25', 'B']);
      expect(fix.overallGradingVersionId).toBe((await prisma.examOverallResult.findFirstOrThrow({ where: { enrollmentId: k[2] } })).gradingVersionId);
      const [event] = await events(w.id, 'EXAM_RESULT_CORRECTED');
      expect(meta(event)).toMatchObject({ previousOverall: '46.25', newOverall: '60.25', previousOverallGrade: 'D', newOverallGrade: 'B' });
      // Students not corrected keep theirs.
      expect(await overallOf(w, x.kidsA[0].studentId)).toMatchObject({ total: '67.75', grade: 'B', correctionCount: 0 });

      // The database refuses any other change.
      const q = (sql: string, args: unknown[] = []) => migrator.query(sql, args);
      await expect(q(`UPDATE exam_overall_results SET total = 99, grade_label = 'A' WHERE enrollment_id = $1`, [k[0]])).rejects.toThrow(/only through a correction/);
      await expect(q(`UPDATE exam_overall_results SET grading_version_id = (SELECT id FROM grading_versions WHERE version = 2 LIMIT 1) WHERE enrollment_id = $1`, [k[2]])).rejects.toThrow(/keeps its grading version/);
      await expect(q(`DELETE FROM exam_overall_results WHERE enrollment_id = $1`, [k[0]])).rejects.toThrow(/cannot be deleted/);
      await expect(prisma.examOverallResult.update({ where: { examinationId_enrollmentId: { examinationId: e.id, enrollmentId: k[0] } }, data: { total: 1 } })).rejects.toThrow();
      await expect(prisma.examOverallResult.deleteMany()).rejects.toThrow();
    });

    it('reads results finalized before overall results were recorded only with a version they can be shown to share', async () => {
      const w = await world();
      const x = await setup(w);
      const e = await exam(w, x);
      await finalizedBoth(w, x, e);
      const ama = x.kidsA[0];
      await w.admin.client.post(`${w.base}/exams/grading-systems/${x.grading.id}/versions`).send({ bands: stricter }).expect(201);
      // Make Ama's results look as they did before this change: no recorded overall result.
      const legacy = async (fn: () => Promise<void>) => {
        await migrator.query(`ALTER TABLE exam_overall_results DISABLE TRIGGER exam_overall_results_guard`);
        try { await fn(); } finally { await migrator.query(`ALTER TABLE exam_overall_results ENABLE TRIGGER exam_overall_results_guard`); }
      };
      await legacy(async () => { await migrator.query(`DELETE FROM exam_overall_results WHERE enrollment_id = $1`, [ama.enrollmentId]); });
      // Her subject results all used version 1, so version 1 is established; the later version is not applied.
      expect(await overallOf(w, ama.studentId)).toMatchObject({ total: '67.75', grade: 'B', gradingVersion: 1, gradingBasis: 'SUBJECT_RESULTS', status: 'FINALIZED' });
      // Results finalized with different versions have no established version, so no grade is guessed.
      const v2 = (await migrator.query<{ id: string }>(`SELECT id FROM grading_versions WHERE version = 2 LIMIT 1`)).rows[0].id;
      await migrator.query(`ALTER TABLE exam_results DISABLE TRIGGER exam_results_guard`);
      try { await migrator.query(`UPDATE exam_results SET grading_version_id = $1 WHERE enrollment_id = $2 AND subject_id = $3`, [v2, ama.enrollmentId, x.english.id]); }
      finally { await migrator.query(`ALTER TABLE exam_results ENABLE TRIGGER exam_results_guard`); }
      expect(await overallOf(w, ama.studentId)).toMatchObject({ total: '67.75', grade: null, gradingVersion: null, gradingBasis: 'UNKNOWN', status: 'FINALIZED' });
    });
  });
});
