import { StaffPermissions as F } from '../../access/permissions/staff.permissions.js';
import type { ReportFilters } from '../filters.js';
import { and, between, eqEnum, eqId, personName, sql, inCategory } from '../sql.js';
import { col, type Db, type ReportContext, type ReportDefinition } from '../types.js';

const NAME = personName('s');
const DEPARTMENTS = sql`(SELECT string_agg(d.name, ', ' ORDER BY d.name) FROM staff_department_members m JOIN staff_departments d ON d.school_id = m.school_id AND d.id = m.department_id
  WHERE m.school_id = s.school_id AND m.staff_id = s.id)`;
const inDepartment = (id: string | undefined) =>
  id ? sql`EXISTS (SELECT 1 FROM staff_department_members m WHERE m.school_id = s.school_id AND m.staff_id = s.id AND m.department_id = ${id}::uuid)` : sql`true`;
const staffWhere = (ctx: ReportContext, f: ReportFilters) => and(sql`s.school_id = ${ctx.schoolId}::uuid`, eqEnum(sql`s.status`, f.staffStatus), inDepartment(f.departmentId));

export const staffByStatus = (db: Db, schoolId: string) =>
  db.$queryRaw<{ status: string; n: number }[]>`SELECT status::text AS status, COUNT(*)::int AS n FROM staff WHERE school_id = ${schoolId}::uuid GROUP BY 1`;

/** Active staff in each department; someone in two departments is in both. */
export const departmentCounts = (schoolId: string) => sql`
  SELECT d.id AS _id, d.name AS "department", d.status::text AS "status",
    COUNT(s.id) FILTER (WHERE s.status = 'ACTIVE')::int AS "active", COUNT(s.id) FILTER (WHERE s.status = 'ACTIVE' AND s.staff_type = 'TEACHING')::int AS "teaching",
    COUNT(s.id) FILTER (WHERE s.status = 'ACTIVE' AND s.staff_type = 'NON_TEACHING')::int AS "nonTeaching", COUNT(s.id) FILTER (WHERE s.status <> 'ACTIVE')::int AS "others"
  FROM staff_departments d LEFT JOIN staff_department_members m ON m.school_id = d.school_id AND m.department_id = d.id
  LEFT JOIN staff s ON s.school_id = m.school_id AND s.id = m.staff_id WHERE d.school_id = ${schoolId}::uuid GROUP BY d.id, d.name, d.status`;

/**
 * Every subject offered in a class (for the year, or a class kept across years) with who is teaching it: the open
 * assignments of the given years. The one definition of teaching coverage.
 */
export const coverage = (schoolId: string, yearIds: string[], unitId?: string, subjectId?: string, categoryId?: string) => sql`
  SELECT y.id::text || o.id::text AS _id, y.name AS "academicYear", u.name AS "unit", sj.name AS "subject", o.requirement::text AS "requirement",
    string_agg(DISTINCT ${NAME}, ', ') AS "teachers", COUNT(DISTINCT t.staff_id)::int AS "teacherCount"
  FROM subject_offerings o
  JOIN structure_units u ON u.school_id = o.school_id AND u.id = o.unit_id AND u.status = 'ACTIVE'
  JOIN subjects sj ON sj.school_id = o.school_id AND sj.id = o.subject_id AND sj.status = 'ACTIVE'
  JOIN academic_years y ON y.school_id = o.school_id AND y.id = ANY(${yearIds}::uuid[]) AND (u.academic_year_id IS NULL OR u.academic_year_id = y.id)
  LEFT JOIN teaching_assignments t ON t.school_id = o.school_id AND t.offering_id = o.id AND t.academic_year_id = y.id AND t.ended_on IS NULL
  LEFT JOIN staff s ON s.school_id = t.school_id AND s.id = t.staff_id
  WHERE o.school_id = ${schoolId}::uuid AND ${eqId(sql`o.unit_id`, unitId)} AND ${eqId(sql`o.subject_id`, subjectId)} AND ${inCategory(schoolId, sql`o.subject_id`, categoryId)}
  GROUP BY y.id, y.name, o.id, u.name, sj.name, o.requirement`;

/** The chosen year, or every active one (schools may run parallel calendars). */
export async function yearsOrActive(db: Db, schoolId: string, academicYearId?: string) {
  if (academicYearId) return [academicYearId];
  return (await db.academicYear.findMany({ where: { schoolId, status: 'ACTIVE' }, select: { id: true } })).map((y) => y.id);
}

export const STAFF_REPORTS: ReportDefinition[] = [
  {
    key: 'staff-directory', name: 'Staff directory', category: 'Staff', description: 'Staff records with designation and departments.',
    permissions: [F.STAFF_READ, F.REPORTS_READ], filters: ['staffStatus', 'departmentId'], dateContext: 'Current records.',
    columns: [col('staffNumber', 'Staff number'), col('name', 'Name'), col('staffType', 'Staff type', 'code'), col('designation', 'Designation'), col('departments', 'Departments'), col('status', 'Status', 'code'), col('dateJoined', 'Joined', 'date'), col('dateLeft', 'Left', 'date')],
    sort: { column: 'name', direction: 'asc' },
    query: (ctx, f) => sql`SELECT s.id AS _id, s.id AS "_staffId", s.staff_number AS "staffNumber", ${NAME} AS "name", s.staff_type::text AS "staffType", g.name AS "designation", ${DEPARTMENTS} AS "departments",
      s.status::text AS "status", s.date_joined AS "dateJoined", s.date_left AS "dateLeft" FROM staff s LEFT JOIN staff_designations g ON g.school_id = s.school_id AND g.id = s.designation_id WHERE ${staffWhere(ctx, f)}`,
  },
  {
    key: 'staff-status', name: 'Staff status', category: 'Staff', description: 'How many staff are active, inactive, departed or archived.',
    permissions: [F.REPORTS_READ], filters: ['departmentId'], dateContext: 'As things stand now.',
    columns: [col('status', 'Status', 'code'), col('staff', 'Staff', 'int')], sort: { column: 'status', direction: 'asc' },
    query: (ctx, f) => sql`SELECT s.status::text AS _id, s.status::text AS "status", COUNT(*)::int AS "staff" FROM staff s WHERE ${staffWhere(ctx, f)} GROUP BY s.status`,
  },
  {
    key: 'staff-by-department', name: 'Staff by department', category: 'Staff', description: 'Department membership and teaching staff.',
    permissions: [F.REPORTS_READ], filters: [], dateContext: 'As things stand now.',
    columns: [col('department', 'Department'), col('status', 'Department status', 'code'), col('active', 'Active staff', 'int'), col('teaching', 'Teaching', 'int'), col('nonTeaching', 'Non-teaching', 'int'), col('others', 'Not active', 'int')],
    sort: { column: 'department', direction: 'asc' },
    query: (ctx) => departmentCounts(ctx.schoolId),
    async notes(ctx) {
      const [r] = await ctx.db.$queryRaw<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM staff s WHERE s.school_id = ${ctx.schoolId}::uuid AND s.status = 'ACTIVE'
        AND NOT EXISTS (SELECT 1 FROM staff_department_members m WHERE m.school_id = s.school_id AND m.staff_id = s.id)`;
      return ['Someone in several departments is counted in each, so the column can exceed the number of staff.', ...(r.n ? [`${r.n} active staff member(s) belong to no department.`] : [])];
    },
  },
  {
    key: 'teaching-assignments', name: 'Teaching assignments', category: 'Staff', description: 'Who has been assigned to teach what, including ended assignments.',
    permissions: [F.TEACHING_READ, F.REPORTS_READ], filters: ['academicYearId', 'unitId', 'subjectId', 'subjectCategoryId', 'staff', 'departmentId', 'from', 'to'], dateContext: 'From and to refer to the day an assignment started.',
    columns: [col('academicYear', 'Academic year'), col('name', 'Staff member'), col('unit', 'Class'), col('subject', 'Subject'), col('startedOn', 'Started', 'date'), col('endedOn', 'Ended', 'date')],
    sort: { column: 'name', direction: 'asc' },
    query: (ctx, f) => sql`SELECT t.id AS _id, s.id AS "_staffId", y.name AS "academicYear", ${NAME} AS "name", u.name AS "unit", sj.name AS "subject", t.started_on AS "startedOn", t.ended_on AS "endedOn"
      FROM teaching_assignments t JOIN staff s ON s.school_id = t.school_id AND s.id = t.staff_id JOIN academic_years y ON y.school_id = t.school_id AND y.id = t.academic_year_id
      JOIN structure_units u ON u.school_id = t.school_id AND u.id = t.unit_id LEFT JOIN subject_offerings o ON o.school_id = t.school_id AND o.id = t.offering_id
      LEFT JOIN subjects sj ON sj.school_id = o.school_id AND sj.id = o.subject_id
      WHERE t.school_id = ${ctx.schoolId}::uuid AND ${eqId(sql`t.academic_year_id`, f.academicYearId)} AND ${eqId(sql`t.unit_id`, f.unitId)} AND ${eqId(sql`o.subject_id`, f.subjectId)} AND ${inCategory(ctx.schoolId, sql`o.subject_id`, f.subjectCategoryId)}
        AND ${eqId(sql`t.staff_id`, f.staff)} AND ${inDepartment(f.departmentId)} AND ${between(sql`t.started_on`, f.from, f.to)}`,
    notes: () => ['An assignment with no subject is a class assignment.'],
  },
  {
    key: 'teaching-coverage', name: 'Teaching coverage by class and subject', category: 'Staff', description: 'Each offered subject with its current teachers, and those with none.',
    permissions: [F.TEACHING_READ, F.REPORTS_READ], filters: ['academicYearId', 'unitId', 'subjectId', 'subjectCategoryId'], dateContext: 'Open assignments of the chosen year, or of every active year.',
    columns: [col('academicYear', 'Academic year'), col('unit', 'Class'), col('subject', 'Subject'), col('requirement', 'Requirement', 'code'), col('teachers', 'Teachers'), col('teacherCount', 'Number of teachers', 'int')],
    sort: { column: 'teacherCount', direction: 'asc' },
    query: async (ctx, f) => coverage(ctx.schoolId, await yearsOrActive(ctx.db, ctx.schoolId, f.academicYearId), f.unitId, f.subjectId, f.subjectCategoryId),
    async summary(ctx, f) {
      const [r] = await ctx.db.$queryRaw<{ total: number; uncovered: number }[]>`SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE "teacherCount" = 0)::int AS uncovered
        FROM (${coverage(ctx.schoolId, await yearsOrActive(ctx.db, ctx.schoolId, f.academicYearId), f.unitId, f.subjectId, f.subjectCategoryId)}) c`;
      return [{ label: 'Subjects offered', value: r.total }, { label: 'Without a teacher', value: r.uncovered }];
    },
  },
];
