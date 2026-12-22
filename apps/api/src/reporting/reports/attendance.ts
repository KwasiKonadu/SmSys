import { AttendancePermissions as A } from '../../access/permissions/attendance.permissions.js';
import { COUNTED } from '../../attendance/attendance-support.js';
import { Prisma } from '../../generated/prisma/client.js';
import type { ReportFilters } from '../filters.js';
import { and, attendancePercentage, between, eqId, inIds, personName, sql } from '../sql.js';
import { col, type Db, type ReportContext, type ReportDefinition } from '../types.js';

const OPEN = sql`r.status IN ('DRAFT', 'REOPENED')`;
const NAME = personName('pe');
const REGISTERS = sql`attendance_registers r JOIN academic_years y ON y.school_id = r.school_id AND y.id = r.academic_year_id
  JOIN structure_units u ON u.school_id = r.school_id AND u.id = r.unit_id`;
const ENTRIES = sql`${REGISTERS} JOIN attendance_entries e ON e.school_id = r.school_id AND e.register_id = r.id`;
const PEOPLE = sql`JOIN students st ON st.school_id = e.school_id AND st.id = e.student_id JOIN people pe ON pe.school_id = st.school_id AND pe.id = st.person_id`;

/** The registers in view, always within the classes the reader may work with. */
export const registers = (schoolId: string, units: string[] | null, f: ReportFilters, extra: Prisma.Sql = sql`true`) =>
  and(sql`r.school_id = ${schoolId}::uuid`, inIds(sql`r.unit_id`, units), eqId(sql`r.academic_year_id`, f.academicYearId), eqId(sql`r.unit_id`, f.unitId), eqId(sql`r.session_id`, f.sessionId), between(sql`r.date`, f.from, f.to), extra);
const view = (ctx: ReportContext, f: ReportFilters, extra?: Prisma.Sql) => registers(ctx.schoolId, ctx.attendanceUnits, f, extra);

const PRESENT = sql`COUNT(e.id) FILTER (WHERE e.counts_as = 'PRESENT')`;
const ABSENT = sql`COUNT(e.id) FILTER (WHERE e.counts_as = 'ABSENT')`;
const FIGURES = sql`COUNT(DISTINCT r.id)::int AS "registers", COUNT(e.id)::int AS "eligible", ${PRESENT}::int AS "present", ${ABSENT}::int AS "absent",
  COUNT(e.id) FILTER (WHERE e.counts_as = 'EXCLUDED')::int AS "notCounted", (COUNT(e.id) - COUNT(e.status_id))::int AS "unmarked", ${attendancePercentage(PRESENT, ABSENT)} AS "percentage"`;
const FIGURE_COLUMNS = [col('registers', 'Registers', 'int'), col('eligible', 'Entries', 'int'), col('present', 'Present', 'int'), col('absent', 'Absent', 'int'), col('notCounted', 'Not counted', 'int'), col('unmarked', 'Unmarked', 'int'), col('percentage', 'Attendance %', 'percent')];

export interface AttendanceFigures { registers: number; eligible: number; present: number; absent: number; notCounted: number; unmarked: number; percentage: Prisma.Decimal | null }
/** The totals behind the grouped reports and the dashboard. */
export const attendanceFigures = async (db: Db, where: Prisma.Sql) => (await db.$queryRaw<AttendanceFigures[]>`SELECT ${FIGURES} FROM ${ENTRIES} WHERE ${where}`)[0];

/** The last `days` days that have a submitted register, oldest first. */
export const attendanceByDay = async (db: Db, schoolId: string, units: string[] | null, yearIds: string[], to: string, days: number) =>
  (await db.$queryRaw<{ date: Date; present: number; absent: number; percentage: Prisma.Decimal | null }[]>`
    SELECT r.date, ${PRESENT}::int AS "present", ${ABSENT}::int AS "absent", ${attendancePercentage(PRESENT, ABSENT)} AS "percentage" FROM ${ENTRIES}
    WHERE ${and(registers(schoolId, units, { to }, sql`r.academic_year_id = ANY(${yearIds}::uuid[])`), COUNTED)}
    GROUP BY r.date ORDER BY r.date DESC LIMIT ${days}`).reverse();

const DEFINITION = 'Attendance % is present ÷ (present + absent). Statuses that are not counted and unmarked students are left out. A missing register is not an absence.';

async function figureSummary(ctx: ReportContext, where: Prisma.Sql) {
  const t = await attendanceFigures(ctx.db, where);
  return [{ label: 'Registers', value: t.registers }, { label: 'Present', value: t.present }, { label: 'Absent', value: t.absent }, { label: 'Not counted', value: t.notCounted }, { label: 'Unmarked', value: t.unmarked }, { label: 'Attendance %', value: t.percentage?.toFixed(1) ?? null }];
}
async function openNote(ctx: ReportContext, f: ReportFilters) {
  const [r] = await ctx.db.$queryRaw<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM attendance_registers r WHERE ${view(ctx, f, sql`r.status = 'DRAFT'`)}`;
  return [DEFINITION, ...(r.n ? [`${r.n} register(s) in this selection are still drafts and are not included.`] : []), ...(ctx.attendanceUnits ? ['Only the classes you teach are included.'] : [])];
}

interface Grouping { key: string; name: string; description: string; columns: { key: string; label: string; type: 'text' | 'date' }[]; select: Prisma.Sql; group: Prisma.Sql; filters: (keyof ReportFilters)[]; sort: { column: string; direction: 'asc' | 'desc' } }
function grouped(g: Grouping): ReportDefinition {
  const daily = g.filters.includes('date');
  const chosen = (ctx: ReportContext, f: ReportFilters): ReportFilters => (daily ? { ...f, from: f.date ?? ctx.today, to: f.date ?? ctx.today } : f);
  return {
    key: g.key, name: g.name, description: g.description, category: 'Attendance', permissions: [A.REPORTS_READ], exportPermissions: [A.EXPORT], scope: 'attendance', filters: g.filters,
    dateContext: daily ? 'The register date; today at the school unless another is chosen.' : 'From and to refer to the register date.',
    columns: [...g.columns, ...FIGURE_COLUMNS], sort: g.sort,
    query: (ctx, f) => sql`SELECT ${g.select}, ${FIGURES} FROM ${ENTRIES} WHERE ${view(ctx, chosen(ctx, f), COUNTED)} GROUP BY ${g.group}`,
    summary: (ctx, f) => figureSummary(ctx, view(ctx, chosen(ctx, f), COUNTED)),
    notes: async (ctx, f) => [...(daily ? [`Showing ${f.date ?? ctx.today}${f.date ? '' : `, today in the school's time zone (${ctx.timeZone})`}.`] : []), ...(await openNote(ctx, chosen(ctx, f)))],
  };
}

const PERIOD: (keyof ReportFilters)[] = ['academicYearId', 'unitId', 'sessionId', 'from', 'to'];
const SESSION = sql`COALESCE(r.session_name, 'Whole day')`;

export const ATTENDANCE_REPORTS: ReportDefinition[] = [
  grouped({
    key: 'attendance-daily', name: 'Daily attendance', description: 'One day\'s attendance for each class and session.', filters: ['date', 'unitId', 'sessionId'],
    columns: [{ key: 'date', label: 'Date', type: 'date' }, { key: 'unit', label: 'Class', type: 'text' }, { key: 'session', label: 'Session', type: 'text' }],
    select: sql`r.id AS _id, r.date AS "date", u.name AS "unit", ${SESSION} AS "session"`, group: sql`r.id, u.name`, sort: { column: 'unit', direction: 'asc' },
  }),
  grouped({
    key: 'attendance-by-class', name: 'Attendance by class', description: 'Attendance figures and percentage for each class.', filters: PERIOD,
    columns: [{ key: 'unit', label: 'Class', type: 'text' }], select: sql`r.unit_id AS _id, u.name AS "unit"`, group: sql`r.unit_id, u.name`, sort: { column: 'unit', direction: 'asc' },
  }),
  grouped({
    key: 'attendance-by-year', name: 'Attendance by academic year', description: 'Attendance for each academic year.', filters: PERIOD,
    columns: [{ key: 'academicYear', label: 'Academic year', type: 'text' }], select: sql`r.academic_year_id AS _id, y.name AS "academicYear"`, group: sql`r.academic_year_id, y.name`, sort: { column: 'academicYear', direction: 'desc' },
  }),
  grouped({
    key: 'attendance-by-session', name: 'Attendance by session', description: 'Attendance for each of the school\'s sessions.', filters: PERIOD,
    columns: [{ key: 'session', label: 'Session', type: 'text' }], select: sql`${SESSION} AS _id, ${SESSION} AS "session"`, group: SESSION, sort: { column: 'session', direction: 'asc' },
  }),
  {
    key: 'attendance-student-history', name: 'Student attendance history', category: 'Attendance', description: 'Every recorded entry for one student, in the class of the time.',
    permissions: [A.REPORTS_READ, A.HISTORY_READ], exportPermissions: [A.EXPORT], scope: 'attendance', filters: ['student', 'academicYearId', 'from', 'to', 'attendanceStatus'], required: ['student'], dateContext: 'From and to refer to the register date.',
    columns: [col('date', 'Date', 'date'), col('academicYear', 'Academic year'), col('unit', 'Class'), col('session', 'Session'), col('status', 'Status', 'code'), col('countsAs', 'Counts as', 'code')],
    sort: { column: 'date', direction: 'desc' },
    query: (ctx, f) => sql`SELECT e.id AS _id, r.date AS "date", y.name AS "academicYear", u.name AS "unit", ${SESSION} AS "session", COALESCE(e.status_name, 'Not marked') AS "status", e.counts_as::text AS "countsAs"
      FROM ${ENTRIES} WHERE ${view(ctx, f, COUNTED)} AND e.student_id = ${f.student}::uuid AND ${f.attendanceStatus ? sql`e.status_name = ${f.attendanceStatus}` : sql`true`}`,
    summary: (ctx, f) => figureSummary(ctx, and(view(ctx, f, COUNTED), sql`e.student_id = ${f.student}::uuid`)),
    notes: () => [DEFINITION],
  },
  {
    key: 'attendance-repeated-absences', name: 'Repeated absences', category: 'Attendance', description: 'Students with several entries counted as absent.',
    permissions: [A.REPORTS_READ], exportPermissions: [A.EXPORT], scope: 'attendance', filters: ['academicYearId', 'unitId', 'sessionId', 'from', 'to', 'minAbsences'], dateContext: 'From and to refer to the register date.',
    columns: [col('admissionNumber', 'Admission number'), col('name', 'Student'), col('classes', 'Classes'), col('absences', 'Absences', 'int'), col('lastAbsent', 'Last absent', 'date')],
    sort: { column: 'absences', direction: 'desc' },
    query: (ctx, f) => sql`SELECT st.id AS _id, st.id AS "_studentId", st.admission_number AS "admissionNumber", ${NAME} AS "name", string_agg(DISTINCT u.name, ', ') AS "classes", COUNT(*)::int AS "absences", MAX(r.date) AS "lastAbsent"
      FROM ${ENTRIES} ${PEOPLE} WHERE ${view(ctx, f, COUNTED)} AND e.counts_as = 'ABSENT' GROUP BY st.id, pe.first_name, pe.other_names, pe.last_name, st.admission_number HAVING COUNT(*) >= ${f.minAbsences ?? 3}`,
    notes: (_ctx, f) => [`Students with at least ${f.minAbsences ?? 3} absences.`],
  },
  {
    key: 'attendance-unsubmitted', name: 'Unsubmitted registers', category: 'Attendance', description: 'Registers still in draft or reopened.',
    permissions: [A.REPORTS_READ], exportPermissions: [A.EXPORT], scope: 'attendance', filters: PERIOD, dateContext: 'From and to refer to the register date.',
    columns: [col('date', 'Date', 'date'), col('academicYear', 'Academic year'), col('unit', 'Class'), col('session', 'Session'), col('state', 'State', 'code'), col('eligible', 'Students', 'int'), col('unmarked', 'Unmarked', 'int')],
    sort: { column: 'date', direction: 'desc' },
    query: (ctx, f) => sql`SELECT r.id AS _id, r.date AS "date", y.name AS "academicYear", u.name AS "unit", ${SESSION} AS "session", r.status::text AS "state", COUNT(e.id)::int AS "eligible", (COUNT(e.id) - COUNT(e.status_id))::int AS "unmarked"
      FROM ${REGISTERS} LEFT JOIN attendance_entries e ON e.school_id = r.school_id AND e.register_id = r.id WHERE ${view(ctx, f, OPEN)} GROUP BY r.id, y.name, u.name`,
    notes: () => ['Only registers that were opened appear; a class with no register at all is not listed.'],
  },
  {
    key: 'attendance-corrections', name: 'Attendance corrections and reopenings', category: 'Attendance', description: 'Changes made after registers were submitted.',
    permissions: [A.REPORTS_READ, A.HISTORY_READ, A.CORRECT], exportPermissions: [A.EXPORT], scope: 'attendance', filters: ['academicYearId', 'unitId', 'from', 'to'], sensitive: true, dateContext: 'From and to refer to the register date.',
    columns: [col('changedAt', 'When', 'datetime'), col('change', 'Change'), col('date', 'Register date', 'date'), col('unit', 'Class'), col('student', 'Student'), col('previous', 'From'), col('next', 'To'), col('reason', 'Reason'), col('by', 'By')],
    sort: { column: 'changedAt', direction: 'desc' },
    query: (ctx, f) => sql`
      SELECT x.id AS _id, x.corrected_at AS "changedAt", 'Correction' AS "change", r.date AS "date", u.name AS "unit", ${NAME} AS "student", COALESCE(x.previous_status_name, 'Not marked') AS "previous", COALESCE(x.new_status_name, 'Not marked') AS "next", x.reason AS "reason", us.full_name AS "by"
      FROM ${ENTRIES} JOIN attendance_corrections x ON x.school_id = e.school_id AND x.entry_id = e.id ${PEOPLE} JOIN users us ON us.id = x.corrected_by_user_id WHERE ${view(ctx, f)}
      UNION ALL SELECT o.id, o.reopened_at, 'Register reopened', r.date, u.name, NULL, NULL, NULL, o.reason, us.full_name
      FROM ${REGISTERS} JOIN attendance_reopenings o ON o.school_id = r.school_id AND o.register_id = r.id JOIN users us ON us.id = o.reopened_by_user_id WHERE ${view(ctx, f)}`,
  },
];
