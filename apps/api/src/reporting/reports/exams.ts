import { ExamPermissions as E } from '../../access/permissions/exams.permissions.js';
import { Prisma } from '../../generated/prisma/client.js';
import type { ReportFilters } from '../filters.js';
import { and, eqEnum, eqId, personName, sql, inCategory } from '../sql.js';
import { col, type Db, type ReportContext, type ReportDefinition } from '../types.js';

const NAME = personName('pe');
const PEOPLE = sql`JOIN students st ON st.school_id = r.school_id AND st.id = r.student_id JOIN people pe ON pe.school_id = st.school_id AND pe.id = st.person_id`;
const PLACE = sql`JOIN examinations x ON x.school_id = r.school_id AND x.id = r.examination_id JOIN academic_years y ON y.school_id = x.school_id AND y.id = x.academic_year_id
  JOIN structure_units u ON u.school_id = r.school_id AND u.id = r.unit_id`;
const SUBJECT = sql`JOIN subjects sj ON sj.school_id = r.school_id AND sj.id = r.subject_id`;
const RESULTS = sql`exam_results r ${PLACE} ${SUBJECT}`;

/** Subject results in view, within what the reader may see. */
export const examResults = (schoolId: string, pairs: Prisma.Sql, f: ReportFilters, extra: Prisma.Sql = sql`true`) =>
  and(
    sql`r.school_id = ${schoolId}::uuid`, pairs, eqId(sql`r.academic_year_id`, f.academicYearId), eqId(sql`x.academic_period_id`, f.academicPeriodId), eqId(sql`r.examination_id`, f.examinationId),
    eqId(sql`r.unit_id`, f.unitId), eqId(sql`r.subject_id`, f.subjectId), inCategory(schoolId, sql`r.subject_id`, f.subjectCategoryId), eqId(sql`r.student_id`, f.student), eqEnum(sql`r.status`, f.resultStatus), extra,
  );
const view = (ctx: ReportContext, f: ReportFilters, extra?: Prisma.Sql) => examResults(ctx.schoolId, ctx.examPairs, f, extra);

export interface ResultCounts { results: number; incomplete: number; calculated: number; underReview: number; approved: number; finalized: number }
const COUNTS = sql`COUNT(*)::int AS "results", COUNT(*) FILTER (WHERE r.status = 'INCOMPLETE')::int AS "incomplete", COUNT(*) FILTER (WHERE r.status = 'CALCULATED')::int AS "calculated",
  COUNT(*) FILTER (WHERE r.status = 'UNDER_REVIEW')::int AS "underReview", COUNT(*) FILTER (WHERE r.status = 'APPROVED')::int AS "approved", COUNT(*) FILTER (WHERE r.status = 'FINALIZED')::int AS "finalized"`;
export const resultCounts = async (db: Db, where: Prisma.Sql) => (await db.$queryRaw<ResultCounts[]>`SELECT ${COUNTS} FROM ${RESULTS} WHERE ${where}`)[0];
/** Marks of finalized results only, so a draft calculation never reads as an outcome. */
const PERFORMANCE = sql`ROUND(AVG(r.total) FILTER (WHERE r.status = 'FINALIZED'), 2) AS "average", MAX(r.total) FILTER (WHERE r.status = 'FINALIZED') AS "highest", MIN(r.total) FILTER (WHERE r.status = 'FINALIZED') AS "lowest"`;
const COUNT_COLUMNS = [col('results', 'Results', 'int'), col('incomplete', 'Incomplete', 'int'), col('calculated', 'Calculated', 'int'), col('underReview', 'Under review', 'int'), col('approved', 'Approved', 'int'), col('finalized', 'Finalized', 'int')];
const PERFORMANCE_COLUMNS = [col('average', 'Average (finalized)', 'decimal'), col('highest', 'Highest (finalized)', 'decimal'), col('lowest', 'Lowest (finalized)', 'decimal')];
const FINAL_ONLY = 'Averages, highest and lowest marks use finalized results only; blank means none is finalized yet.';
const DIMENSIONS: (keyof ReportFilters)[] = ['academicYearId', 'academicPeriodId', 'examinationId', 'unitId', 'subjectId', 'subjectCategoryId'];
const BASE = { category: 'Examinations' as const, exportPermissions: [E.EXPORT], scope: 'exams' as const, dateContext: 'By the examination\'s academic year and period.' };

export const EXAM_REPORTS: ReportDefinition[] = [
  {
    ...BASE, key: 'exam-overview', name: 'Examination overview', description: 'Each examination with how far its results have got.', permissions: [E.REPORTS_READ], filters: ['academicYearId', 'academicPeriodId'],
    columns: [col('examination', 'Examination'), col('academicYear', 'Academic year'), col('state', 'Examination state', 'code'), col('startsOn', 'Starts', 'date'), ...COUNT_COLUMNS], sort: { column: 'startsOn', direction: 'desc' },
    query: (ctx, f) => sql`SELECT x.id AS _id, x.name AS "examination", y.name AS "academicYear", x.status::text AS "state", x.starts_on AS "startsOn",
      COUNT(r.id)::int AS "results", COUNT(r.id) FILTER (WHERE r.status = 'INCOMPLETE')::int AS "incomplete", COUNT(r.id) FILTER (WHERE r.status = 'CALCULATED')::int AS "calculated",
      COUNT(r.id) FILTER (WHERE r.status = 'UNDER_REVIEW')::int AS "underReview", COUNT(r.id) FILTER (WHERE r.status = 'APPROVED')::int AS "approved", COUNT(r.id) FILTER (WHERE r.status = 'FINALIZED')::int AS "finalized"
      FROM examinations x JOIN academic_years y ON y.school_id = x.school_id AND y.id = x.academic_year_id LEFT JOIN exam_results r ON r.school_id = x.school_id AND r.examination_id = x.id AND ${ctx.examPairs}
      WHERE x.school_id = ${ctx.schoolId}::uuid AND ${eqId(sql`x.academic_year_id`, f.academicYearId)} AND ${eqId(sql`x.academic_period_id`, f.academicPeriodId)} GROUP BY x.id, y.name`,
  },
  {
    ...BASE, key: 'exam-results-by-class', name: 'Results by class', description: 'Progress and performance of each class in each examination.', permissions: [E.REPORTS_READ], filters: DIMENSIONS,
    columns: [col('examination', 'Examination'), col('unit', 'Class'), ...COUNT_COLUMNS, ...PERFORMANCE_COLUMNS], sort: { column: 'unit', direction: 'asc' },
    query: (ctx, f) => sql`SELECT x.id::text || u.id::text AS _id, x.name AS "examination", u.name AS "unit", ${COUNTS}, ${PERFORMANCE} FROM ${RESULTS} WHERE ${view(ctx, f)} GROUP BY x.id, x.name, u.id, u.name`,
    notes: () => [FINAL_ONLY],
  },
  {
    ...BASE, key: 'exam-results-by-subject', name: 'Results by subject', description: 'Performance in each subject and class.', permissions: [E.REPORTS_READ], filters: DIMENSIONS,
    columns: [col('examination', 'Examination'), col('subject', 'Subject'), col('unit', 'Class'), ...COUNT_COLUMNS, ...PERFORMANCE_COLUMNS], sort: { column: 'subject', direction: 'asc' },
    query: (ctx, f) => sql`SELECT x.id::text || u.id::text || sj.id::text AS _id, x.name AS "examination", sj.name AS "subject", u.name AS "unit", ${COUNTS}, ${PERFORMANCE} FROM ${RESULTS} WHERE ${view(ctx, f)} GROUP BY x.id, x.name, u.id, u.name, sj.id, sj.name`,
    notes: () => [FINAL_ONLY],
  },
  {
    ...BASE, key: 'exam-results', name: 'Student results', description: 'Individual subject results, including one student\'s history.', permissions: [E.REPORTS_READ, E.HISTORY_READ], filters: [...DIMENSIONS, 'student', 'resultStatus'],
    columns: [col('examination', 'Examination'), col('academicYear', 'Academic year'), col('unit', 'Class'), col('subject', 'Subject'), col('admissionNumber', 'Admission number'), col('name', 'Student'), col('total', 'Total', 'decimal'), col('grade', 'Grade'), col('status', 'Status', 'code'), col('corrections', 'Corrections', 'int')],
    sort: { column: 'name', direction: 'asc' },
    query: (ctx, f) => sql`SELECT r.id AS _id, st.id AS "_studentId", x.name AS "examination", y.name AS "academicYear", u.name AS "unit", sj.name AS "subject", st.admission_number AS "admissionNumber", ${NAME} AS "name", r.total AS "total", r.grade_label AS "grade",
      r.status::text || CASE WHEN r.stale AND r.status <> 'FINALIZED' THEN ' (out of date)' ELSE '' END AS "status", r.correction_count AS "corrections" FROM ${RESULTS} ${PEOPLE} WHERE ${view(ctx, f)}`,
    notes: () => ['Only a finalized result is an academic outcome. Grades are those recorded when the result was calculated or finalized.'],
  },
  {
    ...BASE, key: 'exam-grade-distribution', name: 'Grade distribution', description: 'How many results carry each grade, for each grading version.', permissions: [E.REPORTS_READ], filters: [...DIMENSIONS, 'resultStatus'],
    columns: [col('examination', 'Examination'), col('subject', 'Subject'), col('gradingSystem', 'Grading system'), col('version', 'Version', 'int'), col('grade', 'Grade'), col('results', 'Results', 'int')], sort: { column: 'subject', direction: 'asc' },
    query: (ctx, f) => sql`SELECT x.id::text || sj.id::text || v.id::text || r.grade_label AS _id, x.name AS "examination", sj.name AS "subject", g.name AS "gradingSystem", v.version AS "version", r.grade_label AS "grade", COUNT(*)::int AS "results"
      FROM ${RESULTS} JOIN grading_versions v ON v.school_id = r.school_id AND v.id = r.grading_version_id JOIN grading_systems g ON g.school_id = v.school_id AND g.id = v.grading_system_id
      WHERE ${view(ctx, { ...f, resultStatus: f.resultStatus ?? 'FINALIZED' }, sql`r.grade_label IS NOT NULL`)} GROUP BY x.id, x.name, sj.id, sj.name, v.id, g.name, v.version, r.grade_label`,
    notes: (_ctx, f) => [f.resultStatus && f.resultStatus !== 'FINALIZED' ? 'Not finalized results: these grades may change.' : 'Finalized results. Each grade is read under the grading version used for it.'],
  },
  {
    ...BASE, key: 'exam-incomplete', name: 'Incomplete results', description: 'Results that cannot be completed because scores are missing.', permissions: [E.REPORTS_READ], filters: DIMENSIONS,
    columns: [col('examination', 'Examination'), col('unit', 'Class'), col('subject', 'Subject'), col('admissionNumber', 'Admission number'), col('name', 'Student')], sort: { column: 'name', direction: 'asc' },
    query: (ctx, f) => sql`SELECT r.id AS _id, st.id AS "_studentId", x.name AS "examination", u.name AS "unit", sj.name AS "subject", st.admission_number AS "admissionNumber", ${NAME} AS "name" FROM ${RESULTS} ${PEOPLE} WHERE ${view(ctx, f, sql`r.status = 'INCOMPLETE'`)}`,
    notes: () => ['Only results already calculated appear; "Missing scores" also covers sheets never calculated.'],
  },
  {
    ...BASE, key: 'exam-overall-results', name: 'Finalized overall results', description: 'Overall results as they were finalized, with the grading used then.', permissions: [E.REPORTS_READ, E.HISTORY_READ, E.SCOPE_ALL], filters: ['academicYearId', 'academicPeriodId', 'examinationId', 'unitId', 'student'],
    columns: [col('examination', 'Examination'), col('academicYear', 'Academic year'), col('unit', 'Class'), col('admissionNumber', 'Admission number'), col('name', 'Student'), col('subjects', 'Subjects', 'int'), col('total', 'Overall', 'decimal'), col('grade', 'Grade'), col('finalizedAt', 'Finalized', 'datetime')],
    sort: { column: 'name', direction: 'asc' },
    query: (ctx, f) => sql`SELECT r.id AS _id, st.id AS "_studentId", x.name AS "examination", y.name AS "academicYear", u.name AS "unit", st.admission_number AS "admissionNumber", ${NAME} AS "name", r.subject_count AS "subjects", r.total AS "total", r.grade_label AS "grade", r.finalized_at AS "finalizedAt"
      FROM exam_overall_results r ${PLACE} ${PEOPLE} WHERE r.school_id = ${ctx.schoolId}::uuid AND ${eqId(sql`r.academic_year_id`, f.academicYearId)} AND ${eqId(sql`x.academic_period_id`, f.academicPeriodId)} AND ${eqId(sql`r.examination_id`, f.examinationId)}
      AND ${eqId(sql`r.unit_id`, f.unitId)} AND ${eqId(sql`r.student_id`, f.student)}`,
  },
  {
    ...BASE, key: 'exam-corrections', name: 'Result corrections', description: 'Changes made to finalized results, with reasons.', permissions: [E.REPORTS_READ, E.HISTORY_READ, E.RESULTS_CORRECT], filters: DIMENSIONS, sensitive: true,
    columns: [col('correctedAt', 'When', 'datetime'), col('examination', 'Examination'), col('unit', 'Class'), col('subject', 'Subject'), col('name', 'Student'), col('component', 'Component'), col('previousTotal', 'Previous total', 'decimal'), col('previousGrade', 'Previous grade'), col('newTotal', 'New total', 'decimal'), col('newGrade', 'New grade'), col('reason', 'Reason'), col('by', 'By')],
    sort: { column: 'correctedAt', direction: 'desc' },
    query: (ctx, f) => sql`SELECT c.id AS _id, st.id AS "_studentId", c.corrected_at AS "correctedAt", x.name AS "examination", u.name AS "unit", sj.name AS "subject", ${NAME} AS "name", c.component_name AS "component", c.previous_total AS "previousTotal", c.previous_grade AS "previousGrade",
      c.new_total AS "newTotal", c.new_grade AS "newGrade", c.reason AS "reason", us.full_name AS "by" FROM exam_result_corrections c JOIN exam_results r ON r.school_id = c.school_id AND r.id = c.result_id ${PLACE} ${SUBJECT} ${PEOPLE} JOIN users us ON us.id = c.corrected_by_user_id WHERE ${view(ctx, f)}`,
  },
];
