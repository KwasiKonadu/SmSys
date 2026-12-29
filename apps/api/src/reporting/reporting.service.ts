import { BadRequestException, ForbiddenException, Injectable, NotFoundException, type OnModuleInit } from '@nestjs/common';
import { AuthorizationService } from '../access/authorization.service.js';
import type { SchoolPermissionKey } from '../access/permission-catalog.js';
import type { SchoolContext } from '../access/school-context.js';
import { AttendanceSupport } from '../attendance/attendance-support.js';
import { AuditService } from '../audit/audit.service.js';
import { ExamScoresService } from '../exams/exam-scores.service.js';
import { ExamSupport } from '../exams/exam-support.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { invalid } from '../school-config/config-support.js';
import { localDate, schoolTimeZone } from '../school-config/business-date.js';
import { SchoolLifecycleService } from '../schools/school-lifecycle.service.js';
import { ENUM_OPTIONS, FILTER_LABELS, OPTION_WORDS, type FilterInfo, type ReportFilters, words } from './filters.js';
import { ATTENDANCE_REPORTS } from './reports/attendance.js';
import { EXAM_REPORTS } from './reports/exams.js';
import { FEE_REPORTS } from './reports/fees.js';
import { OPERATION_REPORTS } from './reports/operations.js';
import { PROCUREMENT_REPORTS } from './reports/procurement.js';
import { STAFF_REPORTS } from './reports/staff.js';
import { STUDENT_REPORTS } from './reports/students.js';
import { sql } from './sql.js';
import { col, type Column, type Db, type Metric, type Coverage, type ReportContext, type ReportDefinition } from './types.js';
import { ExamPermissions as E } from '../access/permissions/exams.permissions.js';
import { ReportPermissions as R } from '../access/permissions/reports.permissions.js';

export interface Selection {
  filters: ReportFilters;
  sort?: string;
  direction?: 'asc' | 'desc';
}
type Row = Record<string, unknown>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One way of writing each kind of value, used on screen and in files alike. */
function format(column: Column, raw: unknown): string | number | null {
  if (raw === null || raw === undefined) return null;
  // Query values are text, numbers, dates or decimals.
  const value = raw as string | number | Date;
  switch (column.type) {
    case 'int':
      return Number(value);
    case 'money':
    case 'decimal':
      return new Prisma.Decimal(value as string).toFixed(2);
    case 'percent':
      return new Prisma.Decimal(value as string).toFixed(1);
    case 'date':
      return value instanceof Date ? value.toISOString().slice(0, 10) : String(value);
    case 'datetime':
      return (value as Date).toISOString();
    case 'code':
      return words(String(value));
    default:
      return String(value);
  }
}

/**
 * The report catalogue and the one way reports are run: permissions, filter checks, teaching scope, sorting and
 * paging. It only reads. Modules add reports with `register`.
 */
@Injectable()
export class ReportingService implements OnModuleInit {
  private readonly definitions = new Map<string, ReportDefinition>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly authorization: AuthorizationService,
    private readonly attendance: AttendanceSupport,
    private readonly exams: ExamSupport,
    private readonly scores: ExamScoresService,
    private readonly lifecycle: SchoolLifecycleService,
    private readonly audit: AuditService,
  ) {}

  onModuleInit() {
    this.register([...STUDENT_REPORTS, ...STAFF_REPORTS, ...FEE_REPORTS, ...ATTENDANCE_REPORTS, ...EXAM_REPORTS, this.missingScores(), this.setupStatus(), ...PROCUREMENT_REPORTS, ...OPERATION_REPORTS]);
  }

  register(definitions: ReportDefinition[]) {
    for (const d of definitions) {
      if (this.definitions.has(d.key)) throw new Error(`Report "${d.key}" is already registered`);
      this.definitions.set(d.key, d);
    }
  }

  all() {
    return [...this.definitions.values()];
  }

  async held(school: SchoolContext) {
    return (await this.authorization.getSchoolPermissions(school)) as Set<string>;
  }

  /** The permissions a person lacks for a report, or for exporting it. */
  missing(held: Set<string>, d: ReportDefinition, exporting = false): SchoolPermissionKey[] {
    const needed = exporting ? [...d.permissions, R.EXPORT, ...(d.exportPermissions ?? [])] : d.permissions;
    const standIn = d.alternatives?.some((p) => held.has(p));
    return needed.filter((p) => !held.has(p) && !(standIn && p === d.permissions[0]));
  }

  definition(key: string) {
    const d = this.definitions.get(key);
    if (!d) throw new NotFoundException('Report not found');
    return d;
  }

  private info(held: Set<string>, d: ReportDefinition) {
    return {
      key: d.key, name: d.name, description: d.description, category: d.category, permissions: d.permissions, dateContext: d.dateContext, filters: d.filters, required: d.required ?? [],
      formats: ['CSV', 'XLSX'], columns: d.columns, sort: d.sort, sensitive: !!d.sensitive, canExport: this.missing(held, d, true).length === 0,
    };
  }

  /** Only the reports this person may read. */
  async catalogue(school: SchoolContext) {
    const held = await this.held(school);
    return { items: this.all().filter((d) => this.missing(held, d).length === 0).map((d) => this.info(held, d)) };
  }

  async allowed(school: SchoolContext, key: string, exporting = false) {
    const d = this.definition(key);
    const held = await this.held(school);
    const missing = this.missing(held, d, exporting);
    if (missing.length) throw new ForbiddenException(`This report also needs the permission(s): ${missing.join(', ')}`);
    return { d, held };
  }

  async describe(school: SchoolContext, key: string) {
    const { d, held } = await this.allowed(school, key);
    const filters: FilterInfo[] = [];
    for (const f of d.filters) filters.push(await this.filterInfo(school.schoolId, f, d.required?.includes(f) ?? false, d.labels));
    return { ...this.info(held, d), filterInfo: filters };
  }

  async filterInfo(schoolId: string, key: keyof ReportFilters, required: boolean, labels?: ReportDefinition['labels']): Promise<FilterInfo> {
    const base = { key, label: labels?.[key] ?? FILTER_LABELS[key], required };
    const choice = (rows: { id: string; name: string }[]) => ({ ...base, type: 'choice' as const, options: rows.map((r) => ({ value: r.id, label: r.name })) });
    const where = { schoolId };
    const byName = { select: { id: true, name: true }, orderBy: { name: 'asc' as const } };
    const fixed = ENUM_OPTIONS[key];
    if (fixed) return { ...base, type: 'choice', options: fixed.map((v) => ({ value: v, label: OPTION_WORDS[key]?.[v] ?? words(v) })) };
    switch (key) {
      case 'academicYearId':
        return choice(await this.prisma.academicYear.findMany({ where, select: { id: true, name: true }, orderBy: { startDate: 'desc' } }));
      case 'academicPeriodId':
        return choice((await this.prisma.academicPeriod.findMany({ where, include: { academicYear: true }, orderBy: { startDate: 'desc' } })).map((p) => ({ id: p.id, name: `${p.name} (${p.academicYear.name})` })));
      case 'unitId':
        return choice(await this.prisma.structureUnit.findMany({ where, ...byName }));
      case 'subjectId':
        return choice(await this.prisma.subject.findMany({ where, ...byName }));
      case 'subjectCategoryId':
        return choice(await this.prisma.subjectCategory.findMany({ where, ...byName }));
      case 'departmentId':
        return choice(await this.prisma.staffDepartment.findMany({ where, ...byName }));
      case 'examinationId':
        return choice(await this.prisma.examination.findMany({ where, select: { id: true, name: true }, orderBy: { startsOn: 'desc' } }));
      case 'sessionId':
        return choice(await this.prisma.attendanceSession.findMany({ where, ...byName }));
      case 'methodId':
        return choice(await this.prisma.feePaymentMethod.findMany({ where, ...byName }));
      case 'attendanceStatus':
        return { ...base, type: 'choice', options: (await this.prisma.attendanceStatus.findMany({ where, ...byName })).map((s) => ({ value: s.name, label: s.name })) };
      case 'procurementCategoryId':
        return choice(await this.prisma.procurementCategory.findMany({ where, ...byName }));
      case 'requesterId':
        return choice((await this.prisma.staff.findMany({ where: { ...where, procurementRequests: { some: {} } }, select: { id: true, firstName: true, lastName: true }, orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }] })).map((s) => ({ id: s.id, name: `${s.firstName} ${s.lastName}` })));
      case 'approvalLevel': {
        const levels = await this.prisma.procurementWorkflowLevel.findMany({ where, distinct: ['position'], select: { position: true }, orderBy: { position: 'asc' } });
        return { ...base, type: 'choice', options: levels.map((l) => ({ value: String(l.position), label: `Level ${l.position}` })) };
      }
      case 'from':
      case 'to':
      case 'date':
        return { ...base, type: 'date' };
      case 'minAbsences':
      case 'examinationBatch':
        return { ...base, type: 'number' };
      default:
        return { ...base, type: 'text' };
    }
  }

  /**
   * Checks the filters against the report and the school, and turns admission and staff numbers into
   * identifiers. Another school's identifier is as unknown as one that does not exist.
   */
  async checkFilters(schoolId: string, d: ReportDefinition, input: ReportFilters): Promise<ReportFilters> {
    const f: ReportFilters = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined));
    for (const key of Object.keys(f) as (keyof ReportFilters)[]) if (!d.filters.includes(key)) throw invalid(key, `This report cannot be filtered by ${FILTER_LABELS[key].toLowerCase()}`);
    for (const key of d.required ?? []) if (f[key] === undefined) throw invalid(key, `Choose a ${FILTER_LABELS[key].toLowerCase()}`);
    if (f.from && f.to && f.from > f.to) throw invalid('to', 'The end date is before the start date');

    const where = (id: string) => ({ where: { id, schoolId }, select: { id: true } });
    const exists: Partial<Record<keyof ReportFilters, (id: string) => Promise<unknown>>> = {
      academicYearId: (id) => this.prisma.academicYear.findFirst(where(id)),
      academicPeriodId: (id) => this.prisma.academicPeriod.findFirst(where(id)),
      unitId: (id) => this.prisma.structureUnit.findFirst(where(id)),
      subjectId: (id) => this.prisma.subject.findFirst(where(id)),
      subjectCategoryId: (id) => this.prisma.subjectCategory.findFirst(where(id)),
      departmentId: (id) => this.prisma.staffDepartment.findFirst(where(id)),
      examinationId: (id) => this.prisma.examination.findFirst(where(id)),
      sessionId: (id) => this.prisma.attendanceSession.findFirst(where(id)),
      methodId: (id) => this.prisma.feePaymentMethod.findFirst(where(id)),
      procurementCategoryId: (id) => this.prisma.procurementCategory.findFirst(where(id)),
      requesterId: (id) => this.prisma.staff.findFirst(where(id)),
    };
    for (const [key, find] of Object.entries(exists)) {
      const value = f[key as keyof ReportFilters] as string | undefined;
      if (value && !(await find(value))) throw invalid(key, `Unknown ${FILTER_LABELS[key as keyof ReportFilters].toLowerCase()}`);
    }
    if (f.academicYearId && f.academicPeriodId && !(await this.prisma.academicPeriod.findFirst({ where: { id: f.academicPeriodId, academicYearId: f.academicYearId, schoolId } }))) {
      throw invalid('academicPeriodId', 'That period belongs to another academic year');
    }
    if (f.academicYearId && f.examinationId && !(await this.prisma.examination.findFirst({ where: { id: f.examinationId, academicYearId: f.academicYearId, schoolId } }))) {
      throw invalid('examinationId', 'That examination belongs to another academic year');
    }
    if (f.student) {
      const found = await this.prisma.student.findFirst({ where: { schoolId, ...(UUID.test(f.student) ? { id: f.student } : { admissionNumber: { equals: f.student, mode: 'insensitive' } }) }, select: { id: true } });
      if (!found) throw invalid('student', 'No student with that admission number');
      f.student = found.id;
    }
    if (f.staff) {
      const found = await this.prisma.staff.findFirst({ where: { schoolId, ...(UUID.test(f.staff) ? { id: f.staff } : { staffNumber: { equals: f.staff, mode: 'insensitive' } }) }, select: { id: true } });
      if (!found) throw invalid('staff', 'No staff member with that staff number');
      f.staff = found.id;
    }
    return f;
  }

  async context(db: Db, school: SchoolContext, held: Set<string>) {
    const attendance = await this.attendance.scopeOf(school);
    const exams = await this.exams.scopeOf(school);
    const attendanceUnits = await this.attendance.limitedUnits(db, school.schoolId, attendance);
    const pairs = await this.exams.limitedPairs(db, school.schoolId, exams);
    const timeZone = await schoolTimeZone(db, school.schoolId);
    const ctx: ReportContext = {
      timeZone, today: localDate(timeZone, new Date()),
      db, school, schoolId: school.schoolId, permissions: held, attendance, attendanceUnits,
      examPairs: this.exams.pairFilter(pairs, sql`r.subject_id`, sql`r.unit_id`),
    };
    const reach = {
      attendance: attendanceUnits === null ? 'all' : [...attendanceUnits].sort().join(','),
      exams: pairs === null ? 'all' : pairs.map((p) => `${p.subjectId}:${[...p.unitIds].sort().join('+')}`).sort().join(','),
    };
    return { ctx, reach };
  }

  /** What a person can see through a scoped report, to notice when it has narrowed since a file was made. */
  async reach(school: SchoolContext, d: ReportDefinition) {
    if (!d.scope) return 'all';
    return (await this.context(this.prisma, school, await this.held(school))).reach[d.scope];
  }

  private order(d: ReportDefinition, selection: Selection) {
    const column = selection.sort ?? d.sort.column;
    if (!d.columns.some((c) => c.key === column)) throw invalid('sort', 'This report cannot be sorted by that column');
    return { column, direction: selection.direction ?? (selection.sort ? 'asc' : d.sort.direction) };
  }

  private async fetch(ctx: ReportContext, d: ReportDefinition, f: ReportFilters, sort: { column: string; direction: 'asc' | 'desc' }, limit: number, offset: number) {
    if (d.rows) {
      const type = d.columns.find((c) => c.key === sort.column)!.type;
      const numeric = type === 'int' || type === 'money' || type === 'decimal' || type === 'percent';
      const all = (await d.rows(ctx, f)).sort((a, b) => {
        const [x, y] = [a[sort.column], b[sort.column]];
        const order = numeric ? Number(x ?? 0) - Number(y ?? 0) : ((x ?? '') as string).localeCompare((y ?? '') as string);
        return sort.direction === 'asc' ? order : -order;
      });
      return { rows: all.slice(offset, offset + limit), total: all.length };
    }
    const query = await d.query!(ctx, f);
    // The column name is one of the definition's own, checked above.
    const by = Prisma.raw(`"${d.sortBy?.[sort.column] ?? sort.column}" ${sort.direction === 'asc' ? 'ASC' : 'DESC'} NULLS LAST`);
    const rows = await ctx.db.$queryRaw<Row[]>`SELECT * FROM (${query}) report ORDER BY ${by}, _id LIMIT ${limit} OFFSET ${offset}`;
    const [{ n }] = await ctx.db.$queryRaw<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM (${query}) report`;
    return { rows, total: n };
  }

  private shape(d: ReportDefinition, row: Row) {
    return {
      ...Object.fromEntries(d.columns.map((c) => [c.key, format(c, row[c.key])])),
      ...(row._studentId ? { studentId: row._studentId as string } : {}),
      ...(row._staffId ? { staffId: row._staffId as string } : {}),
      ...(row._requestId ? { requestId: row._requestId as string } : {}),
    };
  }

  /** One page of a report, with totals for everything that matched, all read from one view of the data. */
  async run(school: SchoolContext, key: string, selection: Selection & { page: number; pageSize: number }) {
    const { d, held } = await this.allowed(school, key);
    const filters = await this.checkFilters(school.schoolId, d, selection.filters);
    const sort = this.order(d, selection);
    const result = await this.prisma.$transaction(
      async (db) => {
        const { ctx } = await this.context(db, school, held);
        const { rows, total } = await this.fetch(ctx, d, filters, sort, selection.pageSize, (selection.page - 1) * selection.pageSize);
        const summary: Metric[] = d.summary ? await d.summary(ctx, filters) : [];
        const notes = d.notes ? await d.notes(ctx, filters) : [];
        const coverage: Coverage | null = d.coverage ? await d.coverage(ctx, filters) : null;
        return { rows: rows.map((r) => this.shape(d, r)), total, summary, notes, coverage };
      },
      { isolationLevel: 'RepeatableRead', timeout: 30_000 },
    );
    // Once per look, not once per page.
    if (d.sensitive && selection.page === 1) await this.audit.record({ type: 'REPORT_VIEWED', schoolId: school.schoolId, actorUserId: school.userId, metadata: { report: key, filters } });
    return { report: { key: d.key, name: d.name, dateContext: d.dateContext }, columns: d.columns, ...result, page: selection.page, pageSize: selection.pageSize, sort, filters, generatedAt: new Date().toISOString() };
  }

  /** Every row, up to `max` + 1, for a file: the same query, order and writing of values as on screen. */
  async table(db: Db, school: SchoolContext, key: string, selection: Selection & { columns?: string[] }, max: number) {
    const { d, held } = await this.allowed(school, key, true);
    const filters = await this.checkFilters(school.schoolId, d, selection.filters);
    const { ctx } = await this.context(db, school, held);
    const { rows } = await this.fetch(ctx, d, filters, this.order(d, selection), max + 1, 0);
    const columns = this.columnsOf(d, selection.columns);
    const named = d.namesSchool ? [(await db.school.findUniqueOrThrow({ where: { id: school.schoolId }, select: { name: true } })).name] : [];
    return [[...named.map(() => 'School'), ...columns.map((c) => c.label)], ...rows.map((r) => [...named, ...columns.map((c) => format(c, r[c.key]))])];
  }

  /**
   * The filters a file is made with. A day left to "today" is fixed when the file is asked for, so a file made
   * after midnight still shows the day that was on screen.
   */
  async fixDates(school: SchoolContext, d: ReportDefinition, filters: ReportFilters): Promise<ReportFilters> {
    if (!d.filters.includes('date') || filters.date) return filters;
    return { ...filters, date: localDate(await schoolTimeZone(this.prisma, school.schoolId), new Date()) };
  }

  /** What a file's name must say when it does not hold everything that matched. */
  async fileNote(db: Db, school: SchoolContext, key: string, filters: ReportFilters) {
    const d = this.definition(key);
    if (!d.coverage) return null;
    const { ctx } = await this.context(db, school, await this.held(school));
    const c = await d.coverage(ctx, await this.checkFilters(school.schoolId, d, filters));
    return c.complete ? null : `examinations-${c.from}-${c.to}-of-${c.total}`;
  }

  columnsOf(d: ReportDefinition, chosen?: string[]) {
    if (!chosen?.length) return d.columns;
    const unknown = chosen.find((key) => !d.columns.some((c) => c.key === key));
    if (unknown) throw new BadRequestException(`This report has no column "${unknown}"`);
    return d.columns.filter((c) => chosen.includes(c.key));
  }

  checkSelection(d: ReportDefinition, selection: Selection & { columns?: string[] }) {
    this.order(d, selection);
    this.columnsOf(d, selection.columns);
  }

  // --- Reports worked out by a module service ---

  private missingScores(): ReportDefinition {
    const SIZE = 25;
    const matching = (ctx: ReportContext, f: ReportFilters) => ({ schoolId: ctx.schoolId, status: { in: ['ACTIVE' as const, 'CLOSED' as const] }, id: f.examinationId, academicYearId: f.academicYearId, academicPeriodId: f.academicPeriodId });
    const coverage = async (ctx: ReportContext, f: ReportFilters): Promise<Coverage> => {
      const total = await ctx.db.examination.count({ where: matching(ctx, f) });
      const batch = f.examinationBatch ?? 1;
      const batches = Math.max(1, Math.ceil(total / SIZE));
      const first = (batch - 1) * SIZE + 1;
      const [from, to] = first > total ? [0, 0] : [first, Math.min(total, batch * SIZE)];
      const complete = batch === 1 && total <= SIZE;
      const description = complete
        ? `All ${total} matching examination(s) were searched.`
        : from === 0
          ? `There is no batch ${batch}: ${total} examination(s) match, in ${batches} batch(es). Nothing was searched.`
          : `Not a complete search: only examinations ${from} to ${to} of ${total} matching, newest first, were searched (batch ${batch} of ${batches}). Other batches may have missing scores too.`;
      return { complete, batch, batches, batchSize: SIZE, from, to, total, description };
    };
    return {
      key: 'exam-missing-scores', name: 'Missing scores', category: 'Examinations', description: `Score sheets with scores still to be entered, calculated or not. Searches ${SIZE} examinations at a time, newest first.`,
      permissions: [E.REPORTS_READ], exportPermissions: [E.EXPORT], scope: 'exams', filters: ['academicYearId', 'academicPeriodId', 'examinationId', 'unitId', 'subjectId', 'subjectCategoryId', 'examinationBatch'], dateContext: 'Open and closed examinations, as scores stand now.',
      columns: [col('examination', 'Examination'), col('unit', 'Class'), col('subject', 'Subject'), col('students', 'Students', 'int'), col('expected', 'Scores expected', 'int'), col('recorded', 'Recorded', 'int'), col('missing', 'Missing', 'int')],
      sort: { column: 'missing', direction: 'desc' },
      coverage,
      rows: async (ctx, f) => {
        const exams = await ctx.db.examination.findMany({
          where: matching(ctx, f), select: { id: true, name: true }, orderBy: [{ startsOn: 'desc' }, { id: 'desc' }], skip: ((f.examinationBatch ?? 1) - 1) * SIZE, take: SIZE,
        });
        const scope = await this.exams.scopeOf(ctx.school);
        const wanted = f.subjectCategoryId ? new Set((await ctx.db.subject.findMany({ where: { schoolId: ctx.schoolId, categoryId: f.subjectCategoryId }, select: { id: true } })).map((s) => s.id)) : null;
        const out: Row[] = [];
        for (const exam of exams) {
          for (const s of (await this.scores.sheets(ctx.schoolId, scope, exam.id, ctx.db)).items) {
            if (s.notEntered === 0 || (f.unitId && s.unit.id !== f.unitId) || (f.subjectId && s.subject.id !== f.subjectId) || (wanted && !wanted.has(s.subject.id))) continue;
            out.push({ examination: exam.name, unit: s.unit.name, subject: s.subject.name, students: s.students, expected: s.expected, recorded: s.recorded, missing: s.notEntered });
          }
        }
        return out;
      },
      notes: async (ctx, f) => [(await coverage(ctx, f)).description],
    };
  }

  private setupStatus(): ReportDefinition {
    return {
      key: 'school-setup', name: 'School setup status', category: 'Operations', description: 'What is configured and what is still to do.',
      permissions: [R.OPERATIONAL_READ], filters: [], dateContext: 'As things stand now.',
      columns: [col('item', 'Item'), col('need', 'Need'), col('state', 'State'), col('detail', 'Detail')], sort: { column: 'state', direction: 'desc' },
      rows: async (ctx) => (await this.lifecycle.checklist(ctx.schoolId, ctx.db)).items.map((i) => ({ item: i.label, need: i.required ? 'Required' : 'Recommended', state: i.complete ? 'Done' : 'To do', detail: i.detail ?? null })),
    };
  }
}
