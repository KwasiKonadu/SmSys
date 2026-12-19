import { Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { isoDate, notFound } from '../school-config/config-support.js';
import { csvCell } from '../staff/staff-support.js';
import { nameOf } from '../students/student-support.js';
import { AttendancePermissions as P } from '../access/permissions/index.js';
import type { ReportQuery } from './attendance-schemas.js';
import { AttendanceSupport, COUNTED, type Scope } from './attendance-support.js';

const EXPORT_LIMIT = 10_000;
const HISTORY_LIMIT = 500;

interface Filters { academicYearId?: string; unitId?: string; sessionId?: string; from?: string; to?: string }


interface Row { key: string; label: string; registers: bigint; eligible: bigint; marked: bigint; present: bigint; absent: bigint; excluded: bigint }

/** present ÷ (present + absent) as a percentage with one decimal. Excluded statuses and unmarked students are outside it. */
const percentage = (present: number, absent: number) => (present + absent === 0 ? null : (Math.round((present * 1000) / (present + absent)) / 10).toFixed(1));

const figures = (r: { eligible: bigint | number; marked: bigint | number; present: bigint | number; absent: bigint | number; excluded: bigint | number }) => {
  const eligible = Number(r.eligible);
  const marked = Number(r.marked);
  const present = Number(r.present);
  const absent = Number(r.absent);
  return { eligible, marked, unmarked: eligible - marked, present, absent, excluded: Number(r.excluded), percentage: percentage(present, absent) };
};

@Injectable()
export class AttendanceReportsService {
  constructor(private readonly s: AttendanceSupport) {}

  private async where(schoolId: string, scope: Scope, f: Filters, extra: Prisma.Sql[] = []) {
    const limited = await this.s.limitedUnits(this.s.prisma, schoolId, scope);
    const parts = [Prisma.sql`r.school_id = ${schoolId}::uuid`, ...extra];
    if (f.academicYearId) parts.push(Prisma.sql`r.academic_year_id = ${f.academicYearId}::uuid`);
    if (f.unitId) parts.push(Prisma.sql`r.unit_id = ${f.unitId}::uuid`);
    if (f.sessionId) parts.push(Prisma.sql`r.session_id = ${f.sessionId}::uuid`);
    if (f.from) parts.push(Prisma.sql`r.date >= ${f.from}::date`);
    if (f.to) parts.push(Prisma.sql`r.date <= ${f.to}::date`);
    if (limited) parts.push(limited.length ? Prisma.sql`r.unit_id IN (${Prisma.join(limited.map((u) => Prisma.sql`${u}::uuid`))})` : Prisma.sql`false`);
    return Prisma.join(parts, ' AND ');
  }

  /** Attendance by class, date, year or session, with eligible, marked, unmarked, present, absent and excluded kept apart. */
  async summary(schoolId: string, scope: Scope, q: ReportQuery) {
    const dims = {
      unit: [Prisma.sql`r.unit_id::text`, Prisma.sql`u.name`],
      date: [Prisma.sql`r.date::text`, Prisma.sql`r.date::text`],
      year: [Prisma.sql`r.academic_year_id::text`, Prisma.sql`y.name`],
      session: [Prisma.sql`COALESCE(r.session_id::text, 'daily')`, Prisma.sql`COALESCE(r.session_name, 'Whole day')`],
    }[q.by];
    const cond = await this.where(schoolId, scope, q, [COUNTED]);
    const FROM = Prisma.sql`FROM attendance_registers r JOIN academic_years y ON y.school_id = r.school_id AND y.id = r.academic_year_id
      JOIN structure_units u ON u.school_id = r.school_id AND u.id = r.unit_id JOIN attendance_entries e ON e.register_id = r.id`;
    const cols = Prisma.sql`COUNT(DISTINCT r.id) AS registers, COUNT(e.id) AS eligible, COUNT(e.status_id) AS marked,
      COUNT(e.id) FILTER (WHERE e.counts_as = 'PRESENT') AS present, COUNT(e.id) FILTER (WHERE e.counts_as = 'ABSENT') AS absent, COUNT(e.id) FILTER (WHERE e.counts_as = 'EXCLUDED') AS excluded`;
    const openCond = await this.where(schoolId, scope, q, [Prisma.sql`r.status IN ('DRAFT', 'REOPENED')`]);
    const [rows, total, byStatus, open] = await Promise.all([
      this.s.prisma.$queryRaw<Row[]>`SELECT ${dims[0]} AS key, ${dims[1]} AS label, ${cols} ${FROM} WHERE ${cond} GROUP BY 1, 2 ORDER BY 2`,
      this.s.prisma.$queryRaw<Omit<Row, 'key' | 'label'>[]>`SELECT ${cols} ${FROM} WHERE ${cond}`,
      this.s.prisma.$queryRaw<{ name: string; counts_as: string; n: bigint }[]>`SELECT e.status_name AS name, e.counts_as::text AS counts_as, COUNT(*) AS n ${FROM} WHERE ${cond} AND e.status_id IS NOT NULL GROUP BY 1, 2 ORDER BY 3 DESC, 1`,
      this.s.prisma.$queryRaw<{ n: bigint }[]>`SELECT COUNT(*) AS n FROM attendance_registers r WHERE ${openCond}`,
    ]);
    return {
      by: q.by,
      rows: rows.map((r) => ({ key: r.key, label: r.label, registers: Number(r.registers), ...figures(r) })),
      totals: { registers: Number(total[0].registers), ...figures(total[0]) },
      byStatus: byStatus.map((s) => ({ name: s.name, countsAs: s.counts_as, count: Number(s.n) })),
      openRegisters: Number(open[0].n),
    };
  }

  /** Students with at least `minAbsences` days counted as absent in the period. */
  async repeatedAbsences(schoolId: string, scope: Scope, q: ReportQuery) {
    const cond = await this.where(schoolId, scope, q, [COUNTED, Prisma.sql`e.counts_as = 'ABSENT'`]);
    const rows = await this.s.prisma.$queryRaw<{ student_id: string; first_name: string; other_names: string | null; last_name: string; admission_number: string | null; absent: bigint; last_absent: Date; classes: string }[]>`
      SELECT st.id AS student_id, pe.first_name, pe.other_names, pe.last_name, st.admission_number, COUNT(*) AS absent, MAX(r.date) AS last_absent, string_agg(DISTINCT u.name, ', ') AS classes
      FROM attendance_registers r JOIN attendance_entries e ON e.register_id = r.id JOIN structure_units u ON u.school_id = r.school_id AND u.id = r.unit_id
      JOIN students st ON st.school_id = e.school_id AND st.id = e.student_id JOIN people pe ON pe.school_id = st.school_id AND pe.id = st.person_id
      WHERE ${cond} GROUP BY st.id, pe.first_name, pe.other_names, pe.last_name, st.admission_number
      HAVING COUNT(*) >= ${q.minAbsences} ORDER BY COUNT(*) DESC, pe.last_name, pe.first_name LIMIT 200`;
    return { minAbsences: q.minAbsences, items: rows.map((r) => ({ studentId: r.student_id, name: nameOf({ firstName: r.first_name, otherNames: r.other_names, lastName: r.last_name }), admissionNumber: r.admission_number, absent: Number(r.absent), lastAbsent: isoDate(r.last_absent), classes: r.classes })) };
  }

  /** Registers still in draft or reopened, with how many students remain unmarked. */
  async openRegisters(schoolId: string, scope: Scope, q: ReportQuery) {
    const cond = await this.where(schoolId, scope, q, [Prisma.sql`r.status IN ('DRAFT', 'REOPENED')`]);
    const rows = await this.s.prisma.$queryRaw<{ id: string; date: Date; status: string; session_name: string | null; unit_name: string; academic_year_name: string; eligible: bigint; marked: bigint }[]>`
      SELECT r.id, r.date, r.status::text AS status, r.session_name, u.name AS unit_name, y.name AS academic_year_name, COUNT(e.id) AS eligible, COUNT(e.status_id) AS marked
      FROM attendance_registers r JOIN structure_units u ON u.school_id = r.school_id AND u.id = r.unit_id JOIN academic_years y ON y.school_id = r.school_id AND y.id = r.academic_year_id
      LEFT JOIN attendance_entries e ON e.register_id = r.id WHERE ${cond} GROUP BY r.id, u.name, y.name ORDER BY r.date DESC, u.name LIMIT 500`;
    return { items: rows.map((r) => ({ id: r.id, date: isoDate(r.date), status: r.status, session: r.session_name, unit: r.unit_name, academicYear: r.academic_year_name, eligible: Number(r.eligible), marked: Number(r.marked), unmarked: Number(r.eligible) - Number(r.marked) })) };
  }

  /**
   * A student's attendance as recorded: each entry keeps the class and year of its register, so moving class
   * later changes nothing here. Teachers see only the classes they teach. Remarks and corrections need the
   * rights to record or correct attendance.
   */
  async studentHistory(schoolId: string, scope: Scope, studentId: string, q: Filters) {
    const student = await this.s.prisma.student.findFirst({ where: { id: studentId, schoolId }, select: { id: true } });
    if (!student) throw notFound('Student');
    const limited = await this.s.limitedUnits(this.s.prisma, schoolId, scope);
    const where: Prisma.AttendanceEntryWhereInput = {
      schoolId, studentId,
      register: {
        status: { in: ['SUBMITTED', 'REOPENED'] }, academicYearId: q.academicYearId,
        date: q.from || q.to ? { gte: q.from ? new Date(`${q.from}T00:00:00.000Z`) : undefined, lte: q.to ? new Date(`${q.to}T00:00:00.000Z`) : undefined } : undefined,
        ...(limited ? { unitId: { in: limited } } : {}),
      },
    };
    const remarks = scope.permissions.has(P.MARK) || scope.permissions.has(P.CORRECT);
    const rows = await this.s.prisma.attendanceEntry.findMany({
      where, orderBy: [{ register: { date: 'desc' } }, { id: 'desc' }], take: HISTORY_LIMIT,
      include: {
        register: { select: { id: true, date: true, sessionName: true, status: true, academicYear: { select: { id: true, name: true } }, unit: { select: { id: true, name: true } } } },
        corrections: scope.permissions.has(P.CORRECT) ? { orderBy: { correctedAt: 'asc' } } : false,
      },
    });
    const all = await this.s.prisma.attendanceEntry.findMany({ where, select: { academicYearId: true, countsAs: true, statusId: true, register: { select: { academicYear: { select: { name: true } } } } } });
    const years = new Map<string, { name: string; eligible: number; marked: number; present: number; absent: number; excluded: number }>();
    for (const e of all) {
      const y = years.get(e.academicYearId) ?? { name: e.register.academicYear.name, eligible: 0, marked: 0, present: 0, absent: 0, excluded: 0 };
      y.eligible++;
      if (e.statusId) y.marked++;
      if (e.countsAs === 'PRESENT') y.present++;
      if (e.countsAs === 'ABSENT') y.absent++;
      if (e.countsAs === 'EXCLUDED') y.excluded++;
      years.set(e.academicYearId, y);
    }
    const userIds = rows.flatMap((r) => ('corrections' in r && Array.isArray(r.corrections) ? r.corrections.map((c) => c.correctedByUserId) : []));
    const users = userIds.length ? await this.s.prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, fullName: true } }) : [];
    return {
      summary: [...years].map(([academicYearId, y]) => ({ academicYearId, academicYear: y.name, ...figures(y) })),
      truncated: all.length > rows.length,
      items: rows.map((e) => ({
        date: isoDate(e.register.date), registerId: e.register.id, session: e.register.sessionName, academicYear: e.register.academicYear, unit: e.register.unit,
        status: e.statusName, countsAs: e.countsAs, remark: remarks ? e.remark : null, registerStatus: e.register.status,
        corrections: 'corrections' in e && Array.isArray(e.corrections)
          ? e.corrections.map((c) => ({ previous: c.previousStatusName, next: c.newStatusName, reason: c.reason, correctedAt: c.correctedAt.toISOString(), correctedBy: users.find((u) => u.id === c.correctedByUserId)?.fullName ?? null }))
          : [],
      })),
    };
  }

  /** CSV of the summary or the individual entries, audited. Cells that could run as formulas are neutralised. */
  async exportCsv(schoolId: string, actorUserId: string, scope: Scope, q: Filters & { kind: 'summary' | 'entries'; by: ReportQuery['by'] }) {
    let header: string[];
    let lines: string[];
    if (q.kind === 'summary') {
      const s = await this.summary(schoolId, scope, { ...q, by: q.by, minAbsences: 3 });
      header = [{ unit: 'Class', date: 'Date', year: 'Academic year', session: 'Session' }[q.by], 'Registers', 'Eligible', 'Marked', 'Unmarked', 'Present', 'Absent', 'Excluded', 'Attendance %'];
      lines = s.rows.slice(0, EXPORT_LIMIT).map((r) => [r.label, r.registers, r.eligible, r.marked, r.unmarked, r.present, r.absent, r.excluded, r.percentage].map(csvCell).join(','));
    } else {
      const cond = await this.where(schoolId, scope, q, [COUNTED]);
      const withRemarks = scope.permissions.has(P.MARK) || scope.permissions.has(P.CORRECT);
      const rows = await this.s.prisma.$queryRaw<{ date: Date; session_name: string | null; unit_name: string; year_name: string; first_name: string; other_names: string | null; last_name: string; admission_number: string | null; status_name: string | null; counts_as: string | null; remark: string | null }[]>`
        SELECT r.date, r.session_name, u.name AS unit_name, y.name AS year_name, pe.first_name, pe.other_names, pe.last_name, st.admission_number, e.status_name, e.counts_as::text AS counts_as, e.remark
        FROM attendance_registers r JOIN attendance_entries e ON e.register_id = r.id JOIN structure_units u ON u.school_id = r.school_id AND u.id = r.unit_id
        JOIN academic_years y ON y.school_id = r.school_id AND y.id = r.academic_year_id JOIN students st ON st.school_id = e.school_id AND st.id = e.student_id JOIN people pe ON pe.school_id = st.school_id AND pe.id = st.person_id
        WHERE ${cond} ORDER BY r.date DESC, u.name, pe.last_name, pe.first_name LIMIT ${EXPORT_LIMIT}`;
      header = ['Date', 'Session', 'Academic year', 'Class', 'Admission number', 'Student', 'Status', 'Counts as', ...(withRemarks ? ['Remark'] : [])];
      lines = rows.map((r) => [isoDate(r.date), r.session_name, r.year_name, r.unit_name, r.admission_number, nameOf({ firstName: r.first_name, otherNames: r.other_names, lastName: r.last_name }), r.status_name ?? 'Not marked', r.counts_as?.toLowerCase(), ...(withRemarks ? [r.remark] : [])].map(csvCell).join(','));
    }
    await this.s.write(schoolId, (tx) =>
      this.s.record(tx, 'ATTENDANCE_EXPORTED', schoolId, actorUserId, { kind: q.kind, rows: lines.length, filters: JSON.parse(JSON.stringify({ academicYearId: q.academicYearId, unitId: q.unitId, sessionId: q.sessionId, from: q.from, to: q.to, by: q.kind === 'summary' ? q.by : undefined })) as Prisma.InputJsonObject }),
    );
    return '\uFEFF' + [header.map(csvCell).join(','), ...lines].join('\r\n') + '\r\n';
  }
}
