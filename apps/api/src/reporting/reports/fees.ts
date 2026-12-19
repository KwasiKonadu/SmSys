import { FeePermissions as P } from '../../access/permissions/fees.permissions.js';
import { ASSIGNMENT_FROM, STATUS_SQL } from '../../fees/fee-assignments.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import type { ReportFilters } from '../filters.js';
import { and, between, eqId, personName, sql, localDay } from '../sql.js';
import { col, type Db, type Metric, type ReportContext, type ReportDefinition } from '../types.js';

const NAME = personName('pe');

/** Fees that stand (not superseded), matching the filters. `status` narrows by where payment stands. */
function fees(schoolId: string, f: ReportFilters, yearIds: string[] | null = null, extra: Prisma.Sql = sql`true`) {
  return and(
    sql`a.school_id = ${schoolId}::uuid`, sql`a.superseded_at IS NULL`,
    eqId(sql`a.academic_year_id`, f.academicYearId), eqId(sql`a.unit_id`, f.unitId), eqId(sql`a.student_id`, f.student),
    yearIds ? sql`a.academic_year_id = ANY(${yearIds}::uuid[])` : sql`true`,
    f.paymentStatus ? sql`${STATUS_SQL} = ${f.paymentStatus}` : sql`true`, extra,
  );
}

export interface FeeTotals { currency: string; fees: number; assigned: string; paid: string; outstanding: string; unpaid: number; partiallyPaid: number; fullyPaid: number }

/**
 * Assigned, paid and outstanding per currency, from the fee module's own join of fees to their payments and
 * reversals. Reports and the dashboard both use this.
 */
export function feeTotals(db: Db, schoolId: string, f: ReportFilters, yearIds: string[] | null = null, extra?: Prisma.Sql) {
  return db.$queryRaw<FeeTotals[]>`
    SELECT a.currency, COUNT(*)::int AS fees, SUM(a.amount)::numeric(20,2)::text AS assigned, SUM(t.paid)::numeric(20,2)::text AS paid,
      (SUM(a.amount) - SUM(t.paid))::numeric(20,2)::text AS outstanding,
      COUNT(*) FILTER (WHERE t.paid = 0)::int AS unpaid, COUNT(*) FILTER (WHERE t.paid > 0 AND t.paid < a.amount)::int AS "partiallyPaid",
      COUNT(*) FILTER (WHERE t.paid >= a.amount)::int AS "fullyPaid"
    ${ASSIGNMENT_FROM} WHERE ${fees(schoolId, f, yearIds, extra)} GROUP BY a.currency ORDER BY a.currency`;
}
const totalMetrics = (totals: FeeTotals[]): Metric[] =>
  totals.flatMap((t) => [{ label: `Assigned (${t.currency})`, value: t.assigned }, { label: `Paid (${t.currency})`, value: t.paid }, { label: `Outstanding (${t.currency})`, value: t.outstanding }]);

const FEE_COLUMNS = [col('admissionNumber', 'Admission number'), col('name', 'Student'), col('academicYear', 'Academic year'), col('unit', 'Class'), col('fee', 'Fee'), col('currency', 'Currency'), col('assigned', 'Assigned', 'money'), col('paid', 'Paid', 'money'), col('outstanding', 'Outstanding', 'money'), col('reversed', 'Reversed', 'money'), col('status', 'Payment status', 'code')];

function feeList(key: string, name: string, description: string, extra: Prisma.Sql, filters: (keyof ReportFilters)[]): ReportDefinition {
  return {
    key, name, description, category: 'Fees', permissions: [P.REPORTS_READ, P.ASSIGNMENTS_READ], exportPermissions: [P.EXPORT], filters,
    dateContext: 'Balances as they stand now; class and year are those of the fee when it was assigned.',
    columns: FEE_COLUMNS, sort: { column: 'name', direction: 'asc' },
    query: (ctx, f) => sql`SELECT a.id AS _id, st.id AS "_studentId", st.admission_number AS "admissionNumber", ${NAME} AS "name", a.academic_year_name AS "academicYear", a.unit_name AS "unit", a.description AS "fee", a.currency AS "currency",
      a.amount AS "assigned", t.paid AS "paid", a.amount - t.paid AS "outstanding", t.reversed AS "reversed", ${STATUS_SQL} AS "status" ${ASSIGNMENT_FROM} WHERE ${fees(ctx.schoolId, f, null, extra)}`,
    summary: async (ctx, f) => totalMetrics(await feeTotals(ctx.db, ctx.schoolId, f, null, extra)),
  };
}

const PAYMENTS = sql`fee_payments p JOIN fee_assignments a ON a.school_id = p.school_id AND a.id = p.assignment_id
  JOIN students st ON st.school_id = a.school_id AND st.id = a.student_id JOIN people pe ON pe.school_id = st.school_id AND pe.id = st.person_id
  LEFT JOIN fee_payment_reversals r ON r.school_id = p.school_id AND r.payment_id = p.id LEFT JOIN fee_receipts c ON c.school_id = p.school_id AND c.payment_id = p.id
  LEFT JOIN fee_receipts orig ON orig.school_id = p.school_id AND orig.payment_id = p.replaces_payment_id
  LEFT JOIN fee_payments next ON next.school_id = p.school_id AND next.replaces_payment_id = p.id LEFT JOIN fee_receipts successor ON successor.school_id = next.school_id AND successor.payment_id = next.id`;
const payments = (ctx: ReportContext, f: ReportFilters) =>
  and(
    sql`p.school_id = ${ctx.schoolId}::uuid`, between(sql`p.paid_on`, f.from, f.to), eqId(sql`p.method_id`, f.methodId),
    eqId(sql`a.academic_year_id`, f.academicYearId), eqId(sql`a.unit_id`, f.unitId), eqId(sql`a.student_id`, f.student),
    f.paymentState === 'valid' ? sql`r.id IS NULL` : f.paymentState === 'reversed' ? sql`r.id IS NOT NULL` : sql`true`,
  );
/** Payments that stand, and those reversed, kept apart. */
const paymentSummary = async (ctx: ReportContext, f: ReportFilters): Promise<Metric[]> => {
  const rows = await ctx.db.$queryRaw<{ currency: string; standing: string; reversed: string; n: number }[]>`
    SELECT p.currency, COALESCE(SUM(p.amount) FILTER (WHERE r.id IS NULL), 0)::numeric(20,2)::text AS standing,
      COALESCE(SUM(p.amount) FILTER (WHERE r.id IS NOT NULL), 0)::numeric(20,2)::text AS reversed, COUNT(*)::int AS n FROM ${PAYMENTS} WHERE ${payments(ctx, f)} GROUP BY p.currency ORDER BY 1`;
  return rows.flatMap((r) => [{ label: `Received and standing (${r.currency})`, value: r.standing }, { label: `Reversed (${r.currency})`, value: r.reversed }]);
};
const NOT_REVENUE = 'Payments received against fees. This is not an accounting statement of revenue.';

export const FEE_REPORTS: ReportDefinition[] = [
  feeList('fee-assignments', 'Fee assignments', 'Every fee charged, with what has been paid against it.', sql`true`, ['academicYearId', 'unitId', 'student', 'paymentStatus']),
  feeList('fee-outstanding', 'Outstanding balances', 'Fees with a balance still to pay.', sql`t.paid < a.amount`, ['academicYearId', 'unitId', 'student']),
  feeList('fee-unpaid', 'Unpaid and partly paid students', 'Fees that are unpaid or partly paid.', sql`t.paid < a.amount`, ['academicYearId', 'unitId', 'paymentStatus']),
  feeList('fee-paid', 'Fully paid students', 'Fees paid in full.', sql`t.paid >= a.amount`, ['academicYearId', 'unitId']),
  {
    key: 'fee-payments', name: 'Payments', category: 'Fees', description: 'Every payment, showing which were later reversed.',
    permissions: [P.REPORTS_READ, P.PAYMENTS_READ], exportPermissions: [P.EXPORT], filters: ['from', 'to', 'methodId', 'academicYearId', 'unitId', 'student', 'paymentState'], dateContext: 'From and to refer to the payment date.',
    columns: [col('paidOn', 'Payment date', 'date'), col('receipt', 'Receipt'), col('admissionNumber', 'Admission number'), col('name', 'Student'), col('academicYear', 'Academic year'), col('unit', 'Class'), col('fee', 'Fee'), col('method', 'Method'), col('reference', 'Reference'), col('currency', 'Currency'), col('amount', 'Amount', 'money'), col('state', 'State', 'code'), col('replaces', 'Replaces receipt')],
    sort: { column: 'paidOn', direction: 'desc' },
    query: (ctx, f) => sql`SELECT p.id AS _id, st.id AS "_studentId", p.paid_on AS "paidOn", c.number AS "receipt", st.admission_number AS "admissionNumber", ${NAME} AS "name", a.academic_year_name AS "academicYear", a.unit_name AS "unit", a.description AS "fee",
      p.method_name AS "method", p.reference AS "reference", p.currency AS "currency", p.amount AS "amount", CASE WHEN r.id IS NULL THEN 'Standing' ELSE 'Reversed' END AS "state", orig.number AS "replaces" FROM ${PAYMENTS} WHERE ${payments(ctx, f)}`,
    summary: paymentSummary,
    notes: () => [NOT_REVENUE],
  },
  {
    key: 'fee-payments-by-method', name: 'Payments by date and method', category: 'Fees', description: 'Money received each day by each payment method.',
    permissions: [P.REPORTS_READ, P.PAYMENTS_READ], exportPermissions: [P.EXPORT], filters: ['from', 'to', 'methodId', 'academicYearId', 'unitId'], dateContext: 'From and to refer to the payment date.',
    columns: [col('paidOn', 'Payment date', 'date'), col('method', 'Method'), col('currency', 'Currency'), col('payments', 'Standing payments', 'int'), col('amount', 'Standing amount', 'money'), col('reversed', 'Reversed amount', 'money')],
    sort: { column: 'paidOn', direction: 'desc' },
    query: (ctx, f) => sql`SELECT p.paid_on::text || p.method_name || p.currency AS _id, p.paid_on AS "paidOn", p.method_name AS "method", p.currency AS "currency", COUNT(*) FILTER (WHERE r.id IS NULL)::int AS "payments",
      COALESCE(SUM(p.amount) FILTER (WHERE r.id IS NULL), 0) AS "amount", COALESCE(SUM(p.amount) FILTER (WHERE r.id IS NOT NULL), 0) AS "reversed" FROM ${PAYMENTS} WHERE ${payments(ctx, f)} GROUP BY p.paid_on, p.method_name, p.currency`,
    summary: paymentSummary,
    notes: () => [NOT_REVENUE],
  },
  {
    key: 'fee-statement', name: 'Student fee statement', category: 'Fees', description: 'One student\'s fees, payments and reversals in order.',
    permissions: [P.REPORTS_READ, P.ASSIGNMENTS_READ, P.PAYMENTS_READ], exportPermissions: [P.EXPORT], filters: ['student', 'academicYearId'], required: ['student'], dateContext: 'Each line under the date it happened.', sensitive: true,
    columns: [col('date', 'Date', 'date'), col('entry', 'Entry'), col('academicYear', 'Academic year'), col('fee', 'Fee'), col('detail', 'Detail'), col('currency', 'Currency'), col('charged', 'Charged', 'money'), col('paid', 'Paid', 'money')],
    sort: { column: 'date', direction: 'asc' },
    query: (ctx, f) => {
      const mine = and(sql`a.school_id = ${ctx.schoolId}::uuid`, sql`a.student_id = ${f.student}::uuid`, eqId(sql`a.academic_year_id`, f.academicYearId));
      const JOINED = sql`fee_payments p JOIN fee_assignments a ON a.school_id = p.school_id AND a.id = p.assignment_id`;
      return sql`
        SELECT 'a' || a.id AS _id, a.assigned_on AS "date", 'Fee charged' AS "entry", a.academic_year_name AS "academicYear", a.description AS "fee", a.unit_name AS "detail", a.currency AS "currency", a.amount AS "charged", NULL::numeric AS "paid"
        FROM fee_assignments a WHERE ${mine}
        UNION ALL SELECT 's' || a.id, ${localDay(sql`a.superseded_at`, ctx.timeZone)}, 'Charge withdrawn as an error', a.academic_year_name, a.description, x.reason, a.currency, -a.amount, NULL
        FROM fee_assignments a JOIN fee_assignment_corrections x ON x.school_id = a.school_id AND x.assignment_id = a.id WHERE ${mine} AND a.superseded_at IS NOT NULL
        UNION ALL SELECT 'p' || p.id, p.paid_on, 'Payment', a.academic_year_name, a.description, concat_ws(' · ', p.method_name, p.reference, 'replaces receipt ' || (SELECT o.number FROM fee_receipts o WHERE o.school_id = p.school_id AND o.payment_id = p.replaces_payment_id)), p.currency, NULL, p.amount FROM ${JOINED} WHERE ${mine}
        UNION ALL SELECT 'r' || r.id, ${localDay(sql`r.reversed_at`, ctx.timeZone)}, 'Payment reversed', a.academic_year_name, a.description, r.reason, p.currency, NULL, -p.amount
        FROM ${JOINED} JOIN fee_payment_reversals r ON r.school_id = p.school_id AND r.payment_id = p.id WHERE ${mine}`;
    },
    summary: async (ctx, f) => totalMetrics(await feeTotals(ctx.db, ctx.schoolId, f)),
    notes: () => ['A replacement payment names the receipt it replaces when whoever recorded it said so; otherwise it appears as an ordinary payment.'],
  },
  {
    key: 'fee-reversals', name: 'Reversed payments', category: 'Fees', description: 'Payments that were reversed, with who, when and why.',
    permissions: [P.REPORTS_READ, P.PAYMENTS_READ, P.HISTORY_READ], exportPermissions: [P.EXPORT], filters: ['from', 'to', 'academicYearId', 'unitId', 'student'], dateContext: 'From and to refer to the day of the reversal.', sensitive: true,
    columns: [col('reversedOn', 'Reversed', 'date'), col('paidOn', 'Original payment date', 'date'), col('admissionNumber', 'Admission number'), col('name', 'Student'), col('fee', 'Fee'), col('currency', 'Currency'), col('amount', 'Amount', 'money'), col('reason', 'Reason'), col('reversedBy', 'Reversed by'), col('replacedBy', 'Replaced by receipt')],
    sort: { column: 'reversedOn', direction: 'desc' },
    query: (ctx, f) => sql`SELECT r.id AS _id, st.id AS "_studentId", ${localDay(sql`r.reversed_at`, ctx.timeZone)} AS "reversedOn", p.paid_on AS "paidOn", st.admission_number AS "admissionNumber", ${NAME} AS "name", a.description AS "fee", p.currency AS "currency", p.amount AS "amount", r.reason AS "reason",
      us.full_name AS "reversedBy", successor.number AS "replacedBy" FROM ${PAYMENTS} JOIN users us ON us.id = r.reversed_by_user_id
      WHERE ${payments(ctx, { ...f, from: undefined, to: undefined })} AND ${between(localDay(sql`r.reversed_at`, ctx.timeZone), f.from, f.to)}`,
  },
];
