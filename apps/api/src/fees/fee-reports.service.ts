import { Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { csvCell } from '../staff/staff-support.js';
import { ASSIGNMENT_COLUMNS, ASSIGNMENT_FROM, assignmentWhere, presentAssignment, type AssignmentRow } from './fee-assignments.service.js';
import { paymentWhere, presentPayment, replacementInclude } from './fee-payments.service.js';
import type { PaymentStatus } from './fee-schemas.js';
import { FeeSupport, fmt, Money } from './fee-support.js';

const EXPORT_LIMIT = 10_000;

interface Group { key: string; label: string; currency: string; fees: bigint; assigned: string; paid: string; reversed: string; unpaid: bigint; partial: bigint; settled: bigint }

@Injectable()
export class FeeReportsService {
  constructor(private readonly s: FeeSupport) {}

  private async grouped(schoolId: string, academicYearId: string | undefined, key: Prisma.Sql, label: Prisma.Sql) {
    const where = assignmentWhere(schoolId, { academicYearId });
    const rows = await this.s.prisma.$queryRaw<Group[]>`
      SELECT ${key} AS key, ${label} AS label, a.currency, COUNT(*) AS fees,
             SUM(a.amount)::text AS assigned, SUM(t.paid)::text AS paid, SUM(t.reversed)::text AS reversed,
             COUNT(*) FILTER (WHERE t.paid = 0) AS unpaid,
             COUNT(*) FILTER (WHERE t.paid > 0 AND t.paid < a.amount) AS partial,
             COUNT(*) FILTER (WHERE t.paid >= a.amount) AS settled
      ${ASSIGNMENT_FROM} WHERE ${where}
      GROUP BY 1, 2, a.currency ORDER BY 2, a.currency`;
    return rows.map((g) => {
      const assigned = new Money(g.assigned);
      const paid = new Money(g.paid);
      return {
        key: g.key, label: g.label, currency: g.currency, fees: Number(g.fees), assigned: fmt(assigned), collected: fmt(paid), reversed: fmt(g.reversed), outstanding: fmt(assigned.minus(paid)),
        unpaid: Number(g.unpaid), partiallyPaid: Number(g.partial), fullyPaid: Number(g.settled),
      };
    });
  }

  /** Totals, always recomputed from the fee, payment and reversal rows. */
  async summary(schoolId: string, academicYearId?: string) {
    const [totals, byYear, byGroup, byUnit] = await Promise.all([
      this.grouped(schoolId, academicYearId, Prisma.sql`'all'`, Prisma.sql`'All fees'`),
      this.grouped(schoolId, academicYearId, Prisma.sql`a.academic_year_id::text`, Prisma.sql`a.academic_year_name`),
      this.grouped(schoolId, academicYearId, Prisma.sql`COALESCE(a.fee_configuration_id::text, a.description)`, Prisma.sql`a.description`),
      this.grouped(schoolId, academicYearId, Prisma.sql`a.unit_id::text`, Prisma.sql`a.unit_name`),
    ]);
    const reversedPayments = await this.s.prisma.feePayment.aggregate({
      where: { schoolId, reversal: { isNot: null }, assignment: { academicYearId } }, _count: true,
    });
    return { totals, byYear, byGroup, byUnit, reversedPaymentCount: reversedPayments._count };
  }

  async exportCsv(
    schoolId: string, actorUserId: string,
    q: { kind: 'assignments' | 'payments'; studentId?: string; academicYearId?: string; unitId?: string; configurationId?: string; status?: PaymentStatus; from?: string; to?: string; state: 'all' | 'valid' | 'reversed' },
  ) {
    let header: string[];
    let lines: string[];
    if (q.kind === 'assignments') {
      const rows = await this.s.prisma.$queryRaw<AssignmentRow[]>`
        SELECT ${ASSIGNMENT_COLUMNS} ${ASSIGNMENT_FROM}
        WHERE ${assignmentWhere(schoolId, { academicYearId: q.academicYearId, unitId: q.unitId, configurationId: q.configurationId, studentId: q.studentId, status: q.status })}
        ORDER BY pe.last_name, pe.first_name, a.id LIMIT ${EXPORT_LIMIT}`;
      header = ['Admission number', 'Student', 'Academic year', 'Class', 'Fee', 'Currency', 'Assigned', 'Paid', 'Reversed', 'Outstanding', 'Status', 'Assigned on'];
      lines = rows.map(presentAssignment).map((a) => [a.student.admissionNumber, a.student.name, a.academicYear.name, a.unit.name, a.description, a.currency, a.amount, a.paid, a.reversed, a.balance, a.status, a.assignedOn].map(csvCell).join(','));
    } else {
      const rows = await this.s.prisma.feePayment.findMany({
        where: paymentWhere(schoolId, { academicYearId: q.academicYearId, unitId: q.unitId, configurationId: q.configurationId, studentId: q.studentId, from: q.from, to: q.to, state: q.state }),
        include: { ...replacementInclude, receipt: { select: { id: true, number: true } }, reversal: { include: { reversedBy: { select: { fullName: true } } } }, recordedBy: { select: { fullName: true } }, assignment: { select: { id: true, description: true, academicYearName: true, unitName: true, academicYearId: true, unitId: true, student: { select: { id: true, admissionNumber: true, person: { select: { firstName: true, otherNames: true, lastName: true } } } } } } },
        orderBy: [{ paidOn: 'desc' }, { recordedAt: 'desc' }, { id: 'desc' }], take: EXPORT_LIMIT,
      });
      header = ['Receipt', 'Payment date', 'Admission number', 'Student', 'Academic year', 'Class', 'Fee', 'Currency', 'Amount', 'Method', 'Reference', 'Payer', 'Recorded by', 'Status', 'Reversal reason'];
      lines = rows.map(presentPayment).map((p) => [p.receipt?.number, p.paidOn, p.student.admissionNumber, p.student.name, p.assignment.academicYear, p.assignment.class, p.assignment.description, p.currency, p.amount, p.method, p.reference, p.payerName, p.recordedBy, p.status, p.reversal?.reason].map(csvCell).join(','));
    }
    await this.s.write(schoolId, (tx) =>
      this.s.record(tx, 'FEE_EXPORTED', schoolId, actorUserId, { kind: q.kind, rows: lines.length, filters: JSON.parse(JSON.stringify({ ...q, kind: undefined })) as Prisma.InputJsonObject }),
    );
    return '\uFEFF' + [header.map(csvCell).join(','), ...lines].join('\r\n') + '\r\n';
  }
}
