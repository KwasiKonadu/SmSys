import type { Prisma } from '../generated/prisma/client.js';
import { announce } from '../notifications/announce.js';
import { schoolDate } from '../school-config/business-date.js';
import type { SchoolConfigService } from '../school-config/config-support.js';
import { fmt, Money, totalsFor } from './fee-support.js';

/**
 * A fee applies by itself to everyone in its classes: nobody has to assign it. These run inside the same
 * transaction as whatever brought a student and a fee together, so the two cannot drift apart.
 */

// Why a fee was taken off by the system. A fee taken off for one of these may be given again; one a person
// withdrew stays withdrawn.
export const MOVED_CLASS = 'Moved to another class';
export const FEE_CHANGED = 'The fee was changed';
const AUTOMATIC = [MOVED_CLASS, FEE_CHANGED];

/** Gives each running enrolment its class's active fee, unless it has one or had it withdrawn by a person. */
export async function applyFees(tx: Prisma.TransactionClient, config: SchoolConfigService, schoolId: string, actorUserId: string, only?: { enrollmentId: string }) {
  const links = await tx.feeConfigurationUnit.findMany({ where: { schoolId, status: 'ACTIVE' }, include: { configuration: true } });
  if (!links.length) return 0;
  const feeFor = new Map(links.map((l) => [`${l.academicYearId}:${l.unitId}`, l.configuration]));
  const enrollments = await tx.enrollment.findMany({
    where: {
      schoolId,
      ...(only && { id: only.enrollmentId }),
      status: 'ACTIVE',
      year: { status: { notIn: ['COMPLETED', 'ARCHIVED'] } },
      OR: links.map((l) => ({ academicYearId: l.academicYearId, unitId: l.unitId })),
      feeAssignments: { none: { OR: [{ supersededAt: null }, { correction: { is: { replacementId: null, reason: { notIn: AUTOMATIC } } } }] } },
    },
    include: { year: { select: { name: true } }, unit: { select: { name: true } } },
    orderBy: { id: 'asc' },
  });
  if (!enrollments.length) return 0;

  const assignedOn = await schoolDate(tx, schoolId);
  const created = [];
  for (const e of enrollments) {
    const fee = feeFor.get(`${e.academicYearId}:${e.unitId}`)!;
    created.push(
      await tx.feeAssignment.create({
        data: {
          schoolId, studentId: e.studentId, enrollmentId: e.id, academicYearId: e.academicYearId, unitId: e.unitId, feeConfigurationId: fee.id,
          academicYearName: e.year.name, unitName: e.unit.name, description: fee.name, amount: fee.amount, currency: fee.currency, assignedOn, assignedByUserId: actorUserId,
        },
      }),
    );
  }
  await announce(
    tx,
    created.map((row) => ({
      schoolId, type: 'fee.assigned' as const, dedupeKey: `fee.assigned:${row.id}`, actorUserId, studentId: row.studentId, refs: { assignmentId: row.id },
      vars: { fee_name: row.description, amount: row.amount.toFixed(2), currency: row.currency },
    })),
  );
  if (only) {
    const [row] = created;
    await config.record(tx, 'FEE_ASSIGNMENT_CHANGED', schoolId, actorUserId, {
      action: 'assigned', assignmentId: row.id, enrollmentId: row.enrollmentId, studentId: row.studentId, academicYear: row.academicYearName, class: row.unitName,
      description: row.description, amount: fmt(row.amount), currency: row.currency,
    });
    return 1;
  }
  const totals = new Map<string, Money>();
  for (const row of created) totals.set(row.currency, (totals.get(row.currency) ?? new Money(0)).plus(row.amount));
  await config.record(tx, 'FEE_ASSIGNMENT_CHANGED', schoolId, actorUserId, {
    action: 'bulk_assigned', academicYear: enrollments[0].year.name, count: created.length,
    totals: [...totals].map(([currency, amount]) => `${fmt(amount)} ${currency}`).join('; '), firstAssignmentId: created[0].id,
  });
  return created.length;
}

/** Takes off current fees that no longer fit. One with money paid towards it is left as it is. */
export async function releaseFees(
  tx: Prisma.TransactionClient,
  config: SchoolConfigService,
  schoolId: string,
  actorUserId: string,
  where: Prisma.FeeAssignmentWhereInput,
  reason: typeof MOVED_CLASS | typeof FEE_CHANGED,
) {
  const current = await tx.feeAssignment.findMany({ where: { ...where, schoolId, supersededAt: null } });
  const totals = await totalsFor(tx, schoolId, current.map((a) => a.id));
  for (const a of current) {
    if (totals.get(a.id)!.paid.gt(0)) continue;
    await tx.feeAssignment.update({ where: { id: a.id }, data: { supersededAt: new Date() } });
    await tx.feeAssignmentCorrection.create({ data: { schoolId, assignmentId: a.id, replacementId: null, reason, correctedByUserId: actorUserId } });
    await config.record(tx, 'FEE_ASSIGNMENT_CHANGED', schoolId, actorUserId, {
      action: 'withdrawn', assignmentId: a.id, replacementId: null, enrollmentId: a.enrollmentId, studentId: a.studentId, reason,
      amountBefore: fmt(a.amount), amountAfter: null, currency: a.currency,
    });
  }
}
