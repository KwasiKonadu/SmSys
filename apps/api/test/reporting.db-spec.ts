import type { NestExpressApplication } from '@nestjs/platform-express';
import { unzipSync } from 'fflate';
import type pg from 'pg';
import { AuthorizationService } from '../src/access/authorization.service.js';
import { ExamScoresService } from '../src/exams/exam-scores.service.js';
import { DashboardService } from '../src/reporting/dashboard.service.js';
import { ReportExportsService } from '../src/reporting/report-exports.service.js';
import { SchoolRolesService } from '../src/schools/school-roles.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { ReportingService } from '../src/reporting/reporting.service.js';
import { ExportService } from '../src/data/export/export.service.js';
import { ALL_SCHOOL_PERMISSIONS, csv, dataWorld } from './support/data-world.js';
import { connectMigrator, createTestApp, truncateAll } from './support/test-app.js';

describe('Reports and dashboard', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let migrator: pg.Client;
  let reporting: ReportingService;
  let exporter: ExportService;
  let d: ReturnType<typeof dataWorld>;
  const today = new Date().toISOString().slice(0, 10);

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    reporting = app.get(ReportingService);
    exporter = app.get(ExportService);
    migrator = await connectMigrator();
    d = dataWorld(app);
    await truncateAll(migrator);
  });
  afterAll(async () => {
    await migrator?.end();
    await app?.close();
  });

  type World = Awaited<ReturnType<typeof d.world>>;
  type Client = World['admin']['client'];

  /**
   * Two classes; Ama, Kofi and Esi placed in them, Yaw active but not placed, Abena still a draft. Fees of 1000
   * for the three placed (one paid in part after a reversal, one in full), a submitted register and a draft one,
   * two departments with a teacher in both, and an examination with one finalized class.
   */
  async function school(name = 'Bright Academy') {
    const w = await d.world(name);
    const c: Client = w.admin.client;
    const post = async (path: string, body: object, status = 201) => (await c.post(`${w.base}${path}`).send(body).expect(status)).body;
    const kind = await post('/structure/kinds', { name: 'Class' });
    const a = await post('/structure/units', { kindId: kind.id, name: 'Class A', sortOrder: 1 });
    const b = await post('/structure/units', { kindId: kind.id, name: 'Class B', sortOrder: 2 });
    const student = async (first: string, admissionNumber: string, unitId?: string, extra: object = {}) => {
      const s = await post('/students', { firstName: first, lastName: 'Mensah', admissionNumber, ...extra });
      const e = unitId ? await post(`/students/${s.id}/enrollments`, { academicYearId: w.year.id, unitId, enrolledOn: '2026-09-01' }) : null;
      return { id: s.id as string, enrollmentId: e?.id as string };
    };
    const ama = await student('Ama', 'A-1', a.id, { gender: 'FEMALE', dateOfBirth: '2015-01-01' });
    const kofi = await student('Kofi', 'A-2', a.id, { gender: 'MALE' });
    const esi = await student('=HYPERLINK("x")', 'A-3', b.id);
    const yaw = await student('Yaw', 'A-4');
    await prisma.student.updateMany({ where: { id: { in: [ama.id, kofi.id, esi.id, yaw.id] } }, data: { status: 'ACTIVE', registeredOn: new Date('2026-09-01') } });
    await student('Abena', 'A-5', undefined, { status: 'DRAFT' });

    await d.run(w, 'STAFF', csv('Staff number,First name,Last name,Staff type', 'T1,Efua,Ansah,TEACHING', 'T2,Yaw,Darko,NON_TEACHING'));
    const teacherRecord = await prisma.staff.findFirstOrThrow({ where: { schoolId: w.id, staffNumber: 'T1' } });
    for (const dept of ['Science', 'Arts']) {
      const made = await post('/staff-departments', { name: dept });
      await prisma.staffDepartmentMember.create({ data: { schoolId: w.id, departmentId: made.id, staffId: teacherRecord.id } });
    }

    await c.get(`${w.base}/fees/payment-methods`).expect(200);
    await d.run(w, 'FEE_CONFIGURATIONS', csv('Fee name,Academic year,Amount,Currency,Classes', 'Tuition,2026/2027,1000.00,GHS,Class A; Class B'));
    await d.run(w, 'FEE_ASSIGNMENTS', csv('Admission number,Academic year,Fee name,Amount,Date charged', 'A-1,2026/2027,Tuition,1000.00,2026-09-02', 'A-2,2026/2027,Tuition,1000.00,2026-09-02', 'A-3,2026/2027,Tuition,1000.00,2026-09-02'));
    await d.run(w, 'FEE_PAYMENTS', csv('Admission number,Academic year,Amount,Currency,Payment date,Payment method,Payment reference',
      'A-1,2026/2027,400.00,GHS,2026-09-10,Cash,R-1', 'A-1,2026/2027,100.10,GHS,2026-09-11,Cash,R-2', 'A-2,2026/2027,1000.00,GHS,2026-09-11,Cash,R-3'));
    const wrong = await prisma.feePayment.findFirstOrThrow({ where: { schoolId: w.id, reference: 'R-1' } });
    await c.post(`${w.base}/fees/payments/${wrong.id}/reverse`).send({ reason: 'Entered against the wrong pupil' }).expect((r) => expect([200, 201]).toContain(r.status));

    const settings = (await c.get(`${w.base}/attendance/settings`).expect(200)).body;
    const status = (n: string) => settings.statuses.find((s: { name: string }) => s.name === n).id as string;
    await d.run(w, 'ATTENDANCE', csv('Admission number,Date,Status', 'A-1,2026-09-07,Present', 'A-2,2026-09-07,Absent', 'A-1,2026-09-08,Absent', 'A-2,2026-09-08,Excused'), 'HISTORICAL', { submitRegisters: true });
    await d.run(w, 'ATTENDANCE', csv('Admission number,Date,Status', 'A-3,2026-09-07,Present'), 'HISTORICAL');

    const maths = await post('/subjects', { name: 'Mathematics' });
    const english = await post('/subjects', { name: 'English' });
    for (const s of [maths, english]) await post(`/subjects/${s.id}/offerings`, { unitIds: [a.id, b.id] });
    const grading = await post('/exams/grading-systems', { name: 'Letters', bands: [{ label: 'F', minScore: 0 }, { label: 'P', minScore: 50 }] });
    const exam = await post('/exams/examinations', { academicYearId: w.year.id, name: 'Term 1', gradingSystemId: grading.id, absentPolicy: 'INCOMPLETE', unitIds: [a.id, b.id], subjectIds: [maths.id] });
    const paper = await post(`/exams/examinations/${exam.id}/components`, { name: 'Paper', maxScore: 100, weight: 100 });
    await c.post(`${w.base}/exams/examinations/${exam.id}/activate`).send({}).expect(200);
    const componentId = (paper.components?.[0]?.id ?? paper.id) as string;
    const score = (unitId: string, entries: object[]) => c.put(`${w.base}/exams/examinations/${exam.id}/scores`).send({ subjectId: maths.id, unitId, entries }).then((r) => { if (r.status !== 200) throw new Error(JSON.stringify(r.body)); });
    await score(a.id, [{ enrollmentId: ama.enrollmentId, componentId, state: 'ENTERED', score: 80 }, { enrollmentId: kofi.enrollmentId, componentId, state: 'ENTERED', score: 40 }]);
    for (const action of ['calculate', 'review', 'approve', 'finalize']) await c.post(`${w.base}/exams/examinations/${exam.id}/results/${action}`).send({ subjectId: maths.id, unitId: a.id }).expect(200);
    await c.post(`${w.base}/exams/examinations/${exam.id}/results/calculate`).send({ subjectId: maths.id, unitId: b.id }).expect(200);

    const run = async (key: string, query: Record<string, string | number> = {}, who: Client = c) => (await who.get(`${w.base}/reporting/reports/${key}/results`).query(query).expect(200)).body;
    const dashboard = async (who: Client = c, query: object = {}) => (await who.get(`${w.base}/dashboard`).query(query).expect(200)).body;
    const member = (...permissions: string[]) => d.member(w.id, [...new Set(['school.profile.read', ...permissions])]);
    return { ...w, post, run, dashboard, member, a, b, ama, kofi, esi, yaw, maths, english, grading, exam, componentId, teacherRecord, status };
  }
  type School = Awaited<ReturnType<typeof school>>;

  let s: School;
  let other: School;
  beforeAll(async () => {
    s = await school();
    other = await school('Other School');
  }, 180_000);

  /** Makes a file and returns its text (CSV) or bytes. */
  const file = async (w: School, key: string, body: object = {}, who: Client = w.admin.client) => {
    const job = (await who.post(`${w.base}/reporting/reports/${key}/exports`).send({ format: 'CSV', ...body }).expect(201)).body;
    while (await exporter.next());
    const done = (await who.get(`${w.base}/reporting/exports`).expect(200)).body.items.find((i: { id: string }) => i.id === job.id);
    expect(done).toMatchObject({ status: 'READY' });
    const bytes = (await who.get(`${w.base}/reporting/exports/${job.id}/file`).buffer(true).parse((res, done) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => done(null, Buffer.concat(chunks)));
    }).expect(200)).body as Buffer;
    return { job: done, bytes, lines: bytes.toString('utf8').replace('\uFEFF', '').trim().split('\r\n') };
  };
  const requiredFor = (w: School, key: string): Record<string, string> => (['attendance-student-history', 'fee-statement'].includes(key) ? { student: 'A-1' } : {});

  describe('catalogue and permissions', () => {
    it('lists every report once with its metadata, and runs each with every column as the sort', async () => {
      const { items } = (await s.admin.client.get(`${s.base}/reporting/reports`).expect(200)).body;
      expect(items.map((i: { key: string }) => i.key).sort()).toEqual(reporting.all().map((r) => r.key).sort());
      expect(items.length).toBe(44);
      for (const report of items) {
        expect(report).toMatchObject({ name: expect.any(String), description: expect.any(String), category: expect.any(String), dateContext: expect.any(String), formats: ['CSV', 'XLSX'] });
        await s.admin.client.get(`${s.base}/reporting/reports/${report.key}`).expect(200);
        for (const column of report.columns) await s.run(report.key, { ...requiredFor(s, report.key), sort: column.key, direction: 'desc' });
      }
    });

    it('needs every one of a report’s permissions, and grants nothing for opening the catalogue or overview', async () => {
      const nobody = await s.member();
      expect((await nobody.client.get(`${s.base}/reporting/reports`).expect(200)).body.items).toEqual([]);
      const empty = await s.dashboard(nobody.client);
      for (const section of ['students', 'staff', 'fees', 'attendance', 'exams', 'notifications', 'imports', 'exports']) expect(empty[section], section).toBeNull();

      for (const report of reporting.all()) {
        const exact = await s.member(...new Set([...report.permissions, 'school.students.reports.read']));
        await exact.client.get(`${s.base}/reporting/reports/${report.key}/results`).query(requiredFor(s, report.key)).expect(200);
        const without = await s.member(...report.permissions.slice(1));
        await without.client.get(`${s.base}/reporting/reports/${report.key}/results`).query(requiredFor(s, report.key)).expect(403);
        await without.client.get(`${s.base}/reporting/reports/${report.key}`).expect(403);
        await exact.client.post(`${s.base}/reporting/reports/${report.key}/exports`).send({ format: 'CSV', filters: requiredFor(s, report.key) }).expect(403);
      }
      const noModuleExport = await s.member('school.fees.reports.read', 'school.fees.assignments.read', 'school.reports.export');
      await noModuleExport.client.post(`${s.base}/reporting/reports/fee-assignments/exports`).send({ format: 'CSV' }).expect(403);
    }, 120_000);

    it('refuses filters a report does not have, contradictory dates and another school’s identifiers', async () => {
      const bad = (key: string, query: object) => s.admin.client.get(`${s.base}/reporting/reports/${key}/results`).query(query).expect(400);
      await bad('student-status', { unitId: s.a.id });
      await bad('student-admissions', { from: '2027-01-01', to: '2026-01-01' });
      await bad('student-directory', { nonsense: '1' });
      await bad('student-directory', { sort: 'name; DROP TABLE students' });
      await bad('fee-statement', {});
      await bad('student-directory', { academicYearId: other.year.id });
      await bad('student-directory', { unitId: other.a.id });
      await bad('fee-statement', { student: other.ama.id });
      await bad('exam-results', { subjectId: other.maths.id });
      await bad('teaching-assignments', { staff: other.teacherRecord.id });
      await s.admin.client.get(`${other.base}/reporting/reports/student-directory/results`).expect(404);
      await s.admin.client.get(`${other.base}/dashboard`).expect(404);
      await s.admin.client.get(`${s.base}/dashboard`).query({ academicYearId: other.year.id }).expect(404);
    });
  });

  describe('calculations', () => {
    it('keeps permanent student status apart from enrolment, and counts nobody twice', async () => {
      const board = await s.dashboard();
      expect(board.students).toMatchObject({ total: 5, active: 4, draft: 1, currentEnrollments: 3, withoutEnrollment: 1 });
      expect(board.students.byUnit.map((u: { unit: string; enrollments: number }) => [u.unit, u.enrollments])).toEqual([['Class A', 2], ['Class B', 1]]);
      expect((await s.run('students-without-enrollment')).rows.map((r: { admissionNumber: string }) => r.admissionNumber)).toEqual(['A-4']);
      expect((await s.run('student-status')).rows).toEqual([{ status: 'Active', students: 4 }, { status: 'Draft', students: 1 }]);
      expect((await s.run('enrollment-by-unit')).summary).toEqual([{ label: 'Enrolments', value: 3 }, { label: 'Different students', value: 3 }]);
      expect((await s.run('student-directory', { unitId: s.a.id })).total).toBe(2);
      expect((await s.run('student-directory')).notes.join(' ')).toMatch(/3 record\(s\) have no gender/);
    });

    it('counts a teacher in two departments once as staff and once in each department', async () => {
      const board = await s.dashboard();
      expect(board.staff).toMatchObject({ total: 2, active: 2, subjectsOffered: 4, subjectsWithoutTeacher: 4, byDepartment: [{ department: 'Arts', active: 1 }, { department: 'Science', active: 1 }] });
      expect((await s.run('staff-directory')).total).toBe(2);
      expect((await s.run('teaching-coverage')).summary).toEqual([{ label: 'Subjects offered', value: 4 }, { label: 'Without a teacher', value: 4 }]);
    });

    it('takes reversed payments out of what stands, to the cent, the same everywhere', async () => {
      const board = await s.dashboard();
      const totals = { currency: 'GHS', fees: 3, assigned: '3000.00', paid: '1100.10', outstanding: '1899.90', unpaid: 1, partiallyPaid: 1, fullyPaid: 1 };
      expect(board.fees.totals).toEqual([totals]);
      const list = await s.run('fee-assignments', { sort: 'admissionNumber' });
      expect(list.summary.map((m: { value: string }) => m.value)).toEqual(['3000.00', '1100.10', '1899.90']);
      expect(list.rows.map((r: Record<string, string>) => [r.admissionNumber, r.paid, r.outstanding, r.reversed, r.status])).toEqual([
        ['A-1', '100.10', '899.90', '400.00', 'Partially paid'], ['A-2', '1000.00', '0.00', '0.00', 'Paid'], ['A-3', '0.00', '1000.00', '0.00', 'Unpaid'],
      ]);
      expect((await s.run('fee-outstanding')).total).toBe(2);
      expect((await s.run('fee-paid')).total).toBe(1);
      expect((await s.run('fee-unpaid', { paymentStatus: 'UNPAID' })).total).toBe(1);
      const payments = await s.run('fee-payments');
      expect(payments.summary).toEqual([{ label: 'Received and standing (GHS)', value: '1100.10' }, { label: 'Reversed (GHS)', value: '400.00' }]);
      expect((await s.run('fee-payments', { paymentState: 'reversed' })).total).toBe(1);
      expect((await s.run('fee-payments', { from: '2026-09-11', to: '2026-09-11' })).total).toBe(2);
      expect((await s.run('fee-payments-by-method', { sort: 'paidOn', direction: 'asc' })).rows).toMatchObject([{ amount: '0.00', reversed: '400.00' }, { amount: '1100.10', reversed: '0.00', payments: 2 }]);
      expect((await s.run('fee-reversals')).rows).toMatchObject([{ amount: '400.00', reason: 'Entered against the wrong pupil' }]);
      const statement = (await s.run('fee-statement', { student: 'a-1' })).rows;
      expect(statement.map((r: { entry: string }) => r.entry).sort()).toEqual(['Fee charged', 'Payment', 'Payment', 'Payment reversed']);
      const net = statement.reduce((n: number, r: { charged: string | null; paid: string | null }) => n + Number(r.charged ?? 0) - Number(r.paid ?? 0), 0);
      expect(net.toFixed(2)).toBe('899.90');
    });

    it('divides present by present plus absent, leaving out excused, unmarked and draft registers', async () => {
      const report = await s.run('attendance-by-class');
      expect(report.rows).toEqual([{ unit: 'Class A', registers: 2, eligible: 4, present: 1, absent: 2, notCounted: 1, unmarked: 0, percentage: '33.3' }]);
      expect(report.notes.join(' ')).toMatch(/1 register\(s\) in this selection are still drafts/);
      expect((await s.run('attendance-unsubmitted')).rows).toMatchObject([{ unit: 'Class B', state: 'Draft', eligible: 1, unmarked: 0 }]);
      expect((await s.run('attendance-repeated-absences', { minAbsences: 1 })).rows).toHaveLength(2);
      expect((await s.run('attendance-student-history', { student: 'A-1' })).summary.at(-1)).toEqual({ label: 'Attendance %', value: '50.0' });
      expect((await s.run('attendance-daily', { date: '2026-09-07' })).rows).toMatchObject([{ unit: 'Class A', percentage: '50.0' }]);
      // No register today: nothing, and nobody absent.
      const board = await s.dashboard();
      expect(board.attendance).toMatchObject({ date: today, registers: 0, absent: 0, percentage: null, unsubmitted: [{ unit: 'Class B', registers: 1 }] });
      // The trend covers earlier days with submitted registers, oldest first.
      expect(board.attendance.trend).toMatchObject([{ date: '2026-09-07', present: 1, absent: 1, percentage: 50 }, { date: '2026-09-08', present: 0, absent: 1, percentage: 0 }]);
    });

    it('reports finalized results as recorded, never recalculated, and drafts never as outcomes', async () => {
      const byClass = async () => (await s.run('exam-results-by-class', { sort: 'unit' })).rows;
      expect(await byClass()).toMatchObject([
        { unit: 'Class A', results: 2, finalized: 2, average: '60.00', highest: '80.00', lowest: '40.00' },
        { unit: 'Class B', results: 1, finalized: 0, incomplete: 1, average: null },
      ]);
      const before = (await s.run('exam-grade-distribution')).rows;
      expect(before.map((r: Record<string, unknown>) => [r.grade, r.version, r.results])).toEqual(expect.arrayContaining([['P', 1, 1], ['F', 1, 1]]));
      await s.post(`/exams/grading-systems/${s.grading.id}/versions`, { bands: [{ label: 'Everyone passes', minScore: 0 }] });
      expect((await s.run('exam-grade-distribution')).rows).toEqual(before);
      expect((await s.run('exam-overall-results')).total).toBe(2);
      expect((await s.run('exam-incomplete')).rows).toMatchObject([{ unit: 'Class B' }]);
      expect((await s.run('exam-missing-scores')).rows).toMatchObject([{ unit: 'Class B', missing: 1 }]);
      const board = await s.dashboard();
      expect(board.exams).toMatchObject({ results: { results: 3, finalized: 2, incomplete: 1, approved: 0 }, finalizedSummaries: [{ examination: 'Term 1', students: 2, average: '60.00' }] });
    });

    it('keeps history under the year it happened in, with calendars running side by side', async () => {
      await s.admin.client.get(`${s.base}/settings`).expect(200);
      await prisma.schoolProfile.update({ where: { schoolId: s.id }, data: { allowOverlappingYears: true } });
      const evening = await s.post('/academic-years', { name: 'Evening 2026', startDate: '2026-10-01', endDate: '2027-03-31' });
      await s.post(`/academic-years/${evening.id}/activate`, {}, 200);
      await s.post(`/students/${s.ama.id}/enrollments`, { academicYearId: evening.id, unitId: s.b.id, enrolledOn: '2026-10-01' });
      const board = await s.dashboard();
      expect(board.selected.map((y: { name: string }) => y.name).sort()).toEqual(['2026/2027', 'Evening 2026']);
      expect(board.students).toMatchObject({ currentEnrollments: 4, withoutEnrollment: 1 });
      expect((await s.dashboard(s.admin.client, { academicYearId: evening.id })).students).toMatchObject({ currentEnrollments: 1, withoutEnrollment: 3 });
      expect((await s.dashboard(s.admin.client, { academicYearId: evening.id })).fees.totals).toEqual([]);
      // Ama is one student on two programmes.
      expect((await s.run('student-directory')).total).toBe(5);
      expect((await s.run('enrollment-by-unit')).summary).toEqual([{ label: 'Enrolments', value: 4 }, { label: 'Different students', value: 3 }]);
      expect((await s.run('fee-assignments', { academicYearId: evening.id })).total).toBe(0);
      expect((await s.run('attendance-by-year')).rows.map((r: { academicYear: string }) => r.academicYear)).toEqual(['2026/2027']);
      await s.admin.client.get(`${s.base}/reporting/reports/exam-results/results`).query({ academicYearId: evening.id, examinationId: s.exam.id }).expect(400);
    });

    it('pages and sorts stably', async () => {
      const page = async (n: number) => (await s.run('student-directory', { page: n, pageSize: 2, sort: 'status' })).rows.map((r: { admissionNumber: string }) => r.admissionNumber);
      const all = [...(await page(1)), ...(await page(2)), ...(await page(3))];
      expect(new Set(all).size).toBe(5);
      expect((await s.run('student-directory', { sort: 'admissionNumber', direction: 'desc', pageSize: 1 })).rows[0].admissionNumber).toBe('A-5');
    });

    it('gives totals that agree with their rows while payments are being recorded', async () => {
      const w = await school('Busy School');
      const c = w.admin.client;
      const assignment = await prisma.feeAssignment.findFirstOrThrow({ where: { schoolId: w.id, student: { admissionNumber: 'A-3' } } });
      const method = await prisma.feePaymentMethod.findFirstOrThrow({ where: { schoolId: w.id } });
      const writes = (async () => {
        for (let i = 0; i < 15; i++) await c.post(`${w.base}/fees/assignments/${assignment.id}/payments`).send({ amount: '10.00', paidOn: '2026-09-12', methodId: method.id, reference: `C-${i}`, idempotencyKey: `concurrent-${i}-key` }).expect((r) => expect(r.status, JSON.stringify(r.body)).toBeLessThan(300));
      })();
      const reads = (async () => {
        for (let i = 0; i < 25; i++) {
          const report = await w.run('fee-assignments');
          const paid = report.rows.reduce((n: number, r: { paid: string }) => n + Math.round(Number(r.paid) * 100), 0);
          expect(paid).toBe(Math.round(Number(report.summary[1].value) * 100));
        }
      })();
      await Promise.all([writes, reads]);
    }, 60_000);

    it('says nothing false about an empty school', async () => {
      const w = await d.world('Empty School');
      const board = (await w.admin.client.get(`${w.base}/dashboard`).expect(200)).body;
      expect(board).toMatchObject({ students: { total: 0, currentEnrollments: 0 }, fees: { totals: [] }, attendance: { registers: 0, percentage: null }, exams: { results: { results: 0 } } });
      for (const report of reporting.all().filter((r) => !r.required && r.key !== 'school-setup' && r.key !== 'academic-year-overview')) {
        const out = (await w.admin.client.get(`${w.base}/reporting/reports/${report.key}/results`).expect(200)).body;
        expect(out.total, report.key).toBe(report.key === 'export-history' ? out.total : 0);
      }
    });
  });

  describe('teaching scope', () => {
    it('limits a teacher to their classes and subjects, and withholds a file once their view narrows', async () => {
      const permissions = ['school.attendance.reports.read', 'school.attendance.export', 'school.exams.reports.read', 'school.exams.history.read', 'school.exams.export', 'school.reports.export'];
      const teacher = await s.member(...permissions);
      const c = teacher.client;
      expect((await s.run('attendance-by-class', {}, c)).rows).toEqual([]);
      expect((await s.run('exam-results', {}, c)).total).toBe(0);
      expect((await s.dashboard(c)).exams.results.results).toBe(0);

      await prisma.staff.update({ where: { id: s.teacherRecord.id }, data: { userId: teacher.user.id, accountLinkedAt: new Date() } });
      const offering = await prisma.subjectOffering.findFirstOrThrow({ where: { schoolId: s.id, unitId: s.a.id, subjectId: s.maths.id } });
      const assignment = await prisma.teachingAssignment.create({ data: { schoolId: s.id, staffId: s.teacherRecord.id, academicYearId: s.year.id, unitId: s.a.id, offeringId: offering.id, startedOn: new Date('2026-09-01') } });
      expect((await s.run('attendance-by-class', {}, c)).rows).toMatchObject([{ unit: 'Class A' }]);
      expect((await s.run('attendance-unsubmitted', {}, c)).rows).toEqual([]);
      expect((await s.run('attendance-by-class', { unitId: s.b.id }, c)).rows).toEqual([]);
      expect((await s.run('exam-results', {}, c)).rows.map((r: { unit: string }) => r.unit)).toEqual(['Class A', 'Class A']);
      expect((await s.run('exam-missing-scores', {}, c)).rows).toEqual([]);
      const own = await file(s, 'exam-results', {}, c);
      expect(own.lines).toHaveLength(3);
      await c.get(`${s.base}/reporting/reports/exam-overall-results/results`).expect(403);

      await prisma.teachingAssignment.update({ where: { id: assignment.id }, data: { endedOn: new Date('2026-09-02') } });
      await c.get(`${s.base}/reporting/exports/${own.job.id}/file`).expect(403);
      expect((await s.run('exam-results', {}, c)).total).toBe(0);
    });
  });

  describe('files', () => {
    it('holds what the report shows, in the chosen columns and order, with formulas made harmless', async () => {
      const screen = await s.run('fee-assignments', { sort: 'outstanding', direction: 'desc', unitId: s.b.id });
      const out = await file(s, 'fee-assignments', { filters: { unitId: s.b.id }, sort: 'outstanding', direction: 'desc', columns: ['name', 'outstanding', 'status'] });
      expect(out.lines[0]).toBe('Student,Outstanding,Payment status');
      expect(out.lines).toHaveLength(screen.total + 1);
      expect(out.lines[1]).toBe(`"'=HYPERLINK(""x"") Mensah",1000.00,Unpaid`);
      expect(out.job).toMatchObject({ kind: 'report:fee-assignments', label: 'Fee assignments', filters: { unitId: s.b.id }, records: 1 });
      expect(JSON.stringify(out.job)).not.toContain('reach');
      const sheet = await file(s, 'fee-assignments', { format: 'XLSX' });
      const xml = new TextDecoder().decode(unzipSync(new Uint8Array(sheet.bytes))['xl/worksheets/sheet1.xml']);
      for (const value of ['899.90', '100.10', '1000.00']) expect(xml).toContain(value);
      expect(xml).not.toContain('<f>');
      await s.admin.client.post(`${s.base}/reporting/reports/fee-assignments/exports`).send({ format: 'CSV', columns: ['secret'] }).expect(400);
      await s.admin.client.post(`${s.base}/reporting/reports/fee-assignments/exports`).send({ format: 'ZIP' }).expect(400);
      await s.admin.client.post(`${s.base}/reporting/reports/fee-assignments/exports`).send({ format: 'CSV', filters: { unitId: other.a.id } }).expect(400);
    });

    it('keeps a file to its owner and school, expires it, and audits it', async () => {
      const out = await file(s, 'student-directory');
      const colleague = await s.member(...ALL_SCHOOL_PERMISSIONS().filter((p) => p !== 'school.profile.read'));
      await colleague.client.get(`${s.base}/reporting/exports/${out.job.id}/file`).expect(409);
      await other.admin.client.get(`${other.base}/reporting/exports/${out.job.id}/file`).expect(409);
      await other.admin.client.get(`${s.base}/reporting/exports/${out.job.id}/file`).expect(404);
      // The administrator's export screen also serves it, under the report's own permissions.
      await colleague.client.get(`${s.base}/exports/${out.job.id}/file`).expect(200);
      const noRecords = await s.member('school.exports.manage', 'school.exports.download');
      await noRecords.client.get(`${s.base}/exports/${out.job.id}/file`).expect(403);
      const types = (await prisma.auditEvent.findMany({ where: { schoolId: s.id, metadata: { path: ['exportId'], equals: out.job.id } } })).map((e) => e.type).sort();
      expect(types).toEqual(['EXPORT_DOWNLOADED', 'EXPORT_DOWNLOADED', 'EXPORT_GENERATED', 'EXPORT_REQUESTED']);
      await prisma.exportJob.update({ where: { id: out.job.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
      await s.admin.client.get(`${s.base}/reporting/exports/${out.job.id}/file`).expect(409);
    });

    it('records looking at sensitive reports once, and not ordinary reports or the overview', async () => {
      const count = () => prisma.auditEvent.count({ where: { schoolId: s.id } });
      const before = await count();
      await s.dashboard();
      await s.run('student-directory');
      expect(await count()).toBe(before);
      await s.run('fee-reversals');
      await s.run('fee-reversals', { page: 2 });
      expect(await count()).toBe(before + 1);
      const event = await prisma.auditEvent.findFirstOrThrow({ where: { schoolId: s.id, type: 'REPORT_VIEWED' }, orderBy: { occurredAt: 'desc' } });
      expect(event.metadata).toEqual({ report: 'fee-reversals', filters: {} });
    });
  });

  describe('the school’s own date', () => {
    let east: School;
    let west: School;
    beforeAll(async () => {
      east = await school('Auckland School');
      west = await school('New York School');
      await prisma.schoolProfile.update({ where: { schoolId: east.id }, data: { timeZone: 'Pacific/Auckland' } });
      await prisma.schoolProfile.update({ where: { schoolId: west.id }, data: { timeZone: 'America/New_York' } });
    }, 180_000);
    afterEach(() => vi.useRealTimers());

    const contextOf = async (w: School) => (await app.get(AuthorizationService).resolveSchoolContext(w.admin.user.id, w.id))!;
    const at = (instant: string) => vi.useFakeTimers({ toFake: ['Date'], now: new Date(instant) });
    const today = async (w: School) => {
      const board = await app.get(DashboardService).get(await contextOf(w));
      const daily = await reporting.run(await contextOf(w), 'attendance-daily', { filters: {}, page: 1, pageSize: 50 });
      return { date: board.date, attendance: board.attendance!, dailyDates: [...new Set(daily.rows.map((r) => (r as Record<string, unknown>).date))], note: daily.notes[0] };
    };

    it('takes "today" from the school’s time zone on both sides of midnight', async () => {
      // 13:00 in London: already tomorrow in Auckland, still morning in New York.
      at('2026-09-07T13:00:00Z');
      const [auckland, newYork] = [await today(east), await today(west)];
      expect(auckland).toMatchObject({ date: '2026-09-08', attendance: { present: 0, absent: 1, notCounted: 1, draftRegisters: 0 }, dailyDates: ['2026-09-08'] });
      expect(auckland.note).toContain('Pacific/Auckland');
      expect(newYork).toMatchObject({ date: '2026-09-07', attendance: { present: 1, absent: 1, notCounted: 0, draftRegisters: 1 }, dailyDates: ['2026-09-07'] });
      // After midnight UTC it is still the evening before in New York.
      at('2026-09-08T02:00:00Z');
      expect(await today(west)).toMatchObject({ date: '2026-09-07', attendance: { present: 1, absent: 1 } });
    });

    it('fixes the day a daily file is for when it is asked for', async () => {
      at('2026-09-07T13:00:00Z');
      const job = await app.get(ReportExportsService).request(await contextOf(east), 'attendance-daily', { filters: {}, format: 'CSV' });
      const stored = await prisma.exportJob.findUniqueOrThrow({ where: { id: job.id } });
      expect(stored.filters).toMatchObject({ filters: { date: '2026-09-08' } });
    });

    it('dates moments by the school’s day when filtering and showing them', async () => {
      const moment = new Date('2026-09-07T13:00:00Z');
      // Reversals are protected from change; the throwaway database lets the test put one at a chosen moment.
      await migrator.query('ALTER TABLE fee_payment_reversals DISABLE TRIGGER USER');
      for (const w of [east, west]) {
        await prisma.importJob.updateMany({ where: { schoolId: w.id }, data: { uploadedAt: moment } });
        await migrator.query('UPDATE fee_payment_reversals SET reversed_at = $1 WHERE school_id = $2', [moment, w.id]);
      }
      await migrator.query('ALTER TABLE fee_payment_reversals ENABLE TRIGGER USER');
      for (const [w, day, not] of [[east, '2026-09-08', '2026-09-07'], [west, '2026-09-07', '2026-09-08']] as const) {
        expect((await w.run('import-history', { from: day, to: day })).total, w.name).toBeGreaterThan(0);
        expect((await w.run('import-history', { from: not, to: not })).total, w.name).toBe(0);
        expect((await w.run('fee-reversals', { from: day, to: day })).rows, w.name).toMatchObject([{ reversedOn: day }]);
        expect((await w.run('fee-reversals', { from: not, to: not })).total, w.name).toBe(0);
      }
    });
  });

  describe('missing scores and consistency', () => {
    let w: School;
    const extra: { id: string; componentId: string }[] = [];
    beforeAll(async () => {
      w = await school('Many Exams School');
      const c = w.admin.client;
      for (let i = 1; i <= 27; i++) {
        const exam = await w.post('/exams/examinations', { academicYearId: w.year.id, name: `Test ${String(i).padStart(2, '0')}`, gradingSystemId: w.grading.id, absentPolicy: 'INCOMPLETE', unitIds: [w.a.id, w.b.id], subjectIds: [w.maths.id] });
        const paper = await w.post(`/exams/examinations/${exam.id}/components`, { name: 'Paper', maxScore: 100, weight: 100 });
        await c.post(`${w.base}/exams/examinations/${exam.id}/activate`).send({}).expect(200);
        await prisma.examination.update({ where: { id: exam.id }, data: { startsOn: new Date(Date.UTC(2026, 8, 1 + i)) } });
        extra.push({ id: exam.id, componentId: (paper.components?.[0]?.id ?? paper.id) as string });
      }
    }, 180_000);
    afterEach(() => vi.restoreAllMocks());
    const names = (body: { rows: { examination: string }[] }) => [...new Set(body.rows.map((r) => r.examination))].sort();

    it('says which examinations it searched, and reaches the older ones by batch', async () => {
      const first = await w.run('exam-missing-scores', { pageSize: 200 });
      expect(first.coverage).toMatchObject({ complete: false, batch: 1, batches: 2, from: 1, to: 25, total: 28 });
      expect(first.notes).toContain(first.coverage.description);
      expect(first.coverage.description).toMatch(/^Not a complete search/);
      expect(first.total).toBe(50);
      expect(names(first)).not.toContain('Term 1');

      const older = await w.run('exam-missing-scores', { examinationBatch: 2 });
      expect(older.coverage).toMatchObject({ complete: false, from: 26, to: 28 });
      expect(names(older)).toEqual(['Term 1', 'Test 01', 'Test 02']);
      expect((await w.run('exam-missing-scores', { examinationBatch: 3 })).coverage).toMatchObject({ complete: false, from: 0, to: 0 });
      expect((await w.run('exam-missing-scores', { examinationId: w.exam.id })).coverage).toMatchObject({ complete: true, total: 1 });
      expect((await w.run('student-directory')).coverage).toBeNull();

      const partial = await file(w, 'exam-missing-scores');
      expect(partial.job.fileName).toContain('examinations-1-25-of-28');
      expect(partial.lines).toHaveLength(51);
      expect((await file(w, 'exam-missing-scores', { filters: { examinationId: w.exam.id } })).job.fileName).not.toContain('examinations-');
    }, 60_000);

    it('reads every sheet as of the moment the report began', async () => {
      const scores = app.get(ExamScoresService);
      const original = scores.sheets.bind(scores);
      const later = extra[0]!; // Test 01, read after Test 02
      let changed = false;
      vi.spyOn(scores, 'sheets').mockImplementation(async (...args) => {
        const out = await original(...args);
        if (!changed) {
          changed = true;
          await w.admin.client.put(`${w.base}/exams/examinations/${later.id}/scores`).send({ subjectId: w.maths.id, unitId: w.b.id, entries: [{ enrollmentId: w.esi.enrollmentId, componentId: later.componentId, state: 'ENTERED', score: 70 }] }).expect(200);
        }
        return out;
      });
      const sheetsOf = async () => (await w.run('exam-missing-scores', { examinationBatch: 2 })).rows.filter((r: { examination: string }) => r.examination === 'Test 01').length;
      expect(await sheetsOf()).toBe(2);
      expect(changed).toBe(true);
      expect(await sheetsOf()).toBe(1);
    });

    it('reads the whole setup checklist from that moment too', async () => {
      const roles = app.get(SchoolRolesService);
      const original = roles.isCurrent.bind(roles);
      vi.spyOn(roles, 'isCurrent').mockImplementationOnce(async (...args) => {
        await prisma.subject.updateMany({ where: { schoolId: w.id }, data: { status: 'INACTIVE' } });
        return original(...args);
      });
      const state = async () => (await w.run('school-setup')).rows.find((r: { item: string }) => r.item === 'Subjects are set up').state;
      expect(await state()).toBe('Done');
      expect(await state()).toBe('To do');
    });
  });
});
