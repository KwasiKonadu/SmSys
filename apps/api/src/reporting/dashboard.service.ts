import { Injectable } from '@nestjs/common';
import { AttendancePermissions as A } from '../access/permissions/attendance.permissions.js';
import { DataPermissions as D } from '../access/permissions/data.permissions.js';
import { ExamPermissions as E } from '../access/permissions/exams.permissions.js';
import { FeePermissions as F } from '../access/permissions/fees.permissions.js';
import { NotificationPermissions as N } from '../access/permissions/notifications.permissions.js';
import { StaffPermissions as T } from '../access/permissions/staff.permissions.js';
import { StudentPermissions as S } from '../access/permissions/student.permissions.js';
import type { SchoolContext } from '../access/school-context.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { notFound } from '../school-config/config-support.js';
import { ReportingService } from './reporting.service.js';
import { COUNTED } from '../attendance/attendance-support.js';
import { attendanceByDay, attendanceFigures, registers } from './reports/attendance.js';
import { examResults, resultCounts } from './reports/exams.js';
import { feeTotals } from './reports/fees.js';
import { coverage, departmentCounts, staffByStatus } from './reports/staff.js';
import { notEnrolled, studentsByStatus } from './reports/students.js';
import { sql } from './sql.js';
import type { ReportContext } from './types.js';

const RECENT = 5;
const TREND_DAYS = 14;
const count = (rows: { status: string; n: number }[], status: string) => rows.find((r) => r.status === status)?.n ?? 0;

/**
 * The school overview. Each section appears only with the permission of the records behind it, and uses the same
 * queries as the reports, so the two cannot disagree. Everything is computed on request from one view of the
 * data; nothing is cached.
 */
@Injectable()
export class DashboardService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reporting: ReportingService,
  ) {}

  async get(school: SchoolContext, academicYearId?: string) {
    const { schoolId } = school;
    const held = await this.reporting.held(school);

    const result = await this.prisma.$transaction(
      async (db) => {
        const years = await db.academicYear.findMany({ where: { schoolId }, select: { id: true, name: true, status: true }, orderBy: { startDate: 'desc' } });
        if (academicYearId && !years.some((y) => y.id === academicYearId)) throw notFound('Academic year');
        const selected = years.filter((y) => (academicYearId ? y.id === academicYearId : y.status === 'ACTIVE'));
        const ids = selected.map((y) => y.id);
        const { ctx } = await this.reporting.context(db, school, held);
        const when = <T>(permission: string, work: () => Promise<T>) => (held.has(permission) ? work() : Promise.resolve(null));
        // One after another: they share the transaction's single connection.
        const sections = {
          students: await when(S.REPORTS_READ, () => this.students(ctx, ids)),
          staff: await when(T.REPORTS_READ, () => this.staff(ctx, ids)),
          fees: await when(F.REPORTS_READ, () => this.fees(ctx, ids)),
          attendance: await when(A.REPORTS_READ, () => this.attendance(ctx, ids)),
          exams: await when(E.REPORTS_READ, () => this.exams(ctx, ids)),
          notifications: held.has(N.READ) || held.has(N.HISTORY_READ) ? await this.notifications(ctx) : null,
          imports: await when(D.IMPORTS_READ, () => db.importJob.findMany({ where: { schoolId }, orderBy: { uploadedAt: 'desc' }, take: RECENT, select: { id: true, type: true, status: true, fileName: true, uploadedAt: true, createdCount: true, failedCount: true } })),
          exports: await when(D.EXPORTS_MANAGE, async () =>
            (await db.exportJob.findMany({ where: { schoolId }, orderBy: { requestedAt: 'desc' }, take: RECENT, select: { id: true, kind: true, format: true, status: true, requestedAt: true, expiresAt: true } })).map((e) => ({
              ...e, status: e.status === 'READY' && e.expiresAt! < new Date() ? 'EXPIRED' : e.status,
            })),
          ),
        };
        return { years, selected, date: ctx.today, timeZone: ctx.timeZone, ...sections };
      },
      { isolationLevel: 'RepeatableRead', timeout: 30_000 },
    );
    return { ...result, generatedAt: new Date().toISOString() };
  }

  private async students(ctx: ReportContext, yearIds: string[]) {
    const { db, schoolId } = ctx;
    const byStatus = await studentsByStatus(db, schoolId);
    const [placed] = await db.$queryRaw<{ enrollments: number }[]>`SELECT COUNT(*)::int AS enrollments FROM enrollments WHERE school_id = ${schoolId}::uuid AND status = 'ACTIVE' AND academic_year_id = ANY(${yearIds}::uuid[])`;
    const [missing] = await db.$queryRaw<{ n: number }[]>`SELECT COUNT(*)::int AS n ${notEnrolled(schoolId, yearIds)}`;
    const byUnit = await db.$queryRaw<{ unit: string; year: string; enrollments: number }[]>`
      SELECT u.name AS unit, y.name AS year, COUNT(*)::int AS enrollments FROM enrollments e JOIN structure_units u ON u.school_id = e.school_id AND u.id = e.unit_id
      JOIN academic_years y ON y.school_id = e.school_id AND y.id = e.academic_year_id WHERE e.school_id = ${schoolId}::uuid AND e.status = 'ACTIVE' AND e.academic_year_id = ANY(${yearIds}::uuid[])
      GROUP BY u.id, u.name, u.sort_order, y.name ORDER BY y.name, u.sort_order, u.name`;
    const recent = await db.student.findMany({ where: { schoolId, registeredOn: { not: null } }, orderBy: [{ registeredOn: 'desc' }, { id: 'desc' }], take: RECENT, select: { id: true, admissionNumber: true, registeredOn: true, person: { select: { firstName: true, lastName: true } } } });
    return {
      total: byStatus.reduce((n, r) => n + r.n, 0), active: count(byStatus, 'ACTIVE'), draft: count(byStatus, 'DRAFT'), byStatus,
      currentEnrollments: placed.enrollments, withoutEnrollment: missing.n, byUnit,
      recentAdmissions: recent.map((s) => ({ id: s.id, name: `${s.person.firstName} ${s.person.lastName}`, admissionNumber: s.admissionNumber, registeredOn: s.registeredOn!.toISOString().slice(0, 10) })),
    };
  }

  private async staff(ctx: ReportContext, yearIds: string[]) {
    const { db, schoolId } = ctx;
    const byStatus = await staffByStatus(db, schoolId);
    const departments = await db.$queryRaw<{ department: string; active: number }[]>`SELECT "department", "active" FROM (${departmentCounts(schoolId)}) d ORDER BY 1`;
    const [teaching] = await db.$queryRaw<{ teachers: number; assignments: number }[]>`SELECT COUNT(DISTINCT staff_id)::int AS teachers, COUNT(*)::int AS assignments FROM teaching_assignments
      WHERE school_id = ${schoolId}::uuid AND ended_on IS NULL AND academic_year_id = ANY(${yearIds}::uuid[])`;
    const [offered] = await db.$queryRaw<{ total: number; uncovered: number }[]>`SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE "teacherCount" = 0)::int AS uncovered FROM (${coverage(schoolId, yearIds)}) c`;
    return {
      total: byStatus.reduce((n, r) => n + r.n, 0), active: count(byStatus, 'ACTIVE'), inactive: count(byStatus, 'INACTIVE'), left: count(byStatus, 'LEFT'), byDepartment: departments,
      teachers: teaching.teachers, openAssignments: teaching.assignments, subjectsOffered: offered.total, subjectsWithoutTeacher: offered.uncovered,
    };
  }

  private async fees(ctx: ReportContext, yearIds: string[]) {
    const { db, schoolId } = ctx;
    const totals = await feeTotals(db, schoolId, {}, yearIds);
    const recent = ctx.permissions.has(F.PAYMENTS_READ)
      ? await db.feePayment.findMany({
          where: { schoolId, assignment: { academicYearId: { in: yearIds } } }, orderBy: [{ recordedAt: 'desc' }, { id: 'desc' }], take: RECENT,
          select: { id: true, amount: true, currency: true, paidOn: true, methodName: true, reversal: { select: { id: true } }, assignment: { select: { student: { select: { id: true, person: { select: { firstName: true, lastName: true } } } } } } },
        })
      : null;
    // Reversed payments do not count, as in the totals.
    const byMonth = await db.$queryRaw<{ month: string; currency: string; paid: string }[]>`
      SELECT to_char(p.paid_on, 'YYYY-MM') AS month, p.currency, SUM(p.amount)::numeric(14, 2)::text AS paid
      FROM fee_payments p JOIN fee_assignments a ON a.school_id = p.school_id AND a.id = p.assignment_id
      LEFT JOIN fee_payment_reversals r ON r.school_id = p.school_id AND r.payment_id = p.id
      WHERE p.school_id = ${schoolId}::uuid AND a.academic_year_id = ANY(${yearIds}::uuid[]) AND r.payment_id IS NULL
      GROUP BY 1, 2 ORDER BY 1, 2`;
    return {
      totals,
      byMonth,
      recentPayments: recent && recent.map((p) => ({ id: p.id, amount: p.amount.toFixed(2), currency: p.currency, paidOn: p.paidOn.toISOString().slice(0, 10), method: p.methodName, reversed: !!p.reversal, studentId: p.assignment.student.id, student: `${p.assignment.student.person.firstName} ${p.assignment.student.person.lastName}` })),
    };
  }

  private async attendance(ctx: ReportContext, yearIds: string[]) {
    const { db, schoolId, attendanceUnits: units } = ctx;
    const date = ctx.today;
    const day = registers(schoolId, units, { from: date, to: date }, sql`r.academic_year_id = ANY(${yearIds}::uuid[])`);
    const figures = await attendanceFigures(db, sql`${day} AND ${COUNTED}`);
    const [open] = await db.$queryRaw<{ registers: number; unmarked: number }[]>`SELECT COUNT(DISTINCT r.id)::int AS registers, (COUNT(e.id) - COUNT(e.status_id))::int AS unmarked
      FROM attendance_registers r LEFT JOIN attendance_entries e ON e.school_id = r.school_id AND e.register_id = r.id WHERE ${day} AND r.status = 'DRAFT'`;
    const unsubmitted = await db.$queryRaw<{ unit: string; registers: number; oldest: Date }[]>`
      SELECT u.name AS unit, COUNT(*)::int AS registers, MIN(r.date) AS oldest FROM attendance_registers r JOIN structure_units u ON u.school_id = r.school_id AND u.id = r.unit_id
      WHERE ${registers(schoolId, units, {}, sql`r.academic_year_id = ANY(${yearIds}::uuid[])`)} AND r.status IN ('DRAFT', 'REOPENED') GROUP BY u.id, u.name ORDER BY 3, 1 LIMIT 10`;
    const trend = await attendanceByDay(db, schoolId, units, yearIds, date, TREND_DAYS);
    return {
      trend: trend.map((d) => ({ date: d.date.toISOString().slice(0, 10), present: d.present, absent: d.absent, percentage: d.percentage === null ? null : Number(d.percentage) })),
      date, registers: figures.registers, present: figures.present, absent: figures.absent, notCounted: figures.notCounted, percentage: figures.percentage?.toFixed(1) ?? null,
      draftRegisters: open.registers, unmarked: figures.unmarked + open.unmarked,
      unsubmitted: unsubmitted.map((u) => ({ unit: u.unit, registers: u.registers, oldest: u.oldest.toISOString().slice(0, 10) })),
      ownClassesOnly: units !== null,
    };
  }

  private async exams(ctx: ReportContext, yearIds: string[]) {
    const { db, schoolId } = ctx;
    const states = await db.examination.groupBy({ by: ['status'], where: { schoolId, academicYearId: { in: yearIds } }, _count: true });
    const results = await resultCounts(db, examResults(schoolId, ctx.examPairs, {}, sql`r.academic_year_id = ANY(${yearIds}::uuid[])`));
    const overall = ctx.permissions.has(E.SCOPE_ALL)
      ? await db.$queryRaw<{ examination: string; students: number; average: string }[]>`
          SELECT x.name AS examination, COUNT(*)::int AS students, ROUND(AVG(o.total), 2)::text AS average FROM exam_overall_results o JOIN examinations x ON x.school_id = o.school_id AND x.id = o.examination_id
          WHERE o.school_id = ${schoolId}::uuid AND o.academic_year_id = ANY(${yearIds}::uuid[]) GROUP BY x.id, x.name, x.starts_on ORDER BY x.starts_on DESC LIMIT ${RECENT}`
      : null;
    return { examinations: states.map((s) => ({ status: s.status, count: s._count })), results, finalizedSummaries: overall };
  }

  private async notifications(ctx: ReportContext) {
    const { db, schoolId, school, permissions } = ctx;
    return {
      unread: permissions.has(N.READ) ? await db.notification.count({ where: { schoolId, recipientUserId: school.userId, inApp: true, readAt: null } }) : null,
      failedDeliveries: permissions.has(N.HISTORY_READ) ? await db.notificationDelivery.count({ where: { schoolId, status: 'FAILED' } }) : null,
    };
  }
}
