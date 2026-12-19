import { Injectable } from '@nestjs/common';
import { AttendancePermissions as A } from '../../../access/permissions/attendance.permissions.js';
import { ExamPermissions as E } from '../../../access/permissions/exams.permissions.js';
import { StudentPermissions as S } from '../../../access/permissions/student.permissions.js';
import { AttendanceRegistersService } from '../../../attendance/attendance-registers.service.js';
import { ExamScoresService } from '../../../exams/exam-scores.service.js';
import { ExamSupport } from '../../../exams/exam-support.js';
import { Prisma } from '../../../generated/prisma/client.js';
import { nameKeyOf } from '../../../registrations/registration-catalogue.js';
import { EnrollmentsService } from '../../../students/enrollments.service.js';
import { conflict, invalid, skip, type Adapter, type Context, type Plan } from '../adapter.js';
import type { Field, Values } from '../fields.js';
import { day, enrolmentIn, findStudent, findUnit, findYear, isoOf, label, once } from './lookup.js';

const admission: Field = { key: 'admissionNumber', label: 'Admission number', type: 'text', required: true, aliases: ['Admission no', 'Adm No', 'Student number', 'Student ID'] };
const year: Field = { key: 'academicYear', label: 'Academic year', type: 'text', required: true, aliases: ['Year'] };
const unit: Field = { key: 'unit', label: 'Class', type: 'text', aliases: ['Form', 'Grade', 'Level'] };

const ENROLMENT_FIELDS: Field[] = [
  admission, year, { ...unit, required: true },
  { key: 'enrolledOn', label: 'Enrolled on', type: 'date', required: true, aliases: ['Start date'] },
  { key: 'status', label: 'Status', type: 'enum', values: ['ACTIVE', 'PROMOTED', 'REPEATED', 'GRADUATED', 'WITHDRAWN', 'TRANSFERRED'], mappable: true, aliases: ['Outcome'] },
  { key: 'endedOn', label: 'Ended on', type: 'date', aliases: ['End date'] },
  { key: 'rollNumber', label: 'Roll number', type: 'text', aliases: ['Roll no'] },
];
const ATTENDANCE_FIELDS: Field[] = [
  admission,
  { key: 'date', label: 'Date', type: 'date', required: true },
  { key: 'status', label: 'Attendance status', type: 'text', required: true, mappable: true, aliases: ['Status', 'Attendance', 'Mark'] },
  { key: 'session', label: 'Session', type: 'text' },
  { ...year, required: false },
  unit,
  { key: 'remark', label: 'Remark', type: 'text', aliases: ['Comment'] },
];
const SCORE_FIELDS: Field[] = [
  admission, year,
  { key: 'examination', label: 'Examination', type: 'text', required: true, aliases: ['Exam'] },
  { key: 'subject', label: 'Subject', type: 'text', required: true },
  { key: 'component', label: 'Component', type: 'text', required: true, aliases: ['Assessment'] },
  { key: 'score', label: 'Score', type: 'decimal', aliases: ['Mark', 'Marks'] },
  { key: 'state', label: 'Absent or exempt', type: 'enum', values: ['ABSENT', 'EXEMPT'], mappable: true, aliases: ['State'] },
  { key: 'maxScore', label: 'Maximum score', type: 'decimal', aliases: ['Out of', 'Max'] },
  { key: 'weight', label: 'Weight', type: 'decimal' },
];

@Injectable()
export class AcademicAdapters {
  constructor(
    private readonly enrollments: EnrollmentsService,
    private readonly registers: AttendanceRegistersService,
    private readonly exams: ExamSupport,
    private readonly scores: ExamScoresService,
  ) {}

  list(): Adapter[] {
    return [
      { type: 'ENROLLMENTS', label: 'Enrolments', schemaVersion: 1, fields: ENROLMENT_FIELDS, modes: ['CREATE_ONLY', 'HISTORICAL'], permissions: [S.ENROLLMENTS_MANAGE], plan: (c, v) => this.enrolment(c, v) },
      {
        type: 'ATTENDANCE', label: 'Attendance history', schemaVersion: 1, fields: ATTENDANCE_FIELDS, modes: ['HISTORICAL'],
        permissions: [A.MARK, A.REGISTERS_CREATE, A.SCOPE_ALL], plan: (c, v) => this.attendance(c, v), finish: (c, ids) => this.submit(c, ids),
      },
      { type: 'EXAM_SCORES', label: 'Examination scores', schemaVersion: 1, fields: SCORE_FIELDS, modes: ['HISTORICAL'], permissions: [E.SCORES_ENTER, E.SCOPE_ALL], plan: (c, v) => this.score(c, v) },
    ];
  }

  private async enrolment(c: Context, values: Values): Promise<Plan> {
    const schoolId = c.school.schoolId;
    const student = await findStudent(c, values.admissionNumber);
    if (!student) return invalid(`No student has the admission number ${values.admissionNumber as string}`);
    const found = await findYear(c, values.academicYear as string);
    if (!found) return invalid(`There is no academic year called "${values.academicYear as string}"`);
    const match = await findUnit(c, found.id, values.unit as string);
    if (!match.unit) return invalid(match.problem!);
    const status = (values.status ?? 'ACTIVE') as 'ACTIVE' | 'PROMOTED' | 'REPEATED' | 'GRADUATED' | 'WITHDRAWN' | 'TRANSFERRED';
    const enrolledOn = values.enrolledOn as string;
    const endedOn = values.endedOn as string | undefined;
    const rollNumber = (values.rollNumber as string | undefined) ?? null;
    if (status === 'ACTIVE' && endedOn) return invalid('A running enrolment has no end date');
    if (status !== 'ACTIVE') {
      if (c.mode !== 'HISTORICAL') return invalid('Ended enrolments are history: choose the historical import policy');
      if (!endedOn) return invalid('An ended enrolment needs the date it ended');
      if (endedOn < enrolledOn) return invalid('It cannot end before it starts');
      if (endedOn > c.today) return invalid('An end date cannot be in the future');
    }
    if (enrolledOn < isoOf(found.startDate) || enrolledOn > isoOf(found.endDate) || (endedOn && endedOn > isoOf(found.endDate))) {
      return invalid(`The dates are outside ${found.name} (${isoOf(found.startDate)} to ${isoOf(found.endDate)})`);
    }

    const key = status === 'ACTIVE' ? `${student.id}:${found.id}:active` : `${student.id}:${found.id}:${match.unit.id}:${enrolledOn}`;
    const others = await c.tx.enrollment.findMany({ where: { schoolId, studentId: student.id, academicYearId: found.id } });
    const same = others.find((e) => e.unitId === match.unit.id && isoOf(e.enrolledOn) === enrolledOn);
    if (same) {
      return same.status === status && (same.endedOn ? isoOf(same.endedOn) : undefined) === endedOn
        ? skip(key, `${label(student)} already has this enrolment`)
        : conflict(`${label(student)} has this enrolment with a different status or end date`, key);
    }
    const end = endedOn ?? '9999-12-31';
    const overlap = others.find((e) => isoOf(e.enrolledOn) < end && (e.endedOn ? isoOf(e.endedOn) : '9999-12-31') > enrolledOn);
    if (overlap) return conflict(`${label(student)} already has an enrolment in ${found.name} covering those dates`, key);

    if (status === 'ACTIVE') {
      if (student.status !== 'ACTIVE') return invalid(`${label(student)} is ${student.status.toLowerCase()}; only active students can be enrolled`);
      const openYear = await this.enrollments.openYear(c.tx, schoolId, found.id);
      await this.enrollments.placeableUnit(c.tx, schoolId, openYear.id, match.unit.id);
    }
    return {
      outcome: 'CREATE', keys: [key],
      apply: async () => {
        const place = { academicYearId: found.id, unitId: match.unit.id, enrolledOn: day(enrolledOn), rollNumber };
        let id: string;
        if (status === 'ACTIVE') id = (await this.enrollments.begin(c.tx, schoolId, c.school.userId, student.id, place, { kind: 'ENROLLED', note: 'Imported' })).id;
        else {
          id = (await c.tx.enrollment.create({ data: { schoolId, studentId: student.id, ...place, status, endedOn: day(endedOn!), createdByUserId: c.school.userId } })).id;
          await c.tx.enrollmentTransition.create({
            data: { schoolId, studentId: student.id, kind: 'ENROLLED', toEnrollmentId: id, toUnitId: match.unit.id, note: `Imported past enrolment (${status.toLowerCase()})`, performedByUserId: c.school.userId },
          });
        }
        await this.enrollmentAudit(c, student.id, id, status, found.name, match.unit.name);
        return id;
      },
    };
  }

  private enrollmentAudit(c: Context, studentId: string, enrollmentId: string, status: string, academicYear: string, unitName: string) {
    return c.tx.auditEvent.create({
      data: { type: 'STUDENT_ENROLLMENT_CHANGED', schoolId: c.school.schoolId, actorUserId: c.school.userId, metadata: { action: 'imported', studentId, enrollmentId, status, academicYear, unit: unitName } },
    });
  }

  private async attendance(c: Context, values: Values): Promise<Plan> {
    const schoolId = c.school.schoolId;
    const date = values.date as string;
    const student = await findStudent(c, values.admissionNumber);
    if (!student) return invalid(`No student has the admission number ${values.admissionNumber as string}`);
    const enrolments = await c.tx.enrollment.findMany({
      where: { schoolId, studentId: student.id, enrolledOn: { lte: day(date) }, OR: [{ endedOn: null }, { endedOn: { gte: day(date) } }] },
      include: { year: true },
    });
    const named = values.academicYear ? await findYear(c, (values.academicYear as string)) : null;
    if (values.academicYear && !named) return invalid(`There is no academic year called "${values.academicYear as string}"`);
    const inYear = enrolments.filter((e) => (!named || e.academicYearId === named.id) && date >= isoOf(e.year.startDate) && date <= isoOf(e.year.endDate));
    if (inYear.length !== 1) return invalid(inYear.length ? 'The student had several enrolments on that date; give the academic year' : `${label(student)} was not enrolled on ${date}`);
    const enrolment = inYear[0];

    // The class as it was that day: a later change of class is looked through.
    const moved = await c.tx.enrollmentTransition.findFirst({
      where: { schoolId, fromEnrollmentId: enrolment.id, kind: 'PLACEMENT_CHANGED', effectiveOn: { gt: day(date) } },
      orderBy: [{ performedAt: 'asc' }, { id: 'asc' }],
    });
    const unitId = moved?.fromUnitId ?? enrolment.unitId;
    if (values.unit) {
      const match = await findUnit(c, enrolment.academicYearId, (values.unit as string));
      if (!match.unit) return invalid(match.problem!);
      if (match.unit.id !== unitId) return conflict(`${label(student)} was not in ${match.unit.name} on ${date}`);
    }

    const settings = await once(c, 'attendance:settings', () => c.tx.attendanceSettings.findUnique({ where: { schoolId } }));
    let sessionId: string | undefined;
    if (settings?.mode === 'SESSION') {
      const sessions = await once(c, 'attendance:sessions', () => c.tx.attendanceSession.findMany({ where: { schoolId, active: true } }));
      const session = sessions.find((s) => nameKeyOf(s.name) === nameKeyOf((values.session as string | undefined) ?? ''));
      if (!session) return invalid(values.session ? `"${values.session as string}" is not one of the school's sessions` : 'This school records attendance by session: give the session');
      sessionId = session.id;
    } else if (values.session) return invalid('This school records attendance daily, without sessions');

    const statuses = await once(c, 'attendance:statuses', () => c.tx.attendanceStatus.findMany({ where: { schoolId, active: true } }));
    const status = statuses.find((s) => nameKeyOf(s.name) === nameKeyOf(String(values.status)));
    if (!status) return invalid(statuses.length ? `"${values.status as string}" is not one of the school's attendance statuses` : 'Set up the school’s attendance statuses first');
    const remark = (values.remark as string | undefined) ?? null;
    if (remark && remark.length > 300) return invalid('Remark may have at most 300 characters');
    await this.registers.checkDay(c.tx, schoolId, enrolment.year, day(date));

    const key = `${student.id}:${date}:${sessionId ?? ''}`;
    const register = await c.tx.attendanceRegister.findFirst({ where: { schoolId, unitId, date: day(date), sessionId: sessionId ?? null } });
    const entry = register && (await c.tx.attendanceEntry.findFirst({ where: { registerId: register.id, enrollmentId: enrolment.id } }));
    if (entry?.statusId) {
      return entry.statusId === status.id
        ? skip(key, 'This attendance is already recorded')
        : conflict(`${date} is already recorded as ${entry.statusName}; correct it on the register`, key);
    }
    if (register && register.status !== 'DRAFT') return conflict(`The register for ${date} has been submitted; correct it there`, key);
    if (register && !entry) return conflict(`${label(student)} is not on the register for ${date}`, key);
    return {
      outcome: 'CREATE', keys: [key],
      apply: async () => {
        let target = await c.tx.attendanceRegister.findFirst({ where: { schoolId, unitId, date: day(date), sessionId: sessionId ?? null } });
        if (!target) {
          const scope = { all: true, userId: c.school.userId, permissions: new Set<string>() };
          const id = await this.registers.insert(c.tx, c.school, scope, { academicYearId: enrolment.academicYearId, unitId, date, sessionId }, { historical: true });
          target = await c.tx.attendanceRegister.findUniqueOrThrow({ where: { id } });
        }
        await this.registers.apply(c.tx, schoolId, c.school.userId, target, [{ enrollmentId: enrolment.id, statusId: status.id, remark }], []);
        return (await c.tx.attendanceEntry.findFirstOrThrow({ where: { registerId: target.id, enrollmentId: enrolment.id } })).id;
      },
    };
  }

  private async submit(c: Parameters<NonNullable<Adapter['finish']>>[0], entryIds: string[]) {
    if (!c.options.submitRegisters || entryIds.length === 0) return undefined;
    const schoolId = c.school.schoolId;
    const registers = await c.tx.attendanceRegister.findMany({
      where: { schoolId, status: 'DRAFT', entries: { some: { id: { in: entryIds } }, none: { statusId: null } } },
      select: { id: true },
    });
    const scope = { all: true, userId: c.school.userId, permissions: new Set<string>() };
    for (const register of registers) await this.registers.submitIn(c.tx, c.school, scope, register.id, false, { historical: true });
    return `${registers.length} complete register(s) submitted`;
  }

  private async score(c: Context, values: Values): Promise<Plan> {
    const schoolId = c.school.schoolId;
    const student = await findStudent(c, values.admissionNumber);
    if (!student) return invalid(`No student has the admission number ${values.admissionNumber as string}`);
    const found = await findYear(c, (values.academicYear as string));
    if (!found) return invalid(`There is no academic year called "${values.academicYear as string}"`);
    const exam = await once(c, `exam:${found.id}:${nameKeyOf(String(values.examination))}`, () =>
      c.tx.examination.findFirst({ where: { schoolId, academicYearId: found.id, nameKey: nameKeyOf(String(values.examination)) } }),
    );
    if (!exam) return invalid(`There is no examination called "${values.examination as string}" in ${found.name}. Set it up, with its components, first.`);
    if (exam.status !== 'ACTIVE') return invalid(`${exam.name} is ${exam.status.toLowerCase()}; scores can only be added while it is active`);
    const facts = await once(c, `exam:facts:${exam.id}`, () => this.exams.loadExam(c.tx, schoolId, exam.id));
    const eligible = await once(c, `exam:eligible:${exam.id}`, () => this.exams.eligible(c.tx, schoolId, facts));
    const match = await enrolmentIn(c, student.id, found.id, undefined);
    const mine = eligible.filter((e) => e.studentId === student.id);
    const seat = mine.find((e) => e.enrollmentId === match.enrollment?.id) ?? (mine.length === 1 ? mine[0] : undefined);
    if (!seat) return invalid(`${label(student)} did not sit ${exam.name} in one identifiable class`);
    const subjects = await once(c, `exam:subjects:${exam.id}:${seat.unitId}`, () => this.exams.subjectsForClass(c.tx, schoolId, exam.id, seat.unitId));
    const wanted = nameKeyOf(String(values.subject));
    const subject = subjects.find((s) => nameKeyOf(s.name) === wanted || nameKeyOf((s as { code?: string | null }).code ?? '') === wanted);
    if (!subject) return invalid(`"${values.subject as string}" is not a subject of ${exam.name} for this class`);
    const components = await once(c, `exam:components:${exam.id}:${subject.id}`, () => this.exams.componentsFor(c.tx, schoolId, exam.id, subject.id));
    const component = components.find((x) => nameKeyOf(x.name) === nameKeyOf(String(values.component)));
    if (!component) return invalid(`"${values.component as string}" is not a component of ${subject.name} in ${exam.name}`);
    // The file's own maximum and weight must agree with how the school set the examination up, or the number means something else.
    if (values.maxScore !== undefined && !component.maxScore.eq(values.maxScore as string)) return conflict(`The file says ${component.name} is out of ${values.maxScore as string}; the examination says ${component.maxScore.toFixed(2)}`);
    if (values.weight !== undefined && !component.weight.eq(values.weight as string)) return conflict(`The file gives ${component.name} a weight of ${values.weight as string}; the examination gives ${component.weight.toFixed(2)}`);

    const score = values.score as string | undefined;
    const state = values.state as 'ABSENT' | 'EXEMPT' | undefined;
    if (score !== undefined && state) return invalid('Give either a score or absent/exempt, not both');
    if (score === undefined && !state) return invalid('The score is blank. A missing score is not zero: leave the row out, or say absent or exempt.');
    if (score !== undefined && new Prisma.Decimal(score).gt(component.maxScore)) return invalid(`${score} is above the maximum of ${component.maxScore.toFixed(2)}`);

    const key = `${component.id}:${subject.id}:${seat.enrollmentId}`;
    const existing = await c.tx.examScore.findFirst({ where: { componentId: component.id, subjectId: subject.id, enrollmentId: seat.enrollmentId } });
    if (existing) {
      const same = state ? existing.state === state : existing.state === 'ENTERED' && existing.score!.eq(score!);
      return same ? skip(key, 'This score is already recorded') : conflict('A different score is already recorded; change it on the score sheet', key);
    }
    const result = await c.tx.examResult.findFirst({ where: { examinationId: exam.id, subjectId: subject.id, enrollmentId: seat.enrollmentId } });
    if (result && ['UNDER_REVIEW', 'APPROVED', 'FINALIZED'].includes(result.status)) return conflict(`The result is already ${result.status.toLowerCase().replace('_', ' ')}; it cannot be added to by import`, key);
    return {
      outcome: 'CREATE', keys: [key],
      apply: async () => {
        const scope = { all: true, userId: c.school.userId, permissions: new Set<string>() };
        await this.scores.enterIn(c.tx, c.school, scope, exam.id, {
          subjectId: subject.id, unitId: seat.unitId, entries: [{ enrollmentId: seat.enrollmentId, componentId: component.id, state: state ?? 'ENTERED', score: score ?? null }],
        });
        return (await c.tx.examScore.findFirstOrThrow({ where: { componentId: component.id, subjectId: subject.id, enrollmentId: seat.enrollmentId } })).id;
      },
    };
  }
}
