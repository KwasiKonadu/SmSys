import { StudentPermissions as S } from '../../access/permissions/student.permissions.js';
import type { ReportFilters } from '../filters.js';
import { and, between, eqEnum, eqId, personName, sql } from '../sql.js';
import { col, type Db, type ReportContext, type ReportDefinition } from '../types.js';

const PEOPLE = sql`students st JOIN people pe ON pe.school_id = st.school_id AND pe.id = st.person_id`;
const NAME = personName('pe');
/** A student's current classes: every active enrolment, so parallel programmes all show. */
const CURRENT_CLASSES = sql`(SELECT string_agg(u.name || ' (' || y.name || ')', ', ' ORDER BY y.name, u.name) FROM enrollments e
  JOIN structure_units u ON u.school_id = e.school_id AND u.id = e.unit_id JOIN academic_years y ON y.school_id = e.school_id AND y.id = e.academic_year_id
  WHERE e.school_id = st.school_id AND e.student_id = st.id AND e.status = 'ACTIVE')`;

/** Students matching the filters; year and class look at any enrolment of the student. */
const studentWhere = (ctx: ReportContext, f: ReportFilters) =>
  and(
    sql`st.school_id = ${ctx.schoolId}::uuid`,
    eqEnum(sql`st.status`, f.studentStatus),
    f.academicYearId || f.unitId
      ? sql`EXISTS (SELECT 1 FROM enrollments e WHERE e.school_id = st.school_id AND e.student_id = st.id AND ${eqId(sql`e.academic_year_id`, f.academicYearId)} AND ${eqId(sql`e.unit_id`, f.unitId)})`
      : sql`true`,
  );

/** Active students with no active enrolment (in the given years, or anywhere). The one definition of "not placed". */
export const notEnrolled = (schoolId: string, yearIds: string[] | null) => sql`
  FROM ${PEOPLE} WHERE st.school_id = ${schoolId}::uuid AND st.status = 'ACTIVE' AND NOT EXISTS (
    SELECT 1 FROM enrollments e WHERE e.school_id = st.school_id AND e.student_id = st.id AND e.status = 'ACTIVE'
      ${yearIds ? (yearIds.length ? sql`AND e.academic_year_id = ANY(${yearIds}::uuid[])` : sql`AND false`) : sql``})`;

/** Students by permanent status. */
export const studentsByStatus = (db: Db, schoolId: string) =>
  db.$queryRaw<{ status: string; n: number }[]>`SELECT status::text AS status, COUNT(*)::int AS n FROM students WHERE school_id = ${schoolId}::uuid GROUP BY 1`;

const exits = (ctx: ReportContext, f: ReportFilters) =>
  and(
    sql`t.school_id = ${ctx.schoolId}::uuid`, sql`t.kind IN ('WITHDRAWN', 'TRANSFERRED', 'GRADUATED')`,
    between(sql`t.effective_on`, f.from, f.to), eqId(sql`e.academic_year_id`, f.academicYearId), eqId(sql`e.unit_id`, f.unitId),
  );

const placed = (ctx: ReportContext, f: ReportFilters) =>
  and(sql`e.school_id = ${ctx.schoolId}::uuid`, eqId(sql`e.academic_year_id`, f.academicYearId), eqId(sql`e.unit_id`, f.unitId), eqEnum(sql`e.status`, f.enrollmentStatus));
const BY_UNIT = sql`FROM enrollments e JOIN structure_units u ON u.school_id = e.school_id AND u.id = e.unit_id JOIN academic_years y ON y.school_id = e.school_id AND y.id = e.academic_year_id`;
const OUTCOME_COUNTS = sql`
  COUNT(*) FILTER (WHERE e.status = 'ACTIVE')::int AS "active", COUNT(*) FILTER (WHERE e.status = 'PROMOTED')::int AS "promoted",
  COUNT(*) FILTER (WHERE e.status = 'REPEATED')::int AS "repeated", COUNT(*) FILTER (WHERE e.status = 'GRADUATED')::int AS "graduated",
  COUNT(*) FILTER (WHERE e.status = 'WITHDRAWN')::int AS "withdrawn", COUNT(*) FILTER (WHERE e.status = 'TRANSFERRED')::int AS "transferred"`;
const OUTCOMES = [col('active', 'Active', 'int'), col('promoted', 'Promoted', 'int'), col('repeated', 'Repeated', 'int'), col('graduated', 'Graduated', 'int'), col('withdrawn', 'Withdrawn', 'int'), col('transferred', 'Transferred', 'int')];

export const STUDENT_REPORTS: ReportDefinition[] = [
  {
    key: 'student-directory', name: 'Student directory', category: 'Students', description: 'Student records with their permanent status and current classes.',
    permissions: [S.STUDENTS_READ, S.REPORTS_READ], filters: ['studentStatus', 'academicYearId', 'unitId'], dateContext: 'Current records. Year and class match any enrolment; "Current classes" shows active ones.',
    columns: [col('admissionNumber', 'Admission number'), col('name', 'Name'), col('gender', 'Gender', 'code'), col('dateOfBirth', 'Date of birth', 'date'), col('status', 'Student status', 'code'), col('classes', 'Current classes'), col('registeredOn', 'Registered', 'date')],
    sort: { column: 'name', direction: 'asc' },
    query: (ctx, f) => sql`SELECT st.id AS _id, st.id AS "_studentId", st.admission_number AS "admissionNumber", ${NAME} AS "name", pe.gender::text AS "gender", pe.date_of_birth AS "dateOfBirth",
      st.status::text AS "status", ${CURRENT_CLASSES} AS "classes", st.registered_on AS "registeredOn" FROM ${PEOPLE} WHERE ${studentWhere(ctx, f)}`,
    async notes(ctx, f) {
      const [r] = await ctx.db.$queryRaw<{ gender: number; dob: number; number: number }[]>`SELECT COUNT(*) FILTER (WHERE pe.gender IS NULL)::int AS gender, COUNT(*) FILTER (WHERE pe.date_of_birth IS NULL)::int AS dob,
        COUNT(*) FILTER (WHERE st.admission_number IS NULL)::int AS number FROM ${PEOPLE} WHERE ${studentWhere(ctx, f)}`;
      return [r.gender && `${r.gender} record(s) have no gender.`, r.dob && `${r.dob} record(s) have no date of birth.`, r.number && `${r.number} record(s) have no admission number.`].filter((x): x is string => !!x);
    },
  },
  {
    key: 'student-admissions', name: 'Student admissions', category: 'Students', description: 'Students by the date they were registered.',
    permissions: [S.STUDENTS_READ, S.REPORTS_READ], filters: ['from', 'to', 'studentStatus'], dateContext: 'From and to refer to the registration date.',
    columns: [col('registeredOn', 'Registered', 'date'), col('admissionNumber', 'Admission number'), col('name', 'Name'), col('status', 'Student status', 'code'), col('previousSchool', 'Previous school')],
    sort: { column: 'registeredOn', direction: 'desc' },
    query: (ctx, f) => sql`SELECT st.id AS _id, st.id AS "_studentId", st.registered_on AS "registeredOn", st.admission_number AS "admissionNumber", ${NAME} AS "name", st.status::text AS "status", st.previous_school AS "previousSchool"
      FROM ${PEOPLE} WHERE ${studentWhere(ctx, f)} AND ${between(sql`st.registered_on`, f.from, f.to)}`,
    async notes(ctx) {
      const [r] = await ctx.db.$queryRaw<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM students WHERE school_id = ${ctx.schoolId}::uuid AND registered_on IS NULL`;
      return r.n ? [`${r.n} record(s) have no registration date; they are listed only when no dates are chosen.`] : [];
    },
  },
  {
    key: 'student-status', name: 'Student status', category: 'Students', description: 'How many students hold each permanent status. This is not enrolment status.',
    permissions: [S.REPORTS_READ], filters: [], dateContext: 'As things stand now.',
    columns: [col('status', 'Student status', 'code'), col('students', 'Students', 'int')], sort: { column: 'status', direction: 'asc' },
    query: (ctx) => sql`SELECT status::text AS _id, status::text AS "status", COUNT(*)::int AS "students" FROM students WHERE school_id = ${ctx.schoolId}::uuid GROUP BY status`,
    summary: async (ctx) => [{ label: 'Student records', value: (await studentsByStatus(ctx.db, ctx.schoolId)).reduce((n, r) => n + r.n, 0) }],
  },
  {
    key: 'enrollments', name: 'Enrolment by academic year', category: 'Students', description: 'Each enrolment with its class, year and outcome, as recorded at the time.',
    permissions: [S.ENROLLMENTS_READ, S.REPORTS_READ], filters: ['academicYearId', 'unitId', 'enrollmentStatus'], dateContext: 'Historical: the class and year of each enrolment.',
    columns: [col('academicYear', 'Academic year'), col('unit', 'Class'), col('admissionNumber', 'Admission number'), col('name', 'Name'), col('status', 'Enrolment status', 'code'), col('enrolledOn', 'Enrolled', 'date'), col('endedOn', 'Ended', 'date')],
    sort: { column: 'name', direction: 'asc' },
    query: (ctx, f) => sql`SELECT e.id AS _id, st.id AS "_studentId", y.name AS "academicYear", u.name AS "unit", st.admission_number AS "admissionNumber", ${NAME} AS "name", e.status::text AS "status", e.enrolled_on AS "enrolledOn", e.ended_on AS "endedOn"
      ${BY_UNIT} JOIN students st ON st.school_id = e.school_id AND st.id = e.student_id JOIN people pe ON pe.school_id = st.school_id AND pe.id = st.person_id WHERE ${placed(ctx, f)}`,
  },
  {
    key: 'enrollment-by-unit', name: 'Enrolment by class', category: 'Students', description: 'Enrolments counted for each class and year.',
    permissions: [S.ENROLLMENTS_READ, S.REPORTS_READ], filters: ['academicYearId', 'unitId'], dateContext: 'Historical: the class and year of each enrolment.',
    columns: [col('academicYear', 'Academic year'), col('unit', 'Class'), col('enrollments', 'Enrolments', 'int'), col('students', 'Students', 'int'), ...OUTCOMES],
    sort: { column: 'unit', direction: 'asc' },
    query: (ctx, f) => sql`SELECT y.id::text || u.id::text AS _id, y.name AS "academicYear", u.name AS "unit", COUNT(*)::int AS "enrollments", COUNT(DISTINCT e.student_id)::int AS "students", ${OUTCOME_COUNTS}
      ${BY_UNIT} WHERE ${placed(ctx, f)} GROUP BY y.id, y.name, u.id, u.name`,
    async summary(ctx, f) {
      const [r] = await ctx.db.$queryRaw<{ enrollments: number; students: number }[]>`SELECT COUNT(*)::int AS enrollments, COUNT(DISTINCT e.student_id)::int AS students FROM enrollments e WHERE ${placed(ctx, f)}`;
      return [{ label: 'Enrolments', value: r.enrollments }, { label: 'Different students', value: r.students }];
    },
    notes: () => ['A student on two programmes has two enrolments and is counted once under "Different students".'],
  },
  {
    key: 'students-without-enrollment', name: 'Students without an active enrolment', category: 'Students', description: 'Active students who are not placed in a class.',
    permissions: [S.STUDENTS_READ, S.REPORTS_READ], filters: ['academicYearId'], dateContext: 'As things stand now; with a year, lacking an active enrolment in that year.',
    columns: [col('admissionNumber', 'Admission number'), col('name', 'Name'), col('registeredOn', 'Registered', 'date')], sort: { column: 'name', direction: 'asc' },
    query: (ctx, f) => sql`SELECT st.id AS _id, st.id AS "_studentId", st.admission_number AS "admissionNumber", ${NAME} AS "name", st.registered_on AS "registeredOn" ${notEnrolled(ctx.schoolId, f.academicYearId ? [f.academicYearId] : null)}`,
  },
  {
    key: 'progression-outcomes', name: 'Progression outcomes', category: 'Students', description: 'What became of each year\'s enrolments: promoted, repeated, graduated and so on.',
    permissions: [S.ENROLLMENTS_READ, S.REPORTS_READ], filters: ['academicYearId', 'unitId'], dateContext: 'By the year of the enrolment that ended.',
    columns: [col('academicYear', 'Academic year'), col('unit', 'Class'), ...OUTCOMES], sort: { column: 'unit', direction: 'asc' },
    query: (ctx, f) => sql`SELECT y.id::text || u.id::text AS _id, y.name AS "academicYear", u.name AS "unit", ${OUTCOME_COUNTS} ${BY_UNIT} WHERE ${placed(ctx, f)} GROUP BY y.id, y.name, u.id, u.name`,
    notes: () => ['"Active" enrolments have no outcome yet.'],
  },
  {
    key: 'student-exits', name: 'Transfers, withdrawals and graduations', category: 'Students', description: 'Every recorded transfer, withdrawal and graduation.',
    permissions: [S.ENROLLMENTS_READ, S.REPORTS_READ], filters: ['from', 'to', 'academicYearId', 'unitId'], dateContext: 'From and to refer to the day it was recorded.', sensitive: true,
    columns: [col('recordedOn', 'Recorded', 'date'), col('kind', 'What happened', 'code'), col('admissionNumber', 'Admission number'), col('name', 'Name'), col('academicYear', 'Academic year'), col('unit', 'Class'), col('note', 'Note'), col('currentStatus', 'Status now', 'code')],
    sort: { column: 'recordedOn', direction: 'desc' },
    query: (ctx, f) => sql`SELECT t.id AS _id, st.id AS "_studentId", t.effective_on AS "recordedOn", t.kind::text AS "kind", st.admission_number AS "admissionNumber", ${NAME} AS "name", y.name AS "academicYear", u.name AS "unit", t.note AS "note", st.status::text AS "currentStatus"
      FROM enrollment_transitions t JOIN students st ON st.school_id = t.school_id AND st.id = t.student_id JOIN people pe ON pe.school_id = st.school_id AND pe.id = st.person_id
      LEFT JOIN enrollments e ON e.school_id = t.school_id AND e.id = t.from_enrollment_id LEFT JOIN structure_units u ON u.school_id = t.school_id AND u.id = e.unit_id
      LEFT JOIN academic_years y ON y.school_id = t.school_id AND y.id = e.academic_year_id WHERE ${exits(ctx, f)}`,
  },
  {
    key: 'student-demographics', name: 'Student demographics', category: 'Students', description: 'Students counted by gender and nationality.',
    permissions: [S.REPORTS_READ], filters: ['studentStatus', 'academicYearId', 'unitId'], dateContext: 'Current records.',
    columns: [col('gender', 'Gender', 'code'), col('nationality', 'Nationality'), col('students', 'Students', 'int')], sort: { column: 'gender', direction: 'asc' },
    query: (ctx, f) => sql`SELECT COALESCE(pe.gender::text, '') || '|' || COALESCE(pe.nationality, '') AS _id, COALESCE(pe.gender::text, 'Not recorded') AS "gender", COALESCE(pe.nationality, 'Not recorded') AS "nationality", COUNT(*)::int AS "students"
      FROM ${PEOPLE} WHERE ${studentWhere(ctx, f)} GROUP BY pe.gender, pe.nationality`,
  },
];
