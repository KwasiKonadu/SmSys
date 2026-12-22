import { Injectable } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import type { EnrollmentStatus, TransitionKind } from '../generated/prisma/enums.js';
import { assertFresh, conflict, invalid, isoDate, notFound, toDate } from '../school-config/config-support.js';
import { FROZEN_YEAR_STATUSES } from '../school-config/config-support.js';
import { uniqueViolation } from '../staff/staff-support.js';
import type { Outcome } from './student-schemas.js';
import { nameOf, StudentSupport } from './student-support.js';
import { announce } from '../notifications/announce.js';
import { schoolDate } from '../school-config/business-date.js';
import { applyFees, MOVED_CLASS, releaseFees } from '../fees/auto-fees.js';

const frozen = (status: string) => (FROZEN_YEAR_STATUSES as readonly string[]).includes(status);

/** How each way of ending an enrolment is recorded, on the enrolment, on the movement, and on the student. */
export const OUTCOMES = {
  PROMOTE: { enrollment: 'PROMOTED', transition: 'PROMOTED', student: null, continues: true },
  REPEAT: { enrollment: 'REPEATED', transition: 'REPEATED', student: null, continues: true },
  GRADUATE: { enrollment: 'GRADUATED', transition: 'GRADUATED', student: 'GRADUATED', continues: false },
  WITHDRAW: { enrollment: 'WITHDRAWN', transition: 'WITHDRAWN', student: 'WITHDRAWN', continues: false },
  TRANSFER: { enrollment: 'TRANSFERRED', transition: 'TRANSFERRED', student: 'TRANSFERRED', continues: false },
} as const satisfies Record<Outcome, { enrollment: EnrollmentStatus; transition: TransitionKind; student: string | null; continues: boolean }>;

const rowSelect = {
  id: true, studentId: true, academicYearId: true, unitId: true, status: true, enrolledOn: true, endedOn: true, rollNumber: true,
  placementNote: true, updatedAt: true,
  student: { select: { admissionNumber: true, status: true, person: { select: { firstName: true, otherNames: true, lastName: true } } } },
  year: { select: { id: true, name: true, status: true } },
  unit: { select: { id: true, name: true, code: true } },
} satisfies Prisma.EnrollmentSelect;
type Row = Prisma.EnrollmentGetPayload<{ select: typeof rowSelect }>;

export const presentEnrollment = (e: Row) => ({
  id: e.id,
  studentId: e.studentId,
  student: { id: e.studentId, name: nameOf(e.student.person), admissionNumber: e.student.admissionNumber, status: e.student.status },
  academicYear: { id: e.year.id, name: e.year.name, status: e.year.status },
  unit: e.unit,
  status: e.status,
  enrolledOn: isoDate(e.enrolledOn),
  endedOn: e.endedOn ? isoDate(e.endedOn) : null,
  rollNumber: e.rollNumber,
  placementNote: e.placementNote,
  updatedAt: e.updatedAt,
});

/**
 * Annual enrolment: a student's place in one academic year. The permanent
 * student record carries no class. Years and units come from the school's
 * configuration (Stage 5) and are only read here. A student has at most one
 * running enrolment per year (a database rule); years may overlap, so nothing
 * here assumes a single school-wide calendar.
 */
@Injectable()
export class EnrollmentsService {
  constructor(private readonly s: StudentSupport) {}

  // --- Rules shared with progression ---

  /** The year, which must exist in the school and not be frozen (completed or archived). */
  async openYear(tx: Prisma.TransactionClient, schoolId: string, academicYearId: string, field = 'academicYearId') {
    const year = await tx.academicYear.findFirst({ where: { id: academicYearId, schoolId } });
    if (!year) throw invalid(field, 'Choose an academic year of this school');
    if (frozen(year.status)) throw conflict('ACADEMIC_YEAR_LOCKED', `${year.name} is ${year.status.toLowerCase()}; its enrolments are history and cannot be added to`);
    return year;
  }

  /** The unit, which must belong to the school, be active, and be valid in the year (unscoped, or scoped to it). */
  async placeableUnit(tx: Prisma.TransactionClient, schoolId: string, yearId: string, unitId: string, field = 'unitId') {
    const unit = await tx.structureUnit.findFirst({ where: { id: unitId, schoolId } });
    if (!unit) throw invalid(field, 'Choose a class of this school');
    if (unit.academicYearId && unit.academicYearId !== yearId) throw invalid(field, `${unit.name} belongs to another academic year`);
    if (unit.status !== 'ACTIVE') throw invalid(field, `${unit.name} is archived`);
    return unit;
  }

  /** Starts an enrolment and records the movement. The caller has taken the school lock. */
  async begin(
    tx: Prisma.TransactionClient,
    schoolId: string,
    actorUserId: string,
    studentId: string,
    place: { academicYearId: string; unitId: string; enrolledOn: Date; rollNumber?: string | null; placementNote?: string | null },
    link: { kind: TransitionKind; fromEnrollmentId?: string; fromUnitId?: string; batchId?: string; note?: string | null },
  ) {
    const exists = await tx.enrollment.findFirst({ where: { schoolId, studentId, academicYearId: place.academicYearId, status: 'ACTIVE' } });
    if (exists) throw conflict('ENROLLMENT_EXISTS', 'This student is already enrolled in that academic year. Change their class instead.');
    const row = await tx.enrollment.create({
      data: { schoolId, studentId, academicYearId: place.academicYearId, unitId: place.unitId, enrolledOn: place.enrolledOn, rollNumber: place.rollNumber ?? null, placementNote: place.placementNote ?? null, createdByUserId: actorUserId },
    });
    await tx.enrollmentTransition.create({
      data: {
        schoolId, studentId, kind: link.kind, fromEnrollmentId: link.fromEnrollmentId ?? null, toEnrollmentId: row.id,
        fromUnitId: link.fromUnitId ?? null, toUnitId: place.unitId, batchId: link.batchId ?? null, note: link.note ?? null, performedByUserId: actorUserId,
      },
    });
    await applyFees(tx, this.s.config, schoolId, actorUserId, { enrollmentId: row.id });
    return row;
  }

  /**
   * Ends a running enrolment with an outcome. A leaving outcome also moves the
   * student's own status, unless they still run another enrolment elsewhere.
   * Returns whether the student's status changed and how many running enrolments remain.
   */
  async finish(
    tx: Prisma.TransactionClient,
    schoolId: string,
    actorUserId: string,
    enrollment: { id: string; studentId: string; unitId: string; enrolledOn: Date },
    outcome: Outcome,
    options: { endedOn: Date; batchId?: string; note?: string | null; toEnrollmentId?: string },
  ) {
    const rule = OUTCOMES[outcome];
    await tx.enrollment.update({ where: { id: enrollment.id }, data: { status: rule.enrollment, endedOn: options.endedOn < enrollment.enrolledOn ? enrollment.enrolledOn : options.endedOn } });
    // Continuing outcomes were already linked to the new enrolment when it began.
    if (!rule.continues) {
      await tx.enrollmentTransition.create({
        data: {
          schoolId, studentId: enrollment.studentId, kind: rule.transition, fromEnrollmentId: enrollment.id, fromUnitId: enrollment.unitId,
          batchId: options.batchId ?? null, note: options.note ?? null, performedByUserId: actorUserId,
        },
      });
    }
    // The permanent status is decided only after looking at the student's other enrolments, in this transaction
    // (which holds the school lock, so a simultaneous ending or enrolment cannot slip between the check and the change).
    const remaining = await tx.enrollment.count({ where: { schoolId, studentId: enrollment.studentId, status: 'ACTIVE' } });
    if (!rule.student || remaining > 0) return { studentChanged: false, remaining };
    const student = await tx.student.findUniqueOrThrow({ where: { id: enrollment.studentId }, select: { status: true } });
    // Only an active student becomes a leaver; any other status was set deliberately and is left alone.
    if (student.status !== 'ACTIVE') return { studentChanged: false, remaining };
    await tx.student.update({ where: { id: enrollment.studentId }, data: { status: rule.student } });
    return { studentChanged: true, remaining };
  }

  // --- Reading ---

  async list(schoolId: string, q: { studentId?: string; academicYearId?: string; unitId?: string; status?: EnrollmentStatus; state: 'current' | 'ended' | 'all'; page: number; pageSize: number }) {
    const where: Prisma.EnrollmentWhereInput = {
      schoolId,
      ...(q.studentId && { studentId: q.studentId }),
      ...(q.academicYearId && { academicYearId: q.academicYearId }),
      ...(q.unitId && { unitId: q.unitId }),
      ...(q.status ? { status: q.status } : q.state === 'current' ? { status: 'ACTIVE' } : q.state === 'ended' ? { status: { not: 'ACTIVE' } } : {}),
    };
    const [total, rows] = await Promise.all([
      this.s.prisma.enrollment.count({ where }),
      this.s.prisma.enrollment.findMany({
        where, select: rowSelect, skip: (q.page - 1) * q.pageSize, take: q.pageSize,
        orderBy: [{ student: { person: { lastName: 'asc' } } }, { student: { person: { firstName: 'asc' } } }, { id: 'asc' }],
      }),
    ]);
    return { items: rows.map(presentEnrollment), total, page: q.page, pageSize: q.pageSize };
  }

  /** A student's enrolments, newest first, and every movement between classes and years. */
  async history(schoolId: string, studentId: string) {
    if (!(await this.s.prisma.student.findFirst({ where: { id: studentId, schoolId }, select: { id: true } }))) throw notFound('Student');
    const [rows, transitions] = await Promise.all([
      this.s.prisma.enrollment.findMany({ where: { schoolId, studentId }, select: rowSelect, orderBy: [{ enrolledOn: 'desc' }, { id: 'desc' }] }),
      this.s.prisma.enrollmentTransition.findMany({
        where: { schoolId, studentId },
        select: {
          id: true, kind: true, performedAt: true, note: true, batchId: true,
          fromEnrollment: { select: { year: { select: { name: true } } } },
          toEnrollment: { select: { year: { select: { name: true } } } },
          fromUnit: { select: { name: true } }, toUnit: { select: { name: true } },
          performedBy: { select: { fullName: true } },
        },
        orderBy: [{ performedAt: 'desc' }, { id: 'desc' }],
      }),
    ]);
    return {
      enrollments: rows.map(presentEnrollment),
      transitions: transitions.map((t) => ({
        id: t.id, kind: t.kind, performedAt: t.performedAt, note: t.note, batchId: t.batchId,
        fromYear: t.fromEnrollment?.year.name ?? null, toYear: t.toEnrollment?.year.name ?? null,
        fromUnit: t.fromUnit?.name ?? null, toUnit: t.toUnit?.name ?? null, performedBy: t.performedBy.fullName,
      })),
    };
  }

  /** What the student takes, enrolment by enrolment: the class's compulsory subjects and the electives chosen. */
  async subjects(schoolId: string, studentId: string) {
    if (!(await this.s.prisma.student.findFirst({ where: { id: studentId, schoolId }, select: { id: true } }))) throw notFound('Student');
    const enrollments = await this.s.prisma.enrollment.findMany({
      where: { schoolId, studentId },
      select: { id: true, status: true, year: { select: { id: true, name: true, status: true, periods: { select: { id: true, name: true }, orderBy: { startDate: 'asc' } } } }, unit: { select: { id: true, name: true } }, electives: { select: { subjectId: true } } },
      orderBy: [{ enrolledOn: 'desc' }, { id: 'desc' }],
    });
    const offerings = await this.s.prisma.subjectOffering.findMany({
      where: { schoolId, unitId: { in: enrollments.map((e) => e.unit.id) }, subject: { status: 'ACTIVE' } },
      select: { unitId: true, requirement: true, subject: { select: { id: true, name: true, code: true, category: { select: { name: true } } } } },
      orderBy: { subject: { name: 'asc' } },
    });
    return {
      enrollments: enrollments.map((e) => {
        const chosen = new Set(e.electives.map((c) => c.subjectId));
        return {
          id: e.id, status: e.status, academicYear: { id: e.year.id, name: e.year.name, status: e.year.status }, periods: e.year.periods, unit: e.unit,
          subjects: offerings.filter((o) => o.unitId === e.unit.id).map((o) => ({
            id: o.subject.id, name: o.subject.name, code: o.subject.code, category: o.subject.category?.name ?? null,
            requirement: o.requirement, taken: o.requirement === 'COMPULSORY' || chosen.has(o.subject.id),
          })),
        };
      }),
    };
  }

  // --- Writing ---

  /** Sets the electives of one enrolment to exactly those given. */
  async chooseElectives(schoolId: string, actorUserId: string, id: string, input: { subjectIds: string[] }) {
    const studentId = await this.s.write(schoolId, async (tx) => {
      const e = await tx.enrollment.findFirst({ where: { id, schoolId }, include: { year: true, unit: true, student: { include: { person: true } } } });
      if (!e) throw notFound('Enrolment');
      if (frozen(e.year.status)) throw conflict('ACADEMIC_YEAR_LOCKED', `${e.year.name} is ${e.year.status.toLowerCase()}; its subjects cannot be changed`);
      const ids = [...new Set(input.subjectIds)];
      const offered = await tx.subjectOffering.count({ where: { schoolId, unitId: e.unitId, requirement: 'ELECTIVE', subjectId: { in: ids } } });
      if (offered !== ids.length) throw invalid('subjectIds', `Choose electives offered in ${e.unit.name}`);
      await tx.enrollmentElective.deleteMany({ where: { schoolId, enrollmentId: id } });
      await tx.enrollmentElective.createMany({ data: ids.map((subjectId) => ({ schoolId, enrollmentId: id, subjectId })) });
      await this.s.record(tx, 'STUDENT_ENROLLMENT_CHANGED', schoolId, actorUserId, {
        action: 'electives_changed', enrollmentId: id, studentId: e.studentId, name: nameOf(e.student.person), academicYear: e.year.name, count: ids.length,
      });
      return e.studentId;
    });
    return this.subjects(schoolId, studentId);
  }

  async enroll(schoolId: string, actorUserId: string, studentId: string, input: { academicYearId: string; unitId: string; enrolledOn?: string; rollNumber?: string | null; placementNote?: string | null }) {
    const id = await this.s
      .write(schoolId, async (tx) => {
        const student = await tx.student.findFirst({ where: { id: studentId, schoolId }, include: { person: true } });
        if (!student) throw notFound('Student');
        if (student.status !== 'ACTIVE') throw conflict('STUDENT_NOT_ACTIVE', `${nameOf(student.person)} is ${student.status.toLowerCase()}. Only active students can be enrolled.`);
        const year = await this.openYear(tx, schoolId, input.academicYearId);
        const unit = await this.placeableUnit(tx, schoolId, year.id, input.unitId);
        const row = await this.begin(tx, schoolId, actorUserId, studentId, { academicYearId: year.id, unitId: unit.id, enrolledOn: input.enrolledOn ? toDate(input.enrolledOn) : await schoolDate(tx, schoolId), rollNumber: input.rollNumber, placementNote: input.placementNote }, { kind: 'ENROLLED' });
        await this.s.record(tx, 'STUDENT_ENROLLMENT_CHANGED', schoolId, actorUserId, {
          action: 'enrolled', studentId, name: nameOf(student.person), enrollmentId: row.id, academicYear: year.name, unit: unit.name, unitId: unit.id, academicYearId: year.id,
        });
        await announce(tx, [{ schoolId, type: 'student.enrolled', dedupeKey: `student.enrolled:${row.id}`, actorUserId, studentId, unitId: unit.id, vars: { class_name: unit.name, academic_year: year.name } }]);
        return row.id;
      })
      .catch((error) => {
        throw uniqueViolation(error, 'ENROLLMENT_EXISTS', 'This student is already enrolled in that academic year');
      });
    return this.one(schoolId, id);
  }

  private async one(schoolId: string, id: string) {
    const row = await this.s.prisma.enrollment.findFirst({ where: { id, schoolId }, select: rowSelect });
    if (!row) throw notFound('Enrolment');
    return presentEnrollment(row);
  }

  /** A change of class is recorded as a movement (from, to, who, when). Roll number and note are plain edits. */
  async place(schoolId: string, actorUserId: string, id: string, input: { unitId?: string; rollNumber?: string | null; placementNote?: string | null; note?: string | null; expectedUpdatedAt?: string }) {
    await this.s.write(schoolId, async (tx) => {
      const before = await tx.enrollment.findFirst({ where: { id, schoolId }, include: { year: true, unit: true, student: { include: { person: true } } } });
      if (!before) throw notFound('Enrolment');
      assertFresh(before.updatedAt, input.expectedUpdatedAt);
      if (before.status !== 'ACTIVE') throw conflict('ENROLLMENT_ENDED', 'This enrolment has ended. Enrol the student again instead.');
      if (frozen(before.year.status)) throw conflict('ACADEMIC_YEAR_LOCKED', `${before.year.name} is ${before.year.status.toLowerCase()}; its enrolments cannot be changed`);
      const data: Prisma.EnrollmentUncheckedUpdateInput = {};
      const fields: string[] = [];
      if ('rollNumber' in input && (input.rollNumber ?? null) !== before.rollNumber) { data.rollNumber = input.rollNumber ?? null; fields.push('rollNumber'); }
      if ('placementNote' in input && (input.placementNote ?? null) !== before.placementNote) { data.placementNote = input.placementNote ?? null; fields.push('placementNote'); }
      let moved: string | null = null;
      if (input.unitId && input.unitId !== before.unitId) {
        const unit = await this.placeableUnit(tx, schoolId, before.academicYearId, input.unitId);
        data.unitId = unit.id;
        moved = unit.name;
        fields.push('unit');
        await tx.enrollmentTransition.create({
          data: { schoolId, studentId: before.studentId, kind: 'PLACEMENT_CHANGED', fromEnrollmentId: id, toEnrollmentId: id, fromUnitId: before.unitId, toUnitId: unit.id, note: input.note ?? null, performedByUserId: actorUserId },
        });
      }
      if (fields.length === 0) return;
      await tx.enrollment.update({ where: { id }, data });
      // The fee follows the class, unless money has been paid towards the old one.
      if (moved) {
        const covering = await tx.feeConfigurationUnit.findMany({ where: { schoolId, unitId: input.unitId, academicYearId: before.academicYearId }, select: { feeConfigurationId: true } });
        // A charge tied to no configured fee (an imported one) is left alone.
        await releaseFees(tx, this.s.config, schoolId, actorUserId, { enrollmentId: id, feeConfigurationId: { not: null, notIn: covering.map((c) => c.feeConfigurationId) } }, MOVED_CLASS);
        await applyFees(tx, this.s.config, schoolId, actorUserId, { enrollmentId: id });
      }
      await this.s.record(tx, 'STUDENT_ENROLLMENT_CHANGED', schoolId, actorUserId, {
        action: moved ? 'placement_changed' : 'updated', enrollmentId: id, studentId: before.studentId, name: nameOf(before.student.person),
        academicYear: before.year.name, fields, ...(moved && { from: before.unit.name, to: moved }),
      });
    });
    return this.one(schoolId, id);
  }

  /** Ends one enrolment by transfer, withdrawal or graduation. Moving up a class is progression, which also opens the next enrolment. */
  async end(schoolId: string, actorUserId: string, id: string, input: { outcome: 'TRANSFER' | 'WITHDRAW' | 'GRADUATE'; endedOn?: string; note?: string | null; expectedUpdatedAt?: string }) {
    await this.s.write(schoolId, async (tx) => {
      const row = await tx.enrollment.findFirst({ where: { id, schoolId }, include: { year: true, student: { include: { person: true } } } });
      if (!row) throw notFound('Enrolment');
      assertFresh(row.updatedAt, input.expectedUpdatedAt);
      if (row.status !== 'ACTIVE') throw conflict('ENROLLMENT_ENDED', 'This enrolment has already ended');
      if (row.year.status === 'ARCHIVED') throw conflict('ACADEMIC_YEAR_LOCKED', `${row.year.name} is archived; its enrolments cannot be changed`);
      const { studentChanged, remaining } = await this.finish(tx, schoolId, actorUserId, row, input.outcome, { endedOn: input.endedOn ? toDate(input.endedOn) : await schoolDate(tx, schoolId), note: input.note });
      await this.s.record(tx, 'STUDENT_ENROLLMENT_CHANGED', schoolId, actorUserId, {
        action: 'ended', enrollmentId: id, studentId: row.studentId, name: nameOf(row.student.person), academicYear: row.year.name,
        outcome: OUTCOMES[input.outcome].enrollment, studentStatusChanged: studentChanged, remainingEnrollments: remaining,
      });
    });
    return this.one(schoolId, id);
  }
}
