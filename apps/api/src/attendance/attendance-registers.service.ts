import { Injectable } from '@nestjs/common';
import type { SchoolContext } from '../access/school-context.js';
import { AttendancePermissions as P } from '../access/permissions/index.js';
import { Prisma } from '../generated/prisma/client.js';
import type { AttendanceCounts } from '../generated/prisma/enums.js';
import { conflict, FROZEN_YEAR_STATUSES, invalid, isoDate, notFound, toDate } from '../school-config/config-support.js';
import { uniqueViolation } from '../staff/staff-support.js';
import { nameOf } from '../students/student-support.js';
import type { RegisterInput, RegisterQuery } from './attendance-schemas.js';
import { type AttendanceEvent, announceAttendance, AttendanceSupport, type Scope } from './attendance-support.js';
import { schoolDate } from '../school-config/business-date.js';


type Tx = Prisma.TransactionClient;

export interface ListRow {
  id: string; date: Date; status: string; session_name: string | null; academic_year_id: string; academic_year_name: string; unit_id: string; unit_name: string;
  submitted_at: Date | null; reopen_count: number; eligible: bigint; marked: bigint; present: bigint; absent: bigint; excluded: bigint;
}

const countsOf = (c: { eligible: bigint | number; marked: bigint | number; present: bigint | number; absent: bigint | number; excluded: bigint | number }) => {
  const eligible = Number(c.eligible);
  const marked = Number(c.marked);
  return { eligible, marked, unmarked: eligible - marked, present: Number(c.present), absent: Number(c.absent), excluded: Number(c.excluded) };
};
/** The state to show: a draft with unmarked students is "incomplete". */
const stateOf = (status: string, unmarked: number) => (status === 'DRAFT' && unmarked > 0 ? 'INCOMPLETE' : status);

@Injectable()
export class AttendanceRegistersService {
  constructor(private readonly s: AttendanceSupport) {}

  // --- Reading ---

  async list(schoolId: string, scope: Scope, q: RegisterQuery) {
    const limited = await this.s.limitedUnits(this.s.prisma, schoolId, scope);
    if (limited && limited.length === 0) return { items: [], total: 0, page: q.page, pageSize: q.pageSize };
    const where = [Prisma.sql`r.school_id = ${schoolId}::uuid`];
    if (q.academicYearId) where.push(Prisma.sql`r.academic_year_id = ${q.academicYearId}::uuid`);
    if (q.unitId) where.push(Prisma.sql`r.unit_id = ${q.unitId}::uuid`);
    if (q.sessionId) where.push(Prisma.sql`r.session_id = ${q.sessionId}::uuid`);
    if (q.status === 'OPEN') where.push(Prisma.sql`r.status IN ('DRAFT', 'REOPENED')`);
    else if (q.status) where.push(Prisma.sql`r.status = ${q.status}::register_status`);
    if (q.from) where.push(Prisma.sql`r.date >= ${q.from}::date`);
    if (q.to) where.push(Prisma.sql`r.date <= ${q.to}::date`);
    if (limited) where.push(Prisma.sql`r.unit_id IN (${Prisma.join(limited.map((u) => Prisma.sql`${u}::uuid`))})`);
    const cond = Prisma.join(where, ' AND ');
    const [rows, total] = await Promise.all([
      // The page is chosen first, so only its own registers' entries are read, however many the school has.
      this.s.prisma.$queryRaw<ListRow[]>`
        WITH page AS (
          SELECT r.id, r.date, r.status::text AS status, r.session_name, r.academic_year_id, y.name AS academic_year_name, r.unit_id, u.name AS unit_name, r.submitted_at, r.reopen_count
          FROM attendance_registers r
          JOIN academic_years y ON y.school_id = r.school_id AND y.id = r.academic_year_id
          JOIN structure_units u ON u.school_id = r.school_id AND u.id = r.unit_id
          WHERE ${cond}
          ORDER BY r.date DESC, u.name, r.session_name NULLS FIRST, r.id
          LIMIT ${q.pageSize} OFFSET ${(q.page - 1) * q.pageSize}
        )
        SELECT p.*, c.*
        FROM page p
        CROSS JOIN LATERAL (
          SELECT COUNT(e.id) AS eligible, COUNT(e.status_id) AS marked,
                 COUNT(e.id) FILTER (WHERE e.counts_as = 'PRESENT') AS present, COUNT(e.id) FILTER (WHERE e.counts_as = 'ABSENT') AS absent, COUNT(e.id) FILTER (WHERE e.counts_as = 'EXCLUDED') AS excluded
          FROM attendance_entries e WHERE e.register_id = p.id
        ) c
        ORDER BY p.date DESC, p.unit_name, p.session_name NULLS FIRST, p.id`,
      this.s.prisma.$queryRaw<{ n: bigint }[]>`SELECT COUNT(*) AS n FROM attendance_registers r WHERE ${cond}`,
    ]);
    return {
      items: rows.map((r) => {
        const c = countsOf(r);
        return { id: r.id, date: isoDate(r.date), status: r.status, state: stateOf(r.status, c.unmarked), session: r.session_name, academicYear: { id: r.academic_year_id, name: r.academic_year_name }, unit: { id: r.unit_id, name: r.unit_name }, submittedAt: r.submitted_at?.toISOString() ?? null, reopenCount: r.reopen_count, counts: c };
      }),
      total: Number(total[0].n), page: q.page, pageSize: q.pageSize,
    };
  }

  /** One register with its entries. Remarks are shown only to people who may record or correct them. */
  async get(schoolId: string, scope: Scope, id: string) {
    const register = await this.s.prisma.attendanceRegister.findFirst({
      where: { id, schoolId },
      include: { academicYear: { select: { id: true, name: true, status: true } }, unit: { select: { id: true, name: true } }, responsible: { select: { id: true, firstName: true, lastName: true } } },
    });
    if (!register || !(await this.s.canWorkWith(this.s.prisma, schoolId, scope, register.unitId, register.academicYearId, register.date))) throw notFound('Register');
    const entries = await this.s.prisma.attendanceEntry.findMany({
      where: { schoolId, registerId: id },
      include: { enrollment: { select: { rollNumber: true, student: { select: { id: true, admissionNumber: true, person: { select: { firstName: true, otherNames: true, lastName: true } } } } } } },
    });
    const users = await this.s.prisma.user.findMany({
      where: { id: { in: [register.createdByUserId, register.submittedByUserId, ...entries.map((e) => e.recordedByUserId)].filter(Boolean) as string[] } }, select: { id: true, fullName: true },
    });
    const who = (userId: string | null) => users.find((u) => u.id === userId)?.fullName ?? null;
    const remarks = scope.permissions.has(P.MARK) || scope.permissions.has(P.CORRECT);
    const reopenings = await this.s.prisma.attendanceReopening.findMany({ where: { schoolId, registerId: id }, orderBy: { reopenedAt: 'asc' } });
    const items = entries
      .map((e) => ({
        enrollmentId: e.enrollmentId,
        student: { id: e.studentId, name: nameOf(e.enrollment.student.person), admissionNumber: e.enrollment.student.admissionNumber, rollNumber: e.enrollment.rollNumber, sortKey: `${e.enrollment.student.person.lastName} ${e.enrollment.student.person.firstName}`.toLowerCase() },
        status: e.statusId ? { id: e.statusId, name: e.statusName!, countsAs: e.countsAs! } : null,
        remark: remarks ? e.remark : null,
        recordedBy: who(e.recordedByUserId), recordedAt: e.recordedAt?.toISOString() ?? null,
      }))
      .sort((a, b) => a.student.sortKey.localeCompare(b.student.sortKey) || a.enrollmentId.localeCompare(b.enrollmentId))
      .map((e) => ({ ...e, student: { id: e.student.id, name: e.student.name, admissionNumber: e.student.admissionNumber, rollNumber: e.student.rollNumber } }));
    const counts = countsOf({
      eligible: entries.length, marked: entries.filter((e) => e.statusId).length,
      present: entries.filter((e) => e.countsAs === 'PRESENT').length, absent: entries.filter((e) => e.countsAs === 'ABSENT').length, excluded: entries.filter((e) => e.countsAs === 'EXCLUDED').length,
    });
    return {
      id: register.id, date: isoDate(register.date), status: register.status, state: stateOf(register.status, counts.unmarked),
      academicYear: register.academicYear, unit: register.unit, session: register.sessionName, sessionId: register.sessionId,
      responsible: register.responsible ? { id: register.responsible.id, name: `${register.responsible.firstName} ${register.responsible.lastName}` } : null,
      createdBy: who(register.createdByUserId), createdAt: register.createdAt.toISOString(),
      submittedBy: who(register.submittedByUserId), submittedAt: register.submittedAt?.toISOString() ?? null, reopenCount: register.reopenCount,
      reopenings: reopenings.map((r) => ({ reason: r.reason, reopenedAt: r.reopenedAt.toISOString() })),
      counts, entries: items,
    };
  }

  async corrections(schoolId: string, scope: Scope, id: string) {
    await this.get(schoolId, scope, id);
    const rows = await this.s.prisma.attendanceCorrection.findMany({
      where: { schoolId, registerId: id }, orderBy: [{ correctedAt: 'asc' }, { id: 'asc' }],
      include: { entry: { select: { studentId: true, enrollment: { select: { student: { select: { person: { select: { firstName: true, otherNames: true, lastName: true } } } } } } } } },
    });
    const users = await this.s.prisma.user.findMany({ where: { id: { in: rows.map((r) => r.correctedByUserId) } }, select: { id: true, fullName: true } });
    return {
      items: rows.map((c) => ({
        id: c.id, studentId: c.entry.studentId, student: nameOf(c.entry.enrollment.student.person), previous: c.previousStatusName, previousRemark: c.previousRemark, next: c.newStatusName, newRemark: c.newRemark,
        reason: c.reason, correctedBy: users.find((u) => u.id === c.correctedByUserId)?.fullName ?? null, correctedAt: c.correctedAt.toISOString(),
      })),
    };
  }

  // --- Creating ---

  /**
   * Who is on the register: enrolments in the year whose placement on that date was this class. Students who
   * enrolled after the date, or whose enrolment had ended before it, are not eligible. A class change recorded
   * after the date is looked through, so history is read as it was.
   */
  private eligible(tx: Tx, schoolId: string, yearId: string, unitId: string, date: Date) {
    return tx.$queryRaw<{ id: string; student_id: string }[]>`
      SELECT e.id, e.student_id FROM enrollments e
      WHERE e.school_id = ${schoolId}::uuid AND e.academic_year_id = ${yearId}::uuid
        AND e.enrolled_on <= ${date}::date AND (e.ended_on IS NULL OR e.ended_on >= ${date}::date)
        AND COALESCE(
          (SELECT t.from_unit_id FROM enrollment_transitions t
            WHERE t.school_id = e.school_id AND t.from_enrollment_id = e.id AND t.kind = 'PLACEMENT_CHANGED' AND t.effective_on > ${date}::date
            ORDER BY t.performed_at ASC, t.id ASC LIMIT 1),
          e.unit_id) = ${unitId}::uuid`;
  }

  /** A day attendance can be recorded for: inside the year, not ahead, a working day and not a closure. */
  async checkDay(tx: Tx, schoolId: string, year: { name: string; startDate: Date; endDate: Date }, date: Date) {
    if (date < year.startDate || date > year.endDate) throw invalid('date', `The date is outside ${year.name} (${isoDate(year.startDate)} to ${isoDate(year.endDate)})`);
    if (date > (await schoolDate(tx, schoolId))) throw invalid('date', 'Attendance cannot be recorded for a future date');
    const profile = await tx.schoolProfile.findUnique({ where: { schoolId }, select: { workingDays: true } });
    const weekday = date.getUTCDay() === 0 ? 7 : date.getUTCDay();
    if (!(profile?.workingDays ?? [1, 2, 3, 4, 5]).includes(weekday)) throw conflict('NOT_A_SCHOOL_DAY', 'That date is not one of the school\'s working days');
    const closure = await tx.attendanceClosure.findFirst({ where: { schoolId, date } });
    if (closure) throw conflict('NOT_A_SCHOOL_DAY', `The school is closed on that date: ${closure.reason}`);
  }

  /** Opens a register, with everyone enrolled on the day, inside the caller's transaction (which holds the school lock). */
  async insert(tx: Tx, school: SchoolContext, scope: Scope, input: RegisterInput, { historical = false } = {}) {
    const schoolId = school.schoolId;
    const date = toDate(input.date);
    await this.s.ensureDefaults(tx, schoolId);
    const settings = await tx.attendanceSettings.findUniqueOrThrow({ where: { schoolId } });
    let sessionName: string | null = null;
    if (settings.mode === 'SESSION') {
      if (!input.sessionId) throw invalid('sessionId', 'Choose the attendance session');
      const session = await tx.attendanceSession.findFirst({ where: { id: input.sessionId, schoolId } });
      if (!session || !session.active) throw invalid('sessionId', 'Choose one of the school\'s active attendance sessions');
      sessionName = session.name;
    } else if (input.sessionId) {
      throw invalid('sessionId', 'This school records attendance daily, without sessions');
    }
    const year = await tx.academicYear.findFirst({ where: { id: input.academicYearId, schoolId } });
    if (!year) throw invalid('academicYearId', 'Choose an academic year of this school');
    if (!historical && (FROZEN_YEAR_STATUSES as readonly string[]).includes(year.status)) throw conflict('ACADEMIC_YEAR_LOCKED', `${year.name} is ${year.status.toLowerCase()}; new registers cannot be opened in it`);
    const unit = await tx.structureUnit.findFirst({ where: { id: input.unitId, schoolId } });
    if (!unit) throw invalid('unitId', 'Choose a class of this school');
    if (unit.academicYearId && unit.academicYearId !== year.id) throw invalid('unitId', `${unit.name} belongs to another academic year`);
    if (!historical && unit.status !== 'ACTIVE') throw invalid('unitId', `${unit.name} is archived`);
    await this.checkDay(tx, schoolId, year, date);
    if (!(await this.s.canWorkWith(tx, schoolId, scope, unit.id, year.id, date))) throw notFound('Class');

    let responsibleStaffId: string | null = null;
    if (input.responsibleStaffId) {
      const staff = await tx.staff.findFirst({ where: { id: input.responsibleStaffId, schoolId, status: 'ACTIVE' }, select: { id: true } });
      if (!staff) throw invalid('responsibleStaffId', 'Choose an active staff member of this school');
      responsibleStaffId = staff.id;
    } else if (!historical) {
      responsibleStaffId = (await tx.staff.findFirst({ where: { schoolId, userId: school.userId, status: 'ACTIVE' }, select: { id: true } }))?.id ?? null;
    }
    const existing = await tx.attendanceRegister.findFirst({ where: { schoolId, unitId: unit.id, date, sessionId: input.sessionId ?? null }, select: { id: true } });
    if (existing) throw conflict('REGISTER_EXISTS', 'A register already exists for this class, date and session', { registerId: existing.id });
    const eligible = await this.eligible(tx, schoolId, year.id, unit.id, date);
    if (eligible.length === 0) throw conflict('NO_ELIGIBLE_STUDENTS', `No student was enrolled in ${unit.name} on that date`);

    const register = await tx.attendanceRegister.create({
      data: { schoolId, academicYearId: year.id, unitId: unit.id, date, sessionId: input.sessionId ?? null, sessionName, responsibleStaffId, createdByUserId: school.userId },
    });
    await tx.attendanceEntry.createMany({ data: eligible.map((e) => ({ schoolId, registerId: register.id, academicYearId: year.id, unitId: unit.id, enrollmentId: e.id, studentId: e.student_id })) });
    await this.s.record(tx, 'ATTENDANCE_REGISTER_CREATED', schoolId, school.userId, {
      registerId: register.id, date: input.date, academicYear: year.name, class: unit.name, session: sessionName, eligible: eligible.length,
    });
    return register.id;
  }

  async create(school: SchoolContext, scope: Scope, input: RegisterInput) {
    const schoolId = school.schoolId;
    try {
      const result = await this.s.write(schoolId, (tx) => this.insert(tx, school, scope, input));
      return await this.get(schoolId, scope, result);
    } catch (error) {
      throw uniqueViolation(error, 'REGISTER_EXISTS', 'A register already exists for this class, date and session');
    }
  }

  // --- Marking ---

  private async openRegister(tx: Tx, schoolId: string, scope: Scope, id: string) {
    const register = await tx.attendanceRegister.findFirst({ where: { id, schoolId }, include: { academicYear: { select: { status: true, name: true } }, unit: { select: { name: true } } } });
    if (!register || !(await this.s.canWorkWith(tx, schoolId, scope, register.unitId, register.academicYearId, register.date))) throw notFound('Register');
    return register;
  }

  private async insertCorrection(
    tx: Tx, schoolId: string, registerId: string, entryId: string, actorUserId: string, reason: string,
    before: { statusName: string | null; countsAs: AttendanceCounts | null; remark: string | null }, after: { statusName: string | null; countsAs: AttendanceCounts | null; remark: string | null },
  ) {
    // The correction's time is the database's transaction time, which the entry guard checks against.
    await tx.$executeRaw`
      INSERT INTO attendance_corrections (id, school_id, register_id, entry_id, previous_status_name, previous_counts_as, previous_remark, new_status_name, new_counts_as, new_remark, reason, corrected_by_user_id)
      VALUES (gen_random_uuid(), ${schoolId}::uuid, ${registerId}::uuid, ${entryId}::uuid, ${before.statusName}, ${before.countsAs}::attendance_counts, ${before.remark},
              ${after.statusName}, ${after.countsAs}::attendance_counts, ${after.remark}, ${reason}, ${actorUserId}::uuid)`;
  }

  /** Applies marks to a draft or reopened register. In a reopened one, each change also leaves a correction record. */
  async apply(tx: Tx, schoolId: string, actorUserId: string, register: { id: string; status: string; date: Date; unitId: string }, marks: { enrollmentId: string; statusId: string | null; remark?: string | null }[], events: AttendanceEvent[]) {
    const entries = await tx.attendanceEntry.findMany({ where: { schoolId, registerId: register.id, enrollmentId: { in: marks.map((m) => m.enrollmentId) } } });
    const byEnrollment = new Map(entries.map((e) => [e.enrollmentId, e]));
    const statuses = await tx.attendanceStatus.findMany({ where: { schoolId, id: { in: marks.flatMap((m) => (m.statusId ? [m.statusId] : [])) } } });
    const reopened = register.status === 'REOPENED' ? await tx.attendanceReopening.findFirst({ where: { schoolId, registerId: register.id }, orderBy: { reopenedAt: 'desc' } }) : null;
    let changed = 0;
    const tally: Record<string, number> = {};
    for (const m of marks) {
      const entry = byEnrollment.get(m.enrollmentId);
      if (!entry) throw invalid('entries', 'A student in the request is not on this register');
      const status = m.statusId ? statuses.find((s) => s.id === m.statusId) : null;
      if (m.statusId && (!status || !status.active)) throw invalid('statusId', 'Choose one of the school\'s active attendance statuses');
      const remark = m.remark === undefined ? entry.remark : m.remark && m.remark.trim() !== '' ? m.remark : null;
      if ((status?.id ?? null) === entry.statusId && remark === entry.remark) continue;
      const before = { statusName: entry.statusName, countsAs: entry.countsAs, remark: entry.remark };
      const after = { statusName: status?.name ?? null, countsAs: status?.countsAs ?? null, remark };
      if (reopened) await this.insertCorrection(tx, schoolId, register.id, entry.id, actorUserId, `Edited while reopened: ${reopened.reason}`, before, after);
      await tx.attendanceEntry.update({
        where: { id: entry.id },
        data: status
          ? { statusId: status.id, statusName: status.name, countsAs: status.countsAs, remark, recordedByUserId: actorUserId, recordedAt: new Date() }
          : { statusId: null, statusName: null, countsAs: null, remark, recordedByUserId: null, recordedAt: null },
      });
      changed++;
      if (status) tally[status.name] = (tally[status.name] ?? 0) + 1;
      if (status?.countsAs === 'ABSENT' && entry.countsAs !== 'ABSENT') {
        events.push({ type: 'attendance.absent', schoolId, registerId: register.id, studentId: entry.studentId, enrollmentId: entry.enrollmentId, date: isoDate(register.date), status: status.name, unitId: register.unitId });
      }
    }
    return { changed, tally };
  }

  async mark(school: SchoolContext, scope: Scope, id: string, marks: { enrollmentId: string; statusId: string | null; remark?: string | null }[], bulk = false) {
    const events: AttendanceEvent[] = [];
    await this.s.write(school.schoolId, async (tx) => {
      const register = await this.openRegister(tx, school.schoolId, scope, id);
      if (register.status === 'SUBMITTED') throw conflict('REGISTER_SUBMITTED', 'This register has been submitted. Use a correction, or ask for it to be reopened.');
      if (register.academicYear.status === 'ARCHIVED') throw conflict('ACADEMIC_YEAR_LOCKED', `${register.academicYear.name} is archived`);
      const { changed, tally } = await this.apply(tx, school.schoolId, school.userId, register, marks, events);
      await announceAttendance(tx, register.unit.name, events);
      if (changed > 0) {
        await this.s.record(tx, 'ATTENDANCE_MARKED', school.schoolId, school.userId, {
          registerId: id, class: register.unit.name, date: isoDate(register.date), changed, bulk, byStatus: Object.entries(tally).map(([k, v]) => `${k}: ${v}`).join('; '),
          reopened: register.status === 'REOPENED',
        });
      }
    });
    return this.get(school.schoolId, scope, id);
  }

  /** Applies one status to the chosen students (default: everyone still unmarked), never silently to anyone else. */
  async markAll(school: SchoolContext, scope: Scope, id: string, input: { statusId: string; enrollmentIds?: string[]; onlyUnmarked: boolean }) {
    const events: AttendanceEvent[] = [];
    await this.s.write(school.schoolId, async (tx) => {
      const register = await this.openRegister(tx, school.schoolId, scope, id);
      if (register.status === 'SUBMITTED') throw conflict('REGISTER_SUBMITTED', 'This register has been submitted. Use a correction, or ask for it to be reopened.');
      const entries = await tx.attendanceEntry.findMany({ where: { schoolId: school.schoolId, registerId: id, ...(input.enrollmentIds ? { enrollmentId: { in: input.enrollmentIds } } : {}) } });
      if (input.enrollmentIds && entries.length !== new Set(input.enrollmentIds).size) throw invalid('enrollmentIds', 'A student in the request is not on this register');
      const targets = entries.filter((e) => !input.onlyUnmarked || e.statusId === null);
      const { changed, tally } = await this.apply(tx, school.schoolId, school.userId, register, targets.map((e) => ({ enrollmentId: e.enrollmentId, statusId: input.statusId })), events);
      await announceAttendance(tx, register.unit.name, events);
      if (changed > 0) {
        await this.s.record(tx, 'ATTENDANCE_MARKED', school.schoolId, school.userId, {
          registerId: id, class: register.unit.name, date: isoDate(register.date), changed, bulk: true, byStatus: Object.entries(tally).map(([k, v]) => `${k}: ${v}`).join('; '), reopened: register.status === 'REOPENED',
        });
      }
    });
    return this.get(school.schoolId, scope, id);
  }

  /** Brings a draft's students up to date: adds those enrolled since it was opened, drops unmarked ones no longer eligible. */
  async sync(school: SchoolContext, scope: Scope, id: string) {
    await this.s.write(school.schoolId, async (tx) => {
      const register = await this.openRegister(tx, school.schoolId, scope, id);
      if (register.status !== 'DRAFT') throw conflict('REGISTER_NOT_DRAFT', 'Only a draft register can be refreshed');
      const eligible = await this.eligible(tx, school.schoolId, register.academicYearId, register.unitId, register.date);
      const entries = await tx.attendanceEntry.findMany({ where: { schoolId: school.schoolId, registerId: id } });
      const have = new Set(entries.map((e) => e.enrollmentId));
      const want = new Set(eligible.map((e) => e.id));
      const add = eligible.filter((e) => !have.has(e.id));
      const drop = entries.filter((e) => !want.has(e.enrollmentId) && e.statusId === null);
      if (add.length) await tx.attendanceEntry.createMany({ data: add.map((e) => ({ schoolId: school.schoolId, registerId: id, academicYearId: register.academicYearId, unitId: register.unitId, enrollmentId: e.id, studentId: e.student_id })) });
      if (drop.length) await tx.attendanceEntry.deleteMany({ where: { id: { in: drop.map((e) => e.id) } } });
      if (add.length || drop.length) {
        await this.s.record(tx, 'ATTENDANCE_MARKED', school.schoolId, school.userId, { registerId: id, action: 'refreshed', added: add.length, removed: drop.length, class: register.unit.name, date: isoDate(register.date) });
      }
    });
    return this.get(school.schoolId, scope, id);
  }

  // --- Submitting, reopening, correcting ---

  async submit(school: SchoolContext, scope: Scope, id: string, confirmIncomplete = false) {
    await this.s.write(school.schoolId, (tx) => this.submitIn(tx, school, scope, id, confirmIncomplete));
    return this.get(school.schoolId, scope, id);
  }

  /** `historical`: the day is long past, so nobody is told about it. */
  async submitIn(tx: Tx, school: SchoolContext, scope: Scope, id: string, confirmIncomplete = false, { historical = false } = {}) {
    const events: AttendanceEvent[] = [];
    const register = await this.openRegister(tx, school.schoolId, scope, id);
    if (register.status === 'SUBMITTED') throw conflict('REGISTER_ALREADY_SUBMITTED', 'This register has already been submitted');
    const unmarked = await tx.attendanceEntry.count({ where: { schoolId: school.schoolId, registerId: id, statusId: null } });
    if (unmarked > 0 && !confirmIncomplete) throw conflict('REGISTER_INCOMPLETE', `${unmarked} student(s) have not been marked. Mark them, or confirm to submit as it is.`, { unmarked });
    const now = new Date();
    await tx.attendanceRegister.update({ where: { id }, data: { status: 'SUBMITTED', submittedByUserId: school.userId, submittedAt: now } });
    const total = await tx.attendanceEntry.count({ where: { schoolId: school.schoolId, registerId: id } });
    await this.s.record(tx, 'ATTENDANCE_REGISTER_SUBMITTED', school.schoolId, school.userId, {
      registerId: id, class: register.unit.name, date: isoDate(register.date), session: register.sessionName, eligible: total, unmarked, resubmitted: register.reopenCount > 0,
    });
    events.push({ type: 'attendance.submitted', schoolId: school.schoolId, registerId: id, unitId: register.unitId, date: isoDate(register.date), submittedByUserId: school.userId });
    if (!historical) await announceAttendance(tx, register.unit.name, events);
  }

  async reopen(school: SchoolContext, scope: Scope, id: string, reason: string) {
    await this.s.write(school.schoolId, async (tx) => {
      const register = await this.openRegister(tx, school.schoolId, scope, id);
      if (register.status !== 'SUBMITTED') throw conflict('REGISTER_NOT_SUBMITTED', 'Only a submitted register can be reopened');
      if (register.academicYear.status === 'ARCHIVED') throw conflict('ACADEMIC_YEAR_LOCKED', `${register.academicYear.name} is archived`);
      await tx.attendanceReopening.create({ data: { schoolId: school.schoolId, registerId: id, reason, reopenedByUserId: school.userId } });
      await tx.attendanceRegister.update({ where: { id }, data: { status: 'REOPENED', reopenCount: { increment: 1 } } });
      await this.s.record(tx, 'ATTENDANCE_REGISTER_REOPENED', school.schoolId, school.userId, { registerId: id, class: register.unit.name, date: isoDate(register.date), reason, reopenCount: register.reopenCount + 1 });
    });
    return this.get(school.schoolId, scope, id);
  }

  /** Changes one entry of a submitted register. The old value is kept in a correction, with the reason. */
  async correct(school: SchoolContext, scope: Scope, id: string, input: { enrollmentId: string; statusId: string; remark?: string | null; reason: string }) {
    const events: AttendanceEvent[] = [];
    await this.s.write(school.schoolId, async (tx) => {
      const register = await this.openRegister(tx, school.schoolId, scope, id);
      if (register.status !== 'SUBMITTED') throw conflict('REGISTER_NOT_SUBMITTED', register.status === 'REOPENED' ? 'This register is open for editing; mark it directly' : 'Only submitted attendance is corrected; mark the draft directly');
      if (register.academicYear.status === 'ARCHIVED') throw conflict('ACADEMIC_YEAR_LOCKED', `${register.academicYear.name} is archived`);
      const entry = await tx.attendanceEntry.findFirst({ where: { schoolId: school.schoolId, registerId: id, enrollmentId: input.enrollmentId } });
      if (!entry) throw invalid('enrollmentId', 'That student is not on this register');
      const status = await tx.attendanceStatus.findFirst({ where: { id: input.statusId, schoolId: school.schoolId } });
      if (!status || !status.active) throw invalid('statusId', 'Choose one of the school\'s active attendance statuses');
      const remark = input.remark === undefined ? entry.remark : input.remark && input.remark.trim() !== '' ? input.remark : null;
      if (status.id === entry.statusId && remark === entry.remark) throw conflict('NO_CHANGE', 'That is already the recorded value');
      const before = { statusName: entry.statusName, countsAs: entry.countsAs, remark: entry.remark };
      await this.insertCorrection(tx, school.schoolId, id, entry.id, school.userId, input.reason, before, { statusName: status.name, countsAs: status.countsAs, remark });
      await tx.attendanceEntry.update({ where: { id: entry.id }, data: { statusId: status.id, statusName: status.name, countsAs: status.countsAs, remark, recordedByUserId: school.userId, recordedAt: new Date() } });
      await this.s.record(tx, 'ATTENDANCE_CORRECTED', school.schoolId, school.userId, {
        registerId: id, entryId: entry.id, studentId: entry.studentId, class: register.unit.name, date: isoDate(register.date), previous: entry.statusName, next: status.name, reason: input.reason,
      });
      events.push({ type: 'attendance.corrected', schoolId: school.schoolId, registerId: id, studentId: entry.studentId, enrollmentId: entry.enrollmentId, previous: entry.statusName, next: status.name, correctedByUserId: school.userId, unitId: register.unitId, date: isoDate(register.date) });
      await announceAttendance(tx, register.unit.name, events);
    });
    return this.get(school.schoolId, scope, id);
  }
}
