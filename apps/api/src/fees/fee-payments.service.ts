import { Injectable } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { conflict, invalid, isoDate, notFound, toDate } from '../school-config/config-support.js';
import { nameOf } from '../students/student-support.js';
import { uniqueViolation } from '../staff/staff-support.js';
import { identifierKeyOf } from '../registrations/registration-catalogue.js';
import type { PaymentInput, PaymentQuery } from './fee-schemas.js';
import { FeeSupport, fmt, Money, receiptNumberOf, totalsFor } from './fee-support.js';
import { announce } from '../notifications/announce.js';
import { schoolDate } from '../school-config/business-date.js';

const DUPLICATE_WINDOW_MS = 2 * 60_000;

/** A payment's link to the reversed one it replaces, and to what replaced it. */
export const replacementInclude = {
  replaces: { select: { id: true, receipt: { select: { number: true } } } },
  replacedBy: { select: { id: true, receipt: { select: { number: true } } } },
} satisfies Prisma.FeePaymentInclude;
type Linked = { id: string; receipt: { number: string } | null };
const linked = (p: Linked | null | undefined) => (p ? { paymentId: p.id, receiptNumber: p.receipt?.number ?? null } : null);
export const presentReplacement = (p: { replaces: Linked | null; replacedBy: Linked[] | Linked | null }) => ({
  replaces: linked(p.replaces),
  replacedBy: linked(Array.isArray(p.replacedBy) ? p.replacedBy[0] : p.replacedBy),
});

const paymentInclude = {
  ...replacementInclude,
  receipt: { select: { id: true, number: true } },
  reversal: { include: { reversedBy: { select: { fullName: true } } } },
  recordedBy: { select: { fullName: true } },
  assignment: {
    select: {
      id: true, description: true, academicYearName: true, unitName: true, academicYearId: true, unitId: true,
      student: { select: { id: true, admissionNumber: true, person: { select: { firstName: true, otherNames: true, lastName: true } } } },
    },
  },
} satisfies Prisma.FeePaymentInclude;
type PaymentRow = Prisma.FeePaymentGetPayload<{ include: typeof paymentInclude }>;

export const presentPayment = (p: PaymentRow) => ({
  id: p.id,
  amount: fmt(p.amount),
  currency: p.currency,
  paidOn: isoDate(p.paidOn),
  method: p.methodName,
  reference: p.reference,
  payerName: p.payerName,
  notes: p.notes,
  recordedBy: p.recordedBy.fullName,
  recordedAt: p.recordedAt.toISOString(),
  status: p.reversal ? 'REVERSED' : 'VALID',
  receipt: p.receipt,
  ...presentReplacement(p),
  reversal: p.reversal && { reason: p.reversal.reason, reversedBy: p.reversal.reversedBy.fullName, reversedAt: p.reversal.reversedAt.toISOString() },
  assignment: { id: p.assignment.id, description: p.assignment.description, academicYear: p.assignment.academicYearName, class: p.assignment.unitName },
  student: { id: p.assignment.student.id, name: nameOf(p.assignment.student.person), admissionNumber: p.assignment.student.admissionNumber },
});

export function paymentWhere(schoolId: string, q: Omit<PaymentQuery, 'page' | 'pageSize'>): Prisma.FeePaymentWhereInput {
  return {
    schoolId,
    methodId: q.methodId,
    paidOn: q.from || q.to ? { gte: q.from ? toDate(q.from) : undefined, lte: q.to ? toDate(q.to) : undefined } : undefined,
    reversal: q.state === 'valid' ? null : q.state === 'reversed' ? { isNot: null } : undefined,
    assignment: {
      academicYearId: q.academicYearId, unitId: q.unitId, feeConfigurationId: q.configurationId, studentId: q.studentId,
      student: q.search
        ? { OR: [{ admissionNumber: { contains: q.search, mode: 'insensitive' } }, { person: { OR: [{ firstName: { contains: q.search, mode: 'insensitive' } }, { lastName: { contains: q.search, mode: 'insensitive' } }] } }] }
        : undefined,
    },
  };
}

@Injectable()
export class FeePaymentsService {
  constructor(private readonly s: FeeSupport) {}

  async list(schoolId: string, q: PaymentQuery) {
    const where = paymentWhere(schoolId, q);
    const [rows, total] = await Promise.all([
      this.s.prisma.feePayment.findMany({ where, include: paymentInclude, orderBy: [{ paidOn: 'desc' }, { recordedAt: 'desc' }, { id: 'desc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.s.prisma.feePayment.count({ where }),
    ]);
    return { items: rows.map(presentPayment), total, page: q.page, pageSize: q.pageSize };
  }

  async get(schoolId: string, id: string) {
    const row = await this.s.prisma.feePayment.findFirst({ where: { id, schoolId }, include: paymentInclude });
    if (!row) throw notFound('Payment');
    return presentPayment(row);
  }

  /**
   * Records money received against a fee, and its receipt, in one transaction under the school's lock.
   * The balance is recomputed from the payment rows inside that lock, so two requests can never both
   * be accepted against the same remaining balance, and receipt numbers are issued in turn.
   */
  /**
   * The one way a payment is written, inside the caller's transaction. A payment taken in before this system
   * (`historical`) gets no receipt, which would claim the school issued it here and now, and tells nobody.
   */
  async insert(tx: Prisma.TransactionClient, schoolId: string, assignmentId: string, actorUserId: string, input: PaymentInput, { historical = false } = {}) {
    if (input.idempotencyKey) {
      const earlier = await tx.feePayment.findFirst({ where: { schoolId, idempotencyKey: input.idempotencyKey }, include: paymentInclude });
      if (earlier) {
        if (earlier.assignmentId !== assignmentId || !earlier.amount.eq(input.amount)) {
          throw conflict('IDEMPOTENCY_KEY_REUSED', 'That request key was already used for a different payment');
        }
        return { id: earlier.id, replayed: true };
      }
    }
    const assignment = await tx.feeAssignment.findFirst({ where: { id: assignmentId, schoolId } });
    if (!assignment) throw notFound('Fee assignment');
    if (assignment.supersededAt) throw conflict('FEE_ASSIGNMENT_SUPERSEDED', 'This fee was corrected; record the payment against its replacement');
    if (input.currency && input.currency !== assignment.currency) throw invalid('currency', `This fee is in ${assignment.currency}`);
    const today = await schoolDate(tx, schoolId);
    const paidOn = input.paidOn ? toDate(input.paidOn) : today;
    if (paidOn > today) throw invalid('paidOn', 'The payment date cannot be in the future');
    if (input.replacesPaymentId) {
      const original = await tx.feePayment.findFirst({ where: { id: input.replacesPaymentId, schoolId }, include: { reversal: { select: { id: true } }, ...replacementInclude } });
      if (!original) throw invalid('replacesPaymentId', 'Unknown payment');
      if (!original.reversal) throw conflict('PAYMENT_NOT_REVERSED', 'Only a reversed payment can be replaced. Reverse it first.');
      if (presentReplacement(original).replacedBy) throw conflict('PAYMENT_ALREADY_REPLACED', 'That payment has already been replaced');
    }
    const method = await tx.feePaymentMethod.findFirst({ where: { id: input.methodId, schoolId } });
    if (!method || method.status !== 'ACTIVE') throw invalid('methodId', 'Choose one of the school\'s active payment methods');

    const amount = new Money(input.amount);
    const totals = (await totalsFor(tx, schoolId, [assignmentId])).get(assignmentId)!;
    const outstanding = new Money(assignment.amount).minus(totals.paid);
    if (amount.gt(outstanding)) {
      throw conflict('OVERPAYMENT', outstanding.gt(0) ? `The payment exceeds the outstanding balance of ${fmt(outstanding)} ${assignment.currency}` : 'This fee is already fully paid', {
        outstanding: fmt(outstanding), currency: assignment.currency,
      });
    }
    const referenceKey = input.reference ? identifierKeyOf(input.reference) || null : null;
    if (referenceKey) {
      const used = await tx.feePayment.findFirst({ where: { schoolId, methodId: method.id, referenceKey, reversal: null }, select: { id: true } });
      if (used) throw conflict('DUPLICATE_PAYMENT_REFERENCE', `A payment with the reference "${input.reference}" is already recorded for ${method.name}`);
    } else if (!input.confirmDuplicate) {
      const twin = await tx.feePayment.findFirst({
        where: { schoolId, assignmentId, amount, paidOn, methodId: method.id, reversal: null, recordedAt: { gte: new Date(Date.now() - DUPLICATE_WINDOW_MS) } }, select: { id: true },
      });
      if (twin) throw conflict('POSSIBLE_DUPLICATE_PAYMENT', 'An identical payment was recorded moments ago. Confirm it is a separate payment to record it again.');
    }

    const payment = await tx.feePayment.create({
      data: {
        schoolId, assignmentId, enrollmentId: assignment.enrollmentId, amount, currency: assignment.currency, paidOn, methodId: method.id, methodName: method.name,
        reference: referenceKey ? input.reference : null, referenceKey, payerName: input.payerName ?? null, notes: input.notes ?? null,
        idempotencyKey: input.idempotencyKey ?? null, recordedByUserId: actorUserId, replacesPaymentId: input.replacesPaymentId ?? null,
      },
    });
const balanceAfter = outstanding.minus(amount);
    const receipt = historical ? null : await this.issueReceipt(tx, schoolId, actorUserId, payment, assignment, balanceAfter);
    await this.s.record(tx, 'FEE_PAYMENT_RECORDED', schoolId, actorUserId, {
      paymentId: payment.id, assignmentId, enrollmentId: assignment.enrollmentId, studentId: assignment.studentId, amount: fmt(amount), currency: assignment.currency,
      method: method.name, paidOn: isoDate(paidOn), balanceAfter: fmt(balanceAfter), hasReference: !!referenceKey, ...(input.replacesPaymentId && { replacesPaymentId: input.replacesPaymentId }), ...(historical && { imported: true }),
    });
    if (receipt) {
      await this.s.record(tx, 'FEE_RECEIPT_ISSUED', schoolId, actorUserId, { receiptId: receipt.id, receiptNumber: receipt.number, paymentId: payment.id, assignmentId, amount: fmt(amount), currency: assignment.currency });
      await announce(tx, [{ schoolId, type: 'fee.payment_received', dedupeKey: `fee.payment:${payment.id}`, actorUserId, studentId: assignment.studentId, refs: { paymentId: payment.id }, vars: { amount: fmt(amount), currency: assignment.currency, receipt_number: String(receipt.number) } }]);
    }
    return { id: payment.id, replayed: false };
  }

  async record(schoolId: string, assignmentId: string, actorUserId: string, input: PaymentInput) {
    try {
      const result = await this.s.write(schoolId, (tx) => this.insert(tx, schoolId, assignmentId, actorUserId, input));
      return { ...(await this.get(schoolId, result.id)), replayed: result.replayed };
    } catch (error) {
      throw uniqueViolation(error, 'DUPLICATE_PAYMENT', 'This payment was already recorded');
    }
  }

  /** Copies everything a receipt shows, so later edits to the student or school never change it. */
  private async issueReceipt(
    tx: Prisma.TransactionClient, schoolId: string, actorUserId: string,
    payment: { id: string; amount: Prisma.Decimal; currency: string; methodName: string; paidOn: Date; reference: string | null; payerName: string | null },
    assignment: { enrollmentId: string; studentId: string; description: string },
    balanceAfter: Money,
  ) {
    const [{ last_number: sequence }] = await tx.$queryRaw<{ last_number: number }[]>`
      INSERT INTO fee_receipt_counters (school_id, last_number) VALUES (${schoolId}::uuid, 1)
      ON CONFLICT (school_id) DO UPDATE SET last_number = fee_receipt_counters.last_number + 1
      RETURNING last_number`;
    const [school, profile, enrollment, issuer] = await Promise.all([
      tx.school.findUniqueOrThrow({ where: { id: schoolId }, select: { name: true } }),
      tx.schoolProfile.findUnique({ where: { schoolId } }),
      tx.enrollment.findFirstOrThrow({
        where: { id: assignment.enrollmentId, schoolId },
        include: { year: { select: { name: true } }, unit: { select: { name: true } }, student: { select: { admissionNumber: true, person: { select: { firstName: true, otherNames: true, lastName: true } } } } },
      }),
      tx.user.findUniqueOrThrow({ where: { id: actorUserId }, select: { fullName: true } }),
    ]);
    return tx.feeReceipt.create({
      data: {
        schoolId, paymentId: payment.id, number: receiptNumberOf(sequence), sequence,
        schoolName: profile?.shortName ? `${school.name}` : school.name, schoolEmail: profile?.officialEmail ?? null, schoolPhone: profile?.officialPhone ?? null,
        schoolAddress: [profile?.addressLine, profile?.town, profile?.region].filter(Boolean).join(', ') || null,
        studentName: nameOf(enrollment.student.person), admissionNumber: enrollment.student.admissionNumber,
        academicYearName: enrollment.year.name, unitName: enrollment.unit.name, feeDescription: assignment.description,
        amount: payment.amount, currency: payment.currency, methodName: payment.methodName, paidOn: payment.paidOn, reference: payment.reference, payerName: payment.payerName,
        balanceAfter, issuedByUserId: actorUserId, issuedByName: issuer.fullName,
      },
    });
  }

  // --- Receipts ---

  async receiptOf(schoolId: string, paymentId: string) {
    const row = await this.s.prisma.feeReceipt.findFirst({
      where: { schoolId, paymentId },
      include: { payment: { include: { reversal: { include: { reversedBy: { select: { fullName: true } } } } } } },
    });
    if (!row) throw notFound('Receipt');
    return this.presentReceipt(row);
  }

  async receipt(schoolId: string, id: string) {
    const row = await this.s.prisma.feeReceipt.findFirst({
      where: { schoolId, id },
      include: { payment: { include: { reversal: { include: { reversedBy: { select: { fullName: true } } } } } } },
    });
    if (!row) throw notFound('Receipt');
    return this.presentReceipt(row);
  }

  private presentReceipt(r: Prisma.FeeReceiptGetPayload<{ include: { payment: { include: { reversal: { include: { reversedBy: { select: { fullName: true } } } } } } } }>) {
    return {
      id: r.id, number: r.number, paymentId: r.paymentId,
      school: { name: r.schoolName, email: r.schoolEmail, phone: r.schoolPhone, address: r.schoolAddress },
      student: { name: r.studentName, admissionNumber: r.admissionNumber },
      academicYear: r.academicYearName, class: r.unitName, feeDescription: r.feeDescription,
      amount: fmt(r.amount), currency: r.currency, method: r.methodName, paidOn: isoDate(r.paidOn), reference: r.reference, payerName: r.payerName,
      balanceAfter: fmt(r.balanceAfter), issuedBy: r.issuedByName, issuedAt: r.issuedAt.toISOString(),
      status: r.payment.reversal ? 'REVERSED' : 'VALID',
      reversal: r.payment.reversal && { reason: r.payment.reversal.reason, reversedBy: r.payment.reversal.reversedBy.fullName, reversedAt: r.payment.reversal.reversedAt.toISOString() },
    };
  }

  // --- Reversal ---

  /** Undoes a payment with a reason. The payment and its receipt stay; the balance is recomputed without it. */
  async reverse(schoolId: string, paymentId: string, actorUserId: string, reason: string) {
    try {
      await this.s.write(schoolId, async (tx) => {
        const payment = await tx.feePayment.findFirst({ where: { id: paymentId, schoolId }, include: { reversal: true, receipt: true } });
        if (!payment) throw notFound('Payment');
        if (payment.reversal) throw conflict('PAYMENT_ALREADY_REVERSED', 'This payment has already been reversed');
        await tx.feePaymentReversal.create({ data: { schoolId, paymentId, reason, reversedByUserId: actorUserId } });
        const totals = (await totalsFor(tx, schoolId, [payment.assignmentId])).get(payment.assignmentId)!;
        const assignment = await tx.feeAssignment.findFirstOrThrow({ where: { id: payment.assignmentId, schoolId } });
        await this.s.record(tx, 'FEE_PAYMENT_REVERSED', schoolId, actorUserId, {
          paymentId, assignmentId: payment.assignmentId, studentId: assignment.studentId, receiptNumber: payment.receipt?.number ?? null,
          amount: fmt(payment.amount), currency: payment.currency, reason, balanceAfter: fmt(new Money(assignment.amount).minus(totals.paid)),
        });
      });
    } catch (error) {
      throw uniqueViolation(error, 'PAYMENT_ALREADY_REVERSED', 'This payment has already been reversed');
    }
    return this.get(schoolId, paymentId);
  }

  // --- History ---

  async history(schoolId: string, q: { assignmentId?: string; page: number; pageSize: number }) {
    const where: Prisma.AuditEventWhereInput = {
      schoolId,
      type: { in: ['FEE_CONFIGURATION_CHANGED', 'FEE_ASSIGNMENT_CHANGED', 'FEE_PAYMENT_RECORDED', 'FEE_RECEIPT_ISSUED', 'FEE_PAYMENT_REVERSED', 'FEE_EXPORTED'] },
      ...(q.assignmentId ? { metadata: { path: ['assignmentId'], equals: q.assignmentId } } : {}),
    };
    const [rows, total] = await Promise.all([
      this.s.prisma.auditEvent.findMany({ where, include: { actor: { select: { fullName: true } } }, orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.s.prisma.auditEvent.count({ where }),
    ]);
    return {
      items: rows.map((e) => ({ id: e.id, type: e.type, occurredAt: e.occurredAt.toISOString(), actor: e.actor?.fullName ?? null, details: e.metadata })),
      total, page: q.page, pageSize: q.pageSize,
    };
  }
}
