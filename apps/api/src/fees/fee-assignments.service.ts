import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { conflict, invalid, isoDate, notFound } from '../school-config/config-support.js';
import { nameOf } from '../students/student-support.js';
import { uniqueViolation } from '../staff/staff-support.js';
import type { AssignmentQuery } from './fee-schemas.js';
import { FeeSupport, fmt, Money, statusOf, totalsFor } from './fee-support.js';
import { announce } from '../notifications/announce.js';
import { schoolDate } from '../school-config/business-date.js';
import { presentReplacement, replacementInclude } from './fee-payments.service.js';

export interface AssignmentRow {
  id: string; student_id: string; enrollment_id: string; academic_year_id: string; unit_id: string; fee_configuration_id: string | null;
  academic_year_name: string; unit_name: string; description: string; amount: string; currency: string; assigned_on: Date; created_at: Date;
  superseded_at: Date | null; first_name: string; other_names: string | null; last_name: string; admission_number: string | null;
  enrollment_status: string; paid: string; reversed: string; total: bigint;
}

/** The fee, the student's name and what stands paid: one row per assignment, computed from the payment rows. */
export const ASSIGNMENT_FROM = Prisma.sql`
  FROM fee_assignments a
  JOIN students st ON st.school_id = a.school_id AND st.id = a.student_id
  JOIN people pe ON pe.school_id = st.school_id AND pe.id = st.person_id
  JOIN enrollments en ON en.school_id = a.school_id AND en.id = a.enrollment_id
  LEFT JOIN LATERAL (
    SELECT COALESCE(SUM(p.amount) FILTER (WHERE r.id IS NULL), 0) AS paid,
           COALESCE(SUM(p.amount) FILTER (WHERE r.id IS NOT NULL), 0) AS reversed
    FROM fee_payments p
    LEFT JOIN fee_payment_reversals r ON r.school_id = p.school_id AND r.payment_id = p.id
    WHERE p.school_id = a.school_id AND p.assignment_id = a.id
  ) t ON true`;

export const STATUS_SQL = Prisma.sql`(CASE WHEN a.superseded_at IS NOT NULL THEN 'SUPERSEDED' WHEN t.paid >= a.amount THEN 'PAID' WHEN t.paid > 0 THEN 'PARTIALLY_PAID' WHEN t.reversed > 0 THEN 'REVERSED' ELSE 'UNPAID' END)`;

export const ASSIGNMENT_COLUMNS = Prisma.sql`
  a.id, a.student_id, a.enrollment_id, a.academic_year_id, a.unit_id, a.fee_configuration_id, a.academic_year_name, a.unit_name, a.description,
  a.amount::text AS amount, a.currency, a.assigned_on, a.created_at, a.superseded_at, pe.first_name, pe.other_names, pe.last_name, st.admission_number,
  en.status::text AS enrollment_status, t.paid::text AS paid, t.reversed::text AS reversed`;

/** The current assignments (not superseded ones) that match the filters. */
export function assignmentWhere(schoolId: string, q: Omit<AssignmentQuery, 'page' | 'pageSize'>) {
  const parts = [Prisma.sql`a.school_id = ${schoolId}::uuid`, Prisma.sql`a.superseded_at IS NULL`];
  if (q.academicYearId) parts.push(Prisma.sql`a.academic_year_id = ${q.academicYearId}::uuid`);
  if (q.unitId) parts.push(Prisma.sql`a.unit_id = ${q.unitId}::uuid`);
  if (q.configurationId) parts.push(Prisma.sql`a.fee_configuration_id = ${q.configurationId}::uuid`);
  if (q.studentId) parts.push(Prisma.sql`a.student_id = ${q.studentId}::uuid`);
  if (q.status) parts.push(Prisma.sql`${STATUS_SQL} = ${q.status}`);
  if (q.search) {
    const like = `%${q.search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    parts.push(Prisma.sql`(pe.first_name || ' ' || pe.last_name ILIKE ${like} OR COALESCE(st.admission_number, '') ILIKE ${like})`);
  }
  return Prisma.join(parts, ' AND ');
}

export function presentAssignment(r: AssignmentRow) {
  const amount = new Money(r.amount);
  const paid = new Money(r.paid);
  const reversed = new Money(r.reversed);
  return {
    id: r.id,
    student: { id: r.student_id, name: nameOf({ firstName: r.first_name, otherNames: r.other_names, lastName: r.last_name }), admissionNumber: r.admission_number },
    enrollment: { id: r.enrollment_id, status: r.enrollment_status },
    academicYear: { id: r.academic_year_id, name: r.academic_year_name },
    unit: { id: r.unit_id, name: r.unit_name },
    feeConfigurationId: r.fee_configuration_id,
    description: r.description,
    amount: fmt(amount),
    currency: r.currency,
    paid: fmt(paid),
    reversed: fmt(reversed),
    balance: fmt(amount.minus(paid)),
    status: statusOf(amount, paid, reversed, r.superseded_at !== null),
    assignedOn: isoDate(r.assigned_on),
    supersededAt: r.superseded_at?.toISOString() ?? null,
  };
}

const enrollmentInclude = {
  year: { select: { id: true, name: true, status: true } },
  unit: { select: { id: true, name: true } },
  student: { select: { id: true, admissionNumber: true, person: { select: { firstName: true, otherNames: true, lastName: true } } } },
} satisfies Prisma.EnrollmentInclude;
type EnrollmentRow = Prisma.EnrollmentGetPayload<{ include: typeof enrollmentInclude }>;


const assigned = (schoolId: string, actorUserId: string, studentId: string, row: { id: string; description: string; amount: { toFixed(places: number): string }; currency: string }) => ({
  schoolId, type: 'fee.assigned' as const, dedupeKey: `fee.assigned:${row.id}`, actorUserId, studentId, refs: { assignmentId: row.id }, vars: { fee_name: row.description, amount: row.amount.toFixed(2), currency: row.currency },
});
@Injectable()
export class FeeAssignmentsService {
  constructor(private readonly s: FeeSupport) {}

  async list(schoolId: string, q: AssignmentQuery) {
    const where = assignmentWhere(schoolId, q);
    const [rows, total] = await Promise.all([
      this.s.prisma.$queryRaw<AssignmentRow[]>`SELECT ${ASSIGNMENT_COLUMNS} ${ASSIGNMENT_FROM} WHERE ${where}
        ORDER BY pe.last_name, pe.first_name, a.created_at, a.id LIMIT ${q.pageSize} OFFSET ${(q.page - 1) * q.pageSize}`,
      this.s.prisma.$queryRaw<{ n: bigint }[]>`SELECT COUNT(*) AS n ${ASSIGNMENT_FROM} WHERE ${where}`,
    ]);
    return { items: rows.map(presentAssignment), total: Number(total[0].n), page: q.page, pageSize: q.pageSize };
  }

  /** One student's fees, enrolment by enrolment, including fees that were corrected. Payment lines are separate. */
  async forStudent(schoolId: string, studentId: string) {
    const student = await this.s.prisma.student.findFirst({ where: { id: studentId, schoolId }, select: { id: true } });
    if (!student) throw notFound('Student');
    const rows = await this.s.prisma.$queryRaw<AssignmentRow[]>`
      SELECT ${ASSIGNMENT_COLUMNS} ${ASSIGNMENT_FROM} WHERE a.school_id = ${schoolId}::uuid AND a.student_id = ${studentId}::uuid ORDER BY a.created_at DESC, a.id`;
    const enrollments = await this.s.prisma.enrollment.findMany({
      where: { schoolId, studentId }, include: { year: { select: { id: true, name: true } }, unit: { select: { id: true, name: true } } }, orderBy: { enrolledOn: 'desc' },
    });
    const assignments = rows.map(presentAssignment);
    const current = assignments.filter((a) => a.status !== 'SUPERSEDED');
    const totals = new Map<string, { assigned: Money; paid: Money; balance: Money }>();
    for (const a of current) {
      const t = totals.get(a.currency) ?? { assigned: new Money(0), paid: new Money(0), balance: new Money(0) };
      t.assigned = t.assigned.plus(a.amount);
      t.paid = t.paid.plus(a.paid);
      t.balance = t.balance.plus(a.balance);
      totals.set(a.currency, t);
    }
    return {
      enrollments: enrollments.map((e) => ({
        id: e.id, status: e.status, academicYear: e.year, unit: e.unit,
        fee: assignments.find((a) => a.enrollment.id === e.id && a.status !== 'SUPERSEDED') ?? null,
        earlierFees: assignments.filter((a) => a.enrollment.id === e.id && a.status === 'SUPERSEDED'),
      })),
      totals: [...totals].map(([currency, t]) => ({ currency, assigned: fmt(t.assigned), paid: fmt(t.paid), balance: fmt(t.balance) })),
    };
  }

  /** One assignment with its payments, receipts and the corrections around it. */
  async detail(schoolId: string, id: string) {
    const [row] = await this.s.prisma.$queryRaw<AssignmentRow[]>`SELECT ${ASSIGNMENT_COLUMNS} ${ASSIGNMENT_FROM} WHERE a.school_id = ${schoolId}::uuid AND a.id = ${id}::uuid`;
    if (!row) throw notFound('Fee assignment');
    const [payments, correction, replacementFor] = await Promise.all([
      this.s.prisma.feePayment.findMany({
        where: { schoolId, assignmentId: id },
        include: { ...replacementInclude, receipt: { select: { id: true, number: true } }, reversal: { include: { reversedBy: { select: { fullName: true } } } }, recordedBy: { select: { fullName: true } } },
        orderBy: [{ recordedAt: 'asc' }, { id: 'asc' }],
      }),
      this.s.prisma.feeAssignmentCorrection.findUnique({ where: { schoolId_assignmentId: { schoolId, assignmentId: id } } }),
      this.s.prisma.feeAssignmentCorrection.findUnique({ where: { schoolId_replacementId: { schoolId, replacementId: id } } }),
    ]);
    const users = await this.s.prisma.user.findMany({ where: { id: { in: [correction?.correctedByUserId, replacementFor?.correctedByUserId].filter(Boolean) as string[] } }, select: { id: true, fullName: true } });
    const nameOfUser = (userId: string) => users.find((u) => u.id === userId)?.fullName ?? null;
    return {
      ...presentAssignment(row),
      payments: payments.map((p) => ({
        id: p.id, amount: fmt(p.amount), currency: p.currency, paidOn: isoDate(p.paidOn), method: p.methodName, reference: p.reference, payerName: p.payerName, notes: p.notes,
        recordedBy: p.recordedBy.fullName, recordedAt: p.recordedAt.toISOString(),
        receipt: p.receipt ? { id: p.receipt.id, number: p.receipt.number } : null,
        ...presentReplacement(p),
        reversal: p.reversal ? { reason: p.reversal.reason, reversedBy: p.reversal.reversedBy.fullName, reversedAt: p.reversal.reversedAt.toISOString() } : null,
      })),
      correction: correction ? { reason: correction.reason, correctedAt: correction.correctedAt.toISOString(), correctedBy: nameOfUser(correction.correctedByUserId), replacementId: correction.replacementId } : null,
      replacementFor: replacementFor ? { reason: replacementFor.reason, correctedAt: replacementFor.correctedAt.toISOString(), correctedBy: nameOfUser(replacementFor.correctedByUserId), assignmentId: replacementFor.assignmentId } : null,
    };
  }

  // --- Assigning ---

  /** The active fee whose group includes the enrolment's class in the enrolment's year. */
  private async applicableFee(tx: Prisma.TransactionClient, schoolId: string, e: { academicYearId: string; unitId: string }) {
    const link = await tx.feeConfigurationUnit.findFirst({
      where: { schoolId, academicYearId: e.academicYearId, unitId: e.unitId, status: 'ACTIVE' },
      include: { configuration: true },
    });
    return link?.configuration ?? null;
  }

  private snapshot(schoolId: string, actorUserId: string, assignedOn: Date, e: EnrollmentRow, fee: { id: string; name: string; amount: Prisma.Decimal; currency: string }) {
    return {
      schoolId, studentId: e.studentId, enrollmentId: e.id, academicYearId: e.academicYearId, unitId: e.unitId, feeConfigurationId: fee.id,
      academicYearName: e.year.name, unitName: e.unit.name, description: fee.name, amount: fee.amount, currency: fee.currency, assignedOn, assignedByUserId: actorUserId,
    };
  }

  /** Gives one enrolment the fee that applies to its class. */
  async assign(schoolId: string, enrollmentId: string, actorUserId: string) {
    try {
      const id = await this.s.write(schoolId, async (tx) => {
        const e = await tx.enrollment.findFirst({ where: { id: enrollmentId, schoolId }, include: enrollmentInclude });
        if (!e) throw notFound('Enrolment');
        if (e.year.status === 'ARCHIVED') throw conflict('ACADEMIC_YEAR_LOCKED', `${e.year.name} is archived; fees can no longer be assigned in it`);
        if (await tx.feeAssignment.findFirst({ where: { schoolId, enrollmentId, supersededAt: null }, select: { id: true } })) {
          throw conflict('FEE_ALREADY_ASSIGNED', 'This enrolment already has a fee. Use a correction to change it.');
        }
        const fee = await this.applicableFee(tx, schoolId, e);
        if (!fee) throw conflict('NO_APPLICABLE_FEE', `No active fee is configured for ${e.unit.name} in ${e.year.name}`);
        const row = await tx.feeAssignment.create({ data: this.snapshot(schoolId, actorUserId, await schoolDate(tx, schoolId), e, fee) });
        await announce(tx, [assigned(schoolId, actorUserId, e.studentId, row)]);
        await this.s.record(tx, 'FEE_ASSIGNMENT_CHANGED', schoolId, actorUserId, {
          action: 'assigned', assignmentId: row.id, enrollmentId, studentId: e.studentId, academicYear: e.year.name, class: e.unit.name, description: fee.name, amount: fmt(fee.amount), currency: fee.currency,
        });
        return row.id;
      });
      return await this.detail(schoolId, id);
    } catch (error) {
      throw uniqueViolation(error, 'FEE_ALREADY_ASSIGNED', 'This enrolment already has a fee. Use a correction to change it.');
    }
  }

  /** The enrolments of a year, what each would be charged, and which already have a fee. */
  async preview(schoolId: string, q: { academicYearId: string; unitId?: string; configurationId?: string; show: 'unassigned' | 'all' }) {
    const year = await this.s.prisma.academicYear.findFirst({ where: { id: q.academicYearId, schoolId }, select: { id: true, name: true, status: true } });
    if (!year) throw invalid('academicYearId', 'Choose an academic year of this school');
    const unitFilter = q.configurationId
      ? { unitId: { in: (await this.s.prisma.feeConfigurationUnit.findMany({ where: { schoolId, feeConfigurationId: q.configurationId }, select: { unitId: true } })).map((u) => u.unitId) } }
      : q.unitId ? { unitId: q.unitId } : {};
    const LIMIT = 2000;
    const rows = await this.s.prisma.enrollment.findMany({
      where: { schoolId, academicYearId: q.academicYearId, ...unitFilter },
      include: { ...enrollmentInclude, feeAssignments: { where: { supersededAt: null }, select: { id: true, amount: true, currency: true, description: true } } },
      orderBy: [{ student: { person: { lastName: 'asc' } } }, { student: { person: { firstName: 'asc' } } }, { id: 'asc' }],
      take: LIMIT + 1,
    });
    const fees = await this.s.prisma.feeConfigurationUnit.findMany({
      where: { schoolId, academicYearId: q.academicYearId, status: 'ACTIVE' }, include: { configuration: { select: { id: true, name: true, amount: true, currency: true } } },
    });
    const feeByUnit = new Map(fees.map((f) => [f.unitId, f.configuration]));
    const archived = year.status === 'ARCHIVED';
    const items = rows.slice(0, LIMIT).map((e) => {
      const assigned = e.feeAssignments[0] ?? null;
      const fee = feeByUnit.get(e.unitId) ?? null;
      return {
        enrollmentId: e.id, enrollmentStatus: e.status,
        student: { id: e.studentId, name: nameOf(e.student.person), admissionNumber: e.student.admissionNumber },
        unit: e.unit,
        assigned: assigned && { id: assigned.id, description: assigned.description, amount: fmt(assigned.amount), currency: assigned.currency },
        proposed: fee && { configurationId: fee.id, name: fee.name, amount: fmt(fee.amount), currency: fee.currency },
        eligible: !archived && !assigned && !!fee,
        reason: archived ? 'Academic year is archived' : assigned ? 'Already has a fee' : !fee ? 'No fee is configured for this class' : null,
      };
    }).filter((i) => q.show === 'all' || !i.assigned);
    const eligible = items.filter((i) => i.eligible);
    const totals = new Map<string, Money>();
    for (const i of eligible) totals.set(i.proposed!.currency, (totals.get(i.proposed!.currency) ?? new Money(0)).plus(i.proposed!.amount));
    return {
      academicYear: year, items, truncated: rows.length > LIMIT,
      summary: {
        eligible: eligible.length, alreadyAssigned: rows.slice(0, LIMIT).filter((e) => e.feeAssignments.length).length,
        withoutFee: items.filter((i) => !i.assigned && !i.proposed).length,
        totals: [...totals].map(([currency, amount]) => ({ currency, amount: fmt(amount) })),
      },
    };
  }

  /** Gives each chosen enrolment its fee, all together or not at all; every problem is reported at once. */
  async bulkAssign(schoolId: string, actorUserId: string, input: { academicYearId: string; enrollmentIds: string[] }) {
    const ids = [...new Set(input.enrollmentIds)];
    try {
      return await this.s.write(schoolId, async (tx) => {
        const year = await tx.academicYear.findFirst({ where: { id: input.academicYearId, schoolId } });
        if (!year) throw invalid('academicYearId', 'Choose an academic year of this school');
        if (year.status === 'ARCHIVED') throw conflict('ACADEMIC_YEAR_LOCKED', `${year.name} is archived; fees can no longer be assigned in it`);
        const enrollments = await tx.enrollment.findMany({ where: { schoolId, id: { in: ids } }, include: enrollmentInclude });
        const existing = await tx.feeAssignment.findMany({ where: { schoolId, enrollmentId: { in: ids }, supersededAt: null }, select: { enrollmentId: true } });
        const taken = new Set(existing.map((a) => a.enrollmentId));
        const problems: { enrollmentId: string; message: string }[] = [];
        const plan: { e: EnrollmentRow; fee: NonNullable<Awaited<ReturnType<FeeAssignmentsService['applicableFee']>>> }[] = [];
        const known = new Map(enrollments.map((e) => [e.id, e]));
        for (const id of ids) {
          const e = known.get(id);
          if (!e) { problems.push({ enrollmentId: id, message: 'Enrolment not found' }); continue; }
          const who = nameOf(e.student.person);
          if (e.academicYearId !== year.id) { problems.push({ enrollmentId: id, message: `${who} is not enrolled in ${year.name}` }); continue; }
          if (taken.has(id)) { problems.push({ enrollmentId: id, message: `${who} already has a fee` }); continue; }
          const fee = await this.applicableFee(tx, schoolId, e);
          if (!fee) { problems.push({ enrollmentId: id, message: `No fee is configured for ${e.unit.name}` }); continue; }
          plan.push({ e, fee });
        }
        if (problems.length) {
          throw new BadRequestException({ statusCode: 400, error: 'Bad Request', code: 'FEE_ASSIGNMENT_INVALID', message: problems.map((p) => `enrollmentIds: ${p.message}`), problems });
        }
        const created = [];
        const assignedOn = await schoolDate(tx, schoolId);
        for (const { e, fee } of plan) created.push(await tx.feeAssignment.create({ data: this.snapshot(schoolId, actorUserId, assignedOn, e, fee) }));
        await announce(tx, created.map((row) => assigned(schoolId, actorUserId, row.studentId, row)));
        const totals = new Map<string, Money>();
        for (const row of created) totals.set(row.currency, (totals.get(row.currency) ?? new Money(0)).plus(row.amount));
        await this.s.record(tx, 'FEE_ASSIGNMENT_CHANGED', schoolId, actorUserId, {
          action: 'bulk_assigned', academicYear: year.name, count: created.length, totals: [...totals].map(([currency, amount]) => `${fmt(amount)} ${currency}`).join('; '),
          firstAssignmentId: created[0]?.id ?? null,
        });
        return { count: created.length, assignmentIds: created.map((c) => c.id), totals: [...totals].map(([currency, amount]) => ({ currency, amount: fmt(amount) })) };
      });
    } catch (error) {
      throw uniqueViolation(error, 'FEE_ALREADY_ASSIGNED', 'An enrolment already has a fee. Nothing was assigned.');
    }
  }

  /**
   * Corrects a genuine assignment error: the original is kept, marked as replaced with the reason,
   * and a new assignment (or nothing, when withdrawn) takes its place. A fee with payments standing
   * cannot be corrected; those payments are reversed first.
   */
  async correct(schoolId: string, id: string, actorUserId: string, input: { reason: string; withdraw?: boolean; replacementConfigurationId?: string }) {
    if (input.withdraw && input.replacementConfigurationId) throw invalid('replacementConfigurationId', 'Either withdraw the fee or name a replacement');
    const replacementId = await this.s.write(schoolId, async (tx) => {
      const old = await tx.feeAssignment.findFirst({ where: { id, schoolId } });
      if (!old) throw notFound('Fee assignment');
      if (old.supersededAt) throw conflict('FEE_ALREADY_CORRECTED', 'This fee has already been corrected');
      const totals = (await totalsFor(tx, schoolId, [id])).get(id)!;
      if (totals.paid.gt(0)) throw conflict('FEE_HAS_PAYMENTS', 'This fee has payments. Reverse them before correcting the fee.', { paid: fmt(totals.paid), currency: old.currency });
      const e = await tx.enrollment.findFirstOrThrow({ where: { id: old.enrollmentId, schoolId }, include: enrollmentInclude });
      if (e.year.status === 'ARCHIVED') throw conflict('ACADEMIC_YEAR_LOCKED', `${e.year.name} is archived; its fees can no longer be corrected`);
      let fee: { id: string; name: string; amount: Prisma.Decimal; currency: string } | null = null;
      if (!input.withdraw) {
        if (input.replacementConfigurationId) {
          const config = await tx.feeConfiguration.findFirst({ where: { id: input.replacementConfigurationId, schoolId }, include: { units: true } });
          if (!config) throw invalid('replacementConfigurationId', 'Choose a fee of this school');
          if (config.academicYearId !== e.academicYearId) throw invalid('replacementConfigurationId', 'That fee belongs to another academic year');
          if (config.status !== 'ACTIVE') throw invalid('replacementConfigurationId', 'That fee is inactive');
          if (!config.units.some((u) => u.unitId === e.unitId)) throw invalid('replacementConfigurationId', `That fee does not apply to ${e.unit.name}`);
          fee = config;
        } else {
          fee = await this.applicableFee(tx, schoolId, e);
          if (!fee) throw conflict('NO_APPLICABLE_FEE', `No active fee is configured for ${e.unit.name} in ${e.year.name}. Withdraw the fee instead.`);
        }
      }
      // The original stops being current first, so the one-current-fee rule admits the replacement.
      await tx.feeAssignment.update({ where: { id }, data: { supersededAt: new Date() } });
      const replacement = fee ? await tx.feeAssignment.create({ data: this.snapshot(schoolId, actorUserId, await schoolDate(tx, schoolId), e, fee) }) : null;
      if (replacement) await announce(tx, [assigned(schoolId, actorUserId, e.studentId, replacement)]);
      await tx.feeAssignmentCorrection.create({ data: { schoolId, assignmentId: id, replacementId: replacement?.id ?? null, reason: input.reason, correctedByUserId: actorUserId } });
      await this.s.record(tx, 'FEE_ASSIGNMENT_CHANGED', schoolId, actorUserId, {
        action: replacement ? 'corrected' : 'withdrawn', assignmentId: id, replacementId: replacement?.id ?? null, enrollmentId: e.id, studentId: e.studentId, reason: input.reason,
        amountBefore: fmt(old.amount), amountAfter: replacement ? fmt(replacement.amount) : null, currency: old.currency,
      });
      return replacement?.id ?? null;
    });
    return { assignment: await this.detail(schoolId, id), replacement: replacementId ? await this.detail(schoolId, replacementId) : null };
  }
}
