import type { NestExpressApplication } from '@nestjs/platform-express';
import { captureMail } from './support/mail.js';
import type pg from 'pg';
import { ExportService } from '../src/data/export/export.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { localDate } from '../src/school-config/business-date.js';
import { as, completeSetup, people, readyForDecision, submittedRegistration, type Client, verified } from './support/onboarding.js';
import { verifyBytes } from './support/verify-package.js';
import { connectMigrator, createTestApp, Fixtures, login, PASSWORD, truncateAll } from './support/test-app.js';

/** One school, from registration to year end, through the application's own routes: no rows are made by hand. */
describe('Foundation journey across modules', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let exporter: ExportService;
  let migrator: pg.Client;

  beforeAll(async () => {
    app = await createTestApp({}, [], captureMail().install);
    prisma = app.get(PrismaService);
    exporter = app.get(ExportService);
    migrator = await connectMigrator();
    await truncateAll(migrator);
  });
  afterAll(async () => {
    await migrator?.end();
    await app?.close();
  });

  const state = {} as {
    schoolId: string; base: string; admin: Client; platform: Client; yearId: string; unitId: string; otherUnitId: string;
    teacher: Client; bursar: Client; registrar: Client; members: Record<string, string>; studentId: string; enrollmentId: string;
    assignmentId: string; staffId: string;
  };

  const ok = async <T = Record<string, never>>(request: PromiseLike<{ status: number; body: unknown }>, ...allowed: number[]) => {
    const response = await request;
    if (!(allowed.length ? allowed : [200, 201, 204]).includes(response.status)) throw new Error(`${response.status} ${JSON.stringify(response.body)}`);
    return response.body as T;
  };

  /** Invites someone and takes the invitation up as a new account. */
  async function join(role: string, fullName: string, email: string) {
    const made = await ok<{ invitationToken: string }>(state.admin.post(`${state.base}/member-invitations`).send({ fullName, email, role }));
    const inspected = await ok<{ appointsAdministrator: boolean; role: string }>(as(app).post('/invitations/inspect').send({ token: made.invitationToken }));
    expect(inspected.appointsAdministrator).toBe(false);
    await ok(as(app).post('/invitations/activate').send({ token: made.invitationToken, password: PASSWORD }));
    const client = as(app, await login(app, email));
    // Taking up an invitation does not prove the address, so the school is closed until it is verified.
    await ok(client.get(`${state.base}/overview`), 403);
    await verified(app, email);
    return client;
  }

  it('A: registers, is approved, appoints its administrator by invitation, sets up and becomes operational', async () => {
    const { admin: platform, registrant } = await people(app, new Fixtures(prisma));
    const id = await submittedRegistration(registrant.client);
    await readyForDecision(platform.client, id);
    const approved = await ok<{ schoolId: string; primaryAdministrator: { invitationToken: string } }>(
      platform.client.post(`/platform/registrations/${id}/approve`).send({ primaryAdministrator: { kind: 'person', fullName: 'Efua Head', email: 'head@school.test' } }),
    );
    await ok(as(app).post('/invitations/activate').send({ token: approved.primaryAdministrator.invitationToken, password: PASSWORD }));
    await verified(app, 'head@school.test');
    Object.assign(state, { schoolId: approved.schoolId, base: `/schools/${approved.schoolId}`, platform: platform.client, admin: as(app, await login(app, 'head@school.test')) });
    const setup = await completeSetup(state.admin, state.schoolId);
    state.yearId = setup.yearId;
    state.unitId = (await ok<{ id: string }>(state.admin.post(`${state.base}/structure/units`).send({ kindId: setup.kindId, name: 'Grade 2' }))).id;
    state.otherUnitId = (await ok<{ id: string }>(state.admin.post(`${state.base}/structure/units`).send({ kindId: setup.kindId, name: 'Grade 3' }))).id;
    await ok(state.admin.post(`${state.base}/setup/complete`).send({}));
    const overview = await ok<{ status: string; timeZone: string; today: string }>(state.admin.get(`${state.base}/overview`));
    expect(overview).toMatchObject({ status: 'OPERATIONAL', timeZone: 'Africa/Accra', today: localDate('Africa/Accra', new Date()) });
  });

  it('invites a teacher, bursar and registrar, each with only their own job’s access', async () => {
    state.teacher = await join('teacher', 'Kwame Teacher', 'teacher@school.test');
    state.bursar = await join('bursar', 'Adwoa Bursar', 'bursar@school.test');
    state.registrar = await join('registrar', 'Yaw Registrar', 'registrar@school.test');
    const members = await ok<{ id: string; user: { email: string }; isPrimaryAdministrator: boolean }[]>(state.admin.get(`${state.base}/members`));
    state.members = Object.fromEntries(members.map((m) => [m.user.email.split('@')[0], m.id]));
    expect(members.filter((m) => m.isPrimaryAdministrator).map((m) => m.user.email)).toEqual(['head@school.test']);

    for (const client of [state.teacher, state.bursar, state.registrar]) {
      await client.get(`${state.base}/member-invitations`).expect(403);
      await client.post(`${state.base}/member-invitations`).send({ fullName: 'X', email: 'x@school.test', role: 'school_admin' }).expect(403);
    }
    await state.teacher.get(`${state.base}/students`).expect(403);
    await state.teacher.get(`${state.base}/fees/payments`).expect(403);
    await state.bursar.get(`${state.base}/staff`).expect(403);
    await state.registrar.get(`${state.base}/fees/payments`).expect(403);

    await state.admin.post(`${state.base}/member-invitations`).send({ fullName: 'Again', email: 'TEACHER@school.test', role: 'teacher' }).expect(409);
    await state.admin.post(`${state.base}/member-invitations`).send({ fullName: 'No', email: 'no@school.test', role: 'platform_admin' }).expect(400);
    // Neither their own access nor the primary administrator's can be changed, by anyone.
    await state.admin.post(`${state.base}/members/${state.members.head}/status`).send({ status: 'ENDED' }).expect(409);
    const deputy = await join('school_admin', 'Deputy Head', 'deputy@school.test');
    await deputy.put(`${state.base}/members/${state.members.head}/roles`).send({ roles: ['teacher'] }).expect(409);
    const { primaryAdministratorUserId } = await prisma.school.findUniqueOrThrow({ where: { id: state.schoolId } });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: primaryAdministratorUserId! } })).email).toBe('head@school.test');
  });

  it('C: makes the teacher a member of staff, links the account and assigns a class', async () => {
    const teacher = await prisma.user.findFirstOrThrow({ where: { email: 'teacher@school.test' } });
    const staff = await ok<{ id: string }>(state.admin.post(`${state.base}/staff`).send({ firstName: 'Kwame', lastName: 'Teacher', staffNumber: 'T1' }));
    state.staffId = staff.id;
    const department = await ok<{ id: string }>(state.admin.post(`${state.base}/staff-departments`).send({ name: 'Basic' }));
    await ok(state.admin.put(`${state.base}/staff/${staff.id}/departments`).send({ departmentIds: [department.id] }));
    await ok(state.admin.put(`${state.base}/staff/${staff.id}/account`).send({ userId: teacher.id }));
    await ok(state.admin.post(`${state.base}/teaching-assignments`).send({ staffId: staff.id, academicYearId: state.yearId, unitIds: [state.unitId], startedOn: '2026-09-01' }));
  });

  it('B: a registrar admits a student with a guardian and enrols them', async () => {
    const student = await ok<{ id: string }>(state.registrar.post(`${state.base}/students`).send({ firstName: 'Ama', lastName: 'Mensah', admissionNumber: 'A-1' }));
    state.studentId = student.id;
    await ok(state.registrar.post(`${state.base}/students/${student.id}/guardians`).send({ person: { firstName: 'Abena', lastName: 'Mensah', phone: '+233244000111' }, relationshipType: 'PARENT' }));
    state.enrollmentId = (await ok<{ id: string }>(state.registrar.post(`${state.base}/students/${student.id}/enrollments`).send({ academicYearId: state.yearId, unitId: state.unitId, enrolledOn: '2026-09-01' }))).id;
  });

  it('D: charges a fee, takes a payment, reverses and replaces it, and keeps every record', async () => {
    const fees = `${state.base}/fees`;
    await ok(state.bursar.post(`${fees}/configurations`).send({ academicYearId: state.yearId, name: 'Tuition', amount: '1000.00', unitIds: [state.unitId] }));
    state.assignmentId = (await ok<{ enrollments: { fee: { id: string } }[] }>(state.bursar.get(`${fees}/students/${state.studentId}`))).enrollments[0].fee.id;
    const methodId = (await ok<{ items: { id: string; name: string }[] }>(state.bursar.get(`${fees}/payment-methods`))).items.find((m) => m.name === 'Cash')!.id;
    const pay = (body: object) => state.bursar.post(`${fees}/assignments/${state.assignmentId}/payments`).send({ amount: '400.00', methodId, ...body });
    interface Assignment { paid: string; balance: string; payments: { id: string; replaces: { paymentId: string; receiptNumber: string } | null; replacedBy: { paymentId: string } | null; reversal: object | null }[] }
    const detail = () => ok<Assignment>(state.bursar.get(`${fees}/assignments/${state.assignmentId}`));

    await ok(pay({}));
    const [wrong] = (await detail()).payments;
    await pay({ replacesPaymentId: wrong.id }).expect(409); // not reversed yet
    await pay({ replacesPaymentId: state.assignmentId }).expect(400); // not a payment
    await ok(state.bursar.post(`${fees}/payments/${wrong.id}/reverse`).send({ reason: 'Keyed against the wrong amount' }));
    await ok(pay({ amount: '450.00', replacesPaymentId: wrong.id }));
    await pay({ replacesPaymentId: wrong.id }).expect(409); // already replaced

    const after = await detail();
    expect(after).toMatchObject({ paid: '450.00', balance: '550.00' });
    const replacement = after.payments.find((p) => p.replaces)!;
    expect(replacement.replaces).toMatchObject({ paymentId: wrong.id, receiptNumber: expect.stringMatching(/^RCT-/) });
    expect(after.payments.find((p) => p.id === wrong.id)).toMatchObject({ replacedBy: { paymentId: replacement.id }, reversal: expect.any(Object) });

    const report = await ok<{ rows: { receipt: string; replaces: string | null }[]; columns: { key: string; type: string }[] }>(state.bursar.get(`${state.base}/reporting/reports/fee-payments/results`));
    expect(report.columns.find((c) => c.key === 'receipt')!.type).toBe('text');
    expect(report.rows.every((r) => r.receipt.startsWith('RCT-'))).toBe(true);
    expect(report.rows.filter((r) => r.replaces)).toHaveLength(1);
  });

  it('takes attendance and scores as the teacher, for their own class only, and finalizes results', async () => {
    const attendance = `${state.base}/attendance`;
    const statuses = (await ok<{ statuses: { id: string; name: string }[] }>(state.admin.get(`${attendance}/settings`))).statuses;
    const register = await ok<{ id: string }>(state.teacher.post(`${attendance}/registers`).send({ academicYearId: state.yearId, unitId: state.unitId, date: '2026-09-07' }));
    await state.teacher.post(`${attendance}/registers`).send({ academicYearId: state.yearId, unitId: state.otherUnitId, date: '2026-09-07' }).expect((r) => expect([403, 404]).toContain(r.status));
    await ok(state.teacher.put(`${attendance}/registers/${register.id}/entries`).send({ entries: [{ enrollmentId: state.enrollmentId, statusId: statuses.find((s) => s.name === 'Present')!.id }] }));
    await ok(state.teacher.post(`${attendance}/registers/${register.id}/submit`).send({}));

    const subject = await ok<{ id: string }>(state.admin.post(`${state.base}/subjects`).send({ name: 'Mathematics' }));
    await ok(state.admin.post(`${state.base}/subjects/${subject.id}/offerings`).send({ unitIds: [state.unitId] }));
    const offering = await prisma.subjectOffering.findFirstOrThrow({ where: { schoolId: state.schoolId, subjectId: subject.id } });
    await ok(state.admin.post(`${state.base}/teaching-assignments`).send({ staffId: state.staffId, academicYearId: state.yearId, offeringIds: [offering.id], startedOn: '2026-09-01' }));
    const exams = `${state.base}/exams`;
    const grading = await ok<{ id: string }>(state.admin.post(`${exams}/grading-systems`).send({ name: 'Letters', bands: [{ label: 'F', minScore: 0 }, { label: 'P', minScore: 50 }] }));
    const exam = await ok<{ id: string }>(state.admin.post(`${exams}/examinations`).send({ academicYearId: state.yearId, name: 'Term 1', gradingSystemId: grading.id, absentPolicy: 'INCOMPLETE', unitIds: [state.unitId], subjectIds: [] }));
    await ok(state.admin.post(`${exams}/examinations/${exam.id}/components`).send({ name: 'Paper', maxScore: 100, weight: 100 }));
    await ok(state.admin.post(`${exams}/examinations/${exam.id}/activate`).send({}));
    const componentId = (await prisma.examComponent.findFirstOrThrow({ where: { examinationId: exam.id } })).id;
    const batch = { subjectId: subject.id, unitId: state.unitId };
    await ok(state.teacher.put(`${exams}/examinations/${exam.id}/scores`).send({ ...batch, entries: [{ enrollmentId: state.enrollmentId, componentId, state: 'ENTERED', score: 72 }] }));
    await state.teacher.post(`${exams}/examinations/${exam.id}/results/finalize`).send(batch).expect(403);
    for (const step of ['calculate', 'review', 'approve', 'finalize']) await ok(state.admin.post(`${exams}/examinations/${exam.id}/results/${step}`).send(batch));
  });

  it('B and E: progresses the student, keeps the earlier year’s history and exports a package that verifies', async () => {
    const next = await ok<{ id: string }>(state.admin.post(`${state.base}/academic-years`).send({ name: '2027/2028', startDate: '2027-09-01', endDate: '2028-07-31' }));
    await ok(state.registrar.post(`${state.base}/progression`).send({ sourceYearId: state.yearId, targetYearId: next.id, decisions: [{ enrollmentId: state.enrollmentId, outcome: 'PROMOTE', targetUnitId: state.otherUnitId }] }));
    expect(await prisma.enrollment.count({ where: { studentId: state.studentId } })).toBe(2);
    const fee = await ok<{ paid: string }>(state.bursar.get(`${state.base}/fees/assignments/${state.assignmentId}`));
    expect(fee.paid).toBe('450.00');
    const history = await ok<{ rows: unknown[] }>(state.admin.get(`${state.base}/reporting/reports/attendance-student-history/results?student=A-1`));
    expect(history.rows).toHaveLength(1);

    const job = await ok<{ id: string }>(state.admin.post(`${state.base}/exports`).send({ kind: 'FULL_SCHOOL', format: 'ZIP' }));
    while (await exporter.next());
    const download = await state.admin.get(`${state.base}/exports/${job.id}/file`).buffer(true).parse((res, done) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => done(null, Buffer.concat(chunks)));
    }).expect(200);
    const { problems, manifest } = await verifyBytes(download.body as Buffer);
    expect(problems).toEqual([]);
    expect(manifest!.recordCounts).toMatchObject({ students: 1, enrollments: 2, fee_payments: 2, fee_payment_reversals: 1 });
  });

  it('C and F: access ends at once when removed or the school is suspended, and history stays', async () => {
    const member = `${state.base}/members/${state.members.teacher}`;
    await ok(state.admin.put(`${member}/roles`).send({ roles: ['teacher', 'registrar'] }));
    await state.teacher.get(`${state.base}/students`).expect(200);
    await ok(state.admin.post(`${member}/status`).send({ status: 'ENDED' }));
    await state.teacher.get(`${state.base}/students`).expect((r) => expect([403, 404]).toContain(r.status));
    expect(await prisma.staff.count({ where: { schoolId: state.schoolId, id: state.staffId } })).toBe(1);
    expect(await prisma.attendanceRegister.count({ where: { schoolId: state.schoolId } })).toBe(1);
    await ok(state.admin.post(`${member}/status`).send({ status: 'ACTIVE' }));

    await ok(state.platform.post(`/platform/schools/${state.schoolId}/suspend`).send({ reason: 'Under review by the platform' }));
    for (const client of [state.admin, state.bursar, state.teacher]) await client.get(`${state.base}/overview`).expect(403);
    await ok(state.platform.post(`/platform/schools/${state.schoolId}/reactivate`).send({}));

    const actions = (await prisma.auditEvent.findMany({ where: { schoolId: state.schoolId, type: 'SCHOOL_MEMBERSHIP_CHANGED' } })).map((e) => (e.metadata as { action: string }).action);
    expect([...new Set(actions)].sort()).toEqual(['invited', 'joined', 'roles_changed', 'status_changed']);
    expect(JSON.stringify(await prisma.auditEvent.findMany())).not.toContain(PASSWORD);
  });

  it('keeps one school’s members and invitations out of another’s reach, and gives a person from another school a separate account', async () => {
    const fixtures = new Fixtures(prisma);
    const other = await fixtures.school('Other School');
    const user = await fixtures.user({ email: 'other-head@school.test', fullName: 'Other Head' });
    await fixtures.schoolMember(user.id, other.id, ['school.profile.read', 'school.members.read', 'school.members.manage']);
    const otherAdmin = as(app, await login(app, user.email));
    await otherAdmin.post(`/schools/${other.id}/members/${state.members.teacher}/status`).send({ status: 'ENDED' }).expect(404);
    await otherAdmin.get(`${state.base}/members`).expect(404);
    // Someone who holds less than a role cannot hand it out: members.manage comes only with the administrator role,
    // which carries everything.
    const made = await ok<{ invitationToken: string }>(state.admin.post(`${state.base}/member-invitations`).send({ fullName: 'Other Head', email: user.email, role: 'bursar' }));
    const pending = await ok<{ items: { id: string; email: string }[] }>(state.admin.get(`${state.base}/member-invitations`));
    expect(pending.items.map((i) => i.email)).toEqual([user.email]);
    await otherAdmin.delete(`/schools/${other.id}/member-invitations/${pending.items[0].id}`).expect(404);
    await state.bursar.post('/invitations/accept').send({ token: made.invitationToken }).expect(404);
    // Their account at the other school does not follow them here; a new one is made for this school.
    await otherAdmin.post('/invitations/accept').send({ token: made.invitationToken }).expect(404);
    await ok(as(app).post('/invitations/activate').send({ token: made.invitationToken, password: 'Bursar-At-This-School-9!' }));
    await otherAdmin.get(`${state.base}/fees/payments`).expect(404);
    expect(await prisma.user.count({ where: { email: user.email } })).toBe(2);
  });
});
