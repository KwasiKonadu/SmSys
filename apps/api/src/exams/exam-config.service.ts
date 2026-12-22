import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { bandProblems } from './exam-calculation.js';
import { conflict, FROZEN_YEAR_STATUSES, invalid, isoDate, notFound, toDate } from '../school-config/config-support.js';
import { uniqueViolation } from '../staff/staff-support.js';
import type { BandInput, ComponentInput, ExamInput, ExamTypeInput, ExamUpdate } from './exam-schemas.js';
import { ExamSupport } from './exam-support.js';

type Tx = Prisma.TransactionClient;

@Injectable()
export class ExamConfigService {
  constructor(private readonly s: ExamSupport) {}

  // --- Assessment categories ---

  async categories(schoolId: string) {
    const rows = await this.s.prisma.assessmentCategory.findMany({ where: { schoolId }, orderBy: { name: 'asc' } });
    return { items: rows.map((c) => ({ id: c.id, name: c.name, description: c.description, active: c.active })) };
  }

  async createCategory(schoolId: string, actorUserId: string, input: { name: string; description?: string | null }) {
    try {
      await this.s.write(schoolId, async (tx) => {
        const row = await tx.assessmentCategory.create({ data: { schoolId, name: input.name, nameKey: this.s.nameKey(input.name), description: input.description ?? null } });
        await this.s.record(tx, 'EXAM_CONFIGURATION_CHANGED', schoolId, actorUserId, { action: 'category_created', categoryId: row.id, name: row.name });
      });
    } catch (error) {
      throw uniqueViolation(error, 'CATEGORY_EXISTS', 'An assessment category with that name already exists');
    }
    return this.categories(schoolId);
  }

  async updateCategory(schoolId: string, id: string, actorUserId: string, input: { name?: string; description?: string | null; active?: boolean }) {
    try {
      await this.s.write(schoolId, async (tx) => {
        const before = await tx.assessmentCategory.findFirst({ where: { id, schoolId } });
        if (!before) throw notFound('Assessment category');
        await tx.assessmentCategory.update({
          where: { id },
          data: { name: input.name, nameKey: input.name ? this.s.nameKey(input.name) : undefined, description: input.description, active: input.active },
        });
        await this.s.record(tx, 'EXAM_CONFIGURATION_CHANGED', schoolId, actorUserId, {
          action: 'category_updated', categoryId: id, changed: Object.keys(input).filter((k) => (input as Record<string, unknown>)[k] !== undefined),
        });
      });
    } catch (error) {
      throw uniqueViolation(error, 'CATEGORY_EXISTS', 'An assessment category with that name already exists');
    }
    return this.categories(schoolId);
  }

  // --- Grading systems ---

  private async gradingView(client: Tx | typeof this.s.prisma, schoolId: string, id?: string) {
    const systems = await client.gradingSystem.findMany({
      where: { schoolId, ...(id ? { id } : {}) }, orderBy: { name: 'asc' },
      include: { versions: { orderBy: { version: 'desc' }, include: { bands: { orderBy: { minScore: 'asc' } } } }, _count: { select: { examinations: true } } },
    });
    const standard = await this.standardGrades(client, schoolId);
    return systems.map((g) => {
      const shape = (v: (typeof g.versions)[number]) => ({
        id: v.id, version: v.version, note: v.note, createdAt: v.createdAt.toISOString(),
        bands: v.bands.map((b, i) => ({
          label: b.label, description: b.description, minScore: b.minScore.toFixed(2), maxScore: i + 1 < v.bands.length ? 'below ' + v.bands[i + 1].minScore.toFixed(2) : '100.00',
          gradePoints: b.gradePoints?.toFixed(2) ?? null, remark: b.remark,
        })),
      });
      return { id: g.id, name: g.name, description: g.description, active: g.active, standard: g.id === standard, examinationCount: g._count.examinations, current: g.versions[0] ? shape(g.versions[0]) : null, versions: g.versions.map(shape) };
    });
  }

  /** The grades every examination uses unless another is named: the newest active set that has bands. */
  private async standardGrades(client: Tx | typeof this.s.prisma, schoolId: string) {
    const row = await client.gradingSystem.findFirst({ where: { schoolId, active: true, versions: { some: {} } }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true } });
    return row?.id ?? null;
  }

  async gradingSystems(schoolId: string) {
    return { items: await this.gradingView(this.s.prisma, schoolId) };
  }

  async gradingSystem(schoolId: string, id: string) {
    const [one] = await this.gradingView(this.s.prisma, schoolId, id);
    if (!one) throw notFound('Grading system');
    return one;
  }

  private checkBands(bands: BandInput[]) {
    const problems = bandProblems(bands.map((b) => ({ label: b.label, minScore: b.minScore })));
    if (problems.length > 0) throw new BadRequestException({ statusCode: 400, error: 'Bad Request', code: 'INVALID_GRADE_BANDS', message: problems.map((p) => `bands: ${p}`) });
  }

  private async addVersion(tx: Tx, schoolId: string, gradingSystemId: string, actorUserId: string, bands: BandInput[], note: string | null) {
    const latest = await tx.gradingVersion.findFirst({ where: { schoolId, gradingSystemId }, orderBy: { version: 'desc' }, select: { version: true } });
    const version = await tx.gradingVersion.create({ data: { schoolId, gradingSystemId, version: (latest?.version ?? 0) + 1, note, createdByUserId: actorUserId } });
    await tx.gradeBand.createMany({
      data: bands.map((b) => ({ schoolId, versionId: version.id, label: b.label, description: b.description ?? null, minScore: b.minScore, gradePoints: b.gradePoints ?? null, remark: b.remark ?? null })),
    });
    return version;
  }

  async createGradingSystem(schoolId: string, actorUserId: string, input: { name: string; description?: string | null; bands: BandInput[] }) {
    this.checkBands(input.bands);
    let id = '';
    try {
      await this.s.write(schoolId, async (tx) => {
        const row = await tx.gradingSystem.create({ data: { schoolId, name: input.name, nameKey: this.s.nameKey(input.name), description: input.description ?? null } });
        id = row.id;
        await this.addVersion(tx, schoolId, row.id, actorUserId, input.bands, null);
        await this.s.record(tx, 'GRADING_CONFIGURATION_CHANGED', schoolId, actorUserId, { action: 'system_created', gradingSystemId: row.id, name: row.name, bands: input.bands.length, version: 1 });
      });
    } catch (error) {
      throw uniqueViolation(error, 'GRADING_SYSTEM_EXISTS', 'A grading system with that name already exists');
    }
    return this.gradingSystem(schoolId, id);
  }

  async updateGradingSystem(schoolId: string, id: string, actorUserId: string, input: { name?: string; description?: string | null; active?: boolean }) {
    try {
      await this.s.write(schoolId, async (tx) => {
        if (!(await tx.gradingSystem.findFirst({ where: { id, schoolId } }))) throw notFound('Grading system');
        await tx.gradingSystem.update({ where: { id }, data: { name: input.name, nameKey: input.name ? this.s.nameKey(input.name) : undefined, description: input.description, active: input.active } });
        await this.s.record(tx, 'GRADING_CONFIGURATION_CHANGED', schoolId, actorUserId, {
          action: 'system_updated', gradingSystemId: id, changed: Object.keys(input).filter((k) => (input as Record<string, unknown>)[k] !== undefined),
        });
      });
    } catch (error) {
      throw uniqueViolation(error, 'GRADING_SYSTEM_EXISTS', 'A grading system with that name already exists');
    }
    return this.gradingSystem(schoolId, id);
  }

  /** New bands become a new version. Results already calculated keep the version they used. */
  async addGradingVersion(schoolId: string, id: string, actorUserId: string, input: { bands: BandInput[]; note?: string | null }) {
    this.checkBands(input.bands);
    await this.s.write(schoolId, async (tx) => {
      if (!(await tx.gradingSystem.findFirst({ where: { id, schoolId } }))) throw notFound('Grading system');
      const version = await this.addVersion(tx, schoolId, id, actorUserId, input.bands, input.note ?? null);
      await this.s.record(tx, 'GRADING_CONFIGURATION_CHANGED', schoolId, actorUserId, { action: 'version_added', gradingSystemId: id, version: version.version, bands: input.bands.length });
    });
    return this.gradingSystem(schoolId, id);
  }

  // --- Exam types ---

  async types(schoolId: string) {
    const rows = await this.s.prisma.examType.findMany({ where: { schoolId, active: true }, orderBy: { name: 'asc' }, include: { components: { orderBy: { sortOrder: 'asc' } } } });
    return {
      items: rows.map((t) => ({
        id: t.id, name: t.name, absentPolicy: t.absentPolicy,
        components: t.components.map((c) => ({ name: c.name, maxScore: c.maxScore.toFixed(2), weight: c.weight.toFixed(2) })),
      })),
    };
  }

  async saveType(schoolId: string, actorUserId: string, input: ExamTypeInput, id?: string) {
    const total = input.components.reduce((sum, c) => sum.plus(c.weight), new Prisma.Decimal(0));
    if (!total.eq(100)) throw invalid('components', `The weights total ${total.toFixed(2)}; they must total 100`);
    if (new Set(input.components.map((c) => this.s.nameKey(c.name))).size !== input.components.length) throw invalid('components', 'Two parts have the same name');
    try {
      await this.s.write(schoolId, async (tx) => {
        const data = { name: input.name, nameKey: this.s.nameKey(input.name), absentPolicy: input.absentPolicy, active: true };
        let typeId = id;
        if (typeId) {
          if (!(await tx.examType.findFirst({ where: { id: typeId, schoolId, active: true } }))) throw notFound('Exam type');
          await tx.examType.update({ where: { id: typeId }, data });
          await tx.examTypeComponent.deleteMany({ where: { schoolId, examTypeId: typeId } });
        } else {
          // A removed type that examinations still point to gives up its row, and its name, to a new one of that name.
          const removed = await tx.examType.findFirst({ where: { schoolId, nameKey: data.nameKey, active: false } });
          if (removed) await tx.examTypeComponent.deleteMany({ where: { schoolId, examTypeId: removed.id } });
          typeId = removed ? (await tx.examType.update({ where: { id: removed.id }, data })).id : (await tx.examType.create({ data: { schoolId, ...data } })).id;
        }
        await tx.examTypeComponent.createMany({ data: input.components.map((c, i) => ({ schoolId, examTypeId: typeId, name: c.name, maxScore: c.maxScore, weight: c.weight, sortOrder: i + 1 })) });
        await this.s.record(tx, 'EXAM_CONFIGURATION_CHANGED', schoolId, actorUserId, { action: id ? 'type_updated' : 'type_created', examTypeId: typeId, name: input.name });
      });
    } catch (error) {
      throw uniqueViolation(error, 'EXAM_TYPE_EXISTS', 'An exam type with that name already exists');
    }
    return this.types(schoolId);
  }

  /** Examinations already made keep their own parts; a type one of them used is hidden rather than lost. */
  async removeType(schoolId: string, id: string, actorUserId: string) {
    await this.s.write(schoolId, async (tx) => {
      const type = await tx.examType.findFirst({ where: { id, schoolId, active: true }, include: { _count: { select: { examinations: true } } } });
      if (!type) throw notFound('Exam type');
      if (type._count.examinations) await tx.examType.update({ where: { id }, data: { active: false } });
      else await tx.examType.delete({ where: { id } });
      await this.s.record(tx, 'EXAM_CONFIGURATION_CHANGED', schoolId, actorUserId, { action: 'type_removed', examTypeId: id, name: type.name });
    });
    return this.types(schoolId);
  }

  // --- Examinations ---

  async list(schoolId: string, q: { academicYearId?: string; academicPeriodId?: string; status?: 'DRAFT' | 'ACTIVE' | 'CLOSED' }) {
    const rows = await this.s.prisma.examination.findMany({
      where: { schoolId, academicYearId: q.academicYearId, academicPeriodId: q.academicPeriodId, status: q.status },
      orderBy: [{ startsOn: 'desc' }, { name: 'asc' }],
      include: { academicYear: { select: { id: true, name: true } }, academicPeriod: { select: { id: true, name: true } }, gradingSystem: { select: { id: true, name: true } }, _count: { select: { components: true, units: true } } },
    });
    return {
      items: rows.map((e) => ({
        id: e.id, name: e.name, status: e.status, academicYear: e.academicYear, academicPeriod: e.academicPeriod, gradingSystem: e.gradingSystem,
        startsOn: isoDate(e.startsOn), endsOn: isoDate(e.endsOn), componentCount: e._count.components, unitCount: e._count.units,
      })),
    };
  }

  async get(schoolId: string, id: string) {
    const e = await this.s.prisma.examination.findFirst({
      where: { id, schoolId },
      include: {
        academicYear: { select: { id: true, name: true } }, academicPeriod: { select: { id: true, name: true } }, gradingSystem: { select: { id: true, name: true } },
        units: { include: { unit: { select: { id: true, name: true } } } }, subjects: { include: { subject: { select: { id: true, name: true } } } },
        components: { orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }], include: { category: { select: { id: true, name: true } }, subjects: { include: { subject: { select: { id: true, name: true } } } } } },
      },
    });
    if (!e) throw notFound('Examination');
    return {
      id: e.id, name: e.name, description: e.description, status: e.status, academicYear: e.academicYear, academicPeriod: e.academicPeriod, gradingSystem: e.gradingSystem,
      startsOn: isoDate(e.startsOn), endsOn: isoDate(e.endsOn), absentPolicy: e.absentPolicy,
      units: e.units.map((u) => u.unit).sort((a, b) => a.name.localeCompare(b.name)),
      subjects: e.subjects.map((x) => x.subject).sort((a, b) => a.name.localeCompare(b.name)),
      components: e.components.map((c) => ({
        id: c.id, name: c.name, category: c.category, maxScore: c.maxScore.toFixed(2), weight: c.weight.toFixed(2), sortOrder: c.sortOrder,
        subjects: c.subjects.map((x) => x.subject).sort((a, b) => a.name.localeCompare(b.name)),
      })),
      problems: e.status === 'DRAFT' ? await this.structureProblems(this.s.prisma, schoolId, id) : [],
    };
  }

  /** What stops an examination from being activated. Weights must total exactly 100 for every subject in scope. */
  async structureProblems(client: Tx | typeof this.s.prisma, schoolId: string, id: string) {
    const problems: string[] = [];
    const exam = await client.examination.findFirst({ where: { id, schoolId }, include: { units: true, subjects: true, components: { include: { subjects: true } } } });
    if (!exam) return problems;
    if (exam.units.length === 0) problems.push('Choose at least one class or unit');
    const grades = exam.gradingSystemId ?? (await this.standardGrades(client, schoolId));
    if (!grades) problems.push('Set up your grades first');
    else if (!(await this.s.latestVersion(client, schoolId, grades))) problems.push('The grading system has no bands');
    if (exam.components.length === 0) problems.push('Add at least one assessment component');
    let subjectIds = exam.subjects.map((x) => x.subjectId);
    if (subjectIds.length === 0 && exam.units.length > 0) {
      const related = new Set<string>();
      for (const u of exam.units) {
        const r = await this.s.relatedUnits(client, schoolId, u.unitId);
        [...r.up, ...r.down].forEach((x) => related.add(x));
      }
      const rows = await client.subjectOffering.findMany({ where: { schoolId, unitId: { in: [...related] } }, select: { subjectId: true }, distinct: ['subjectId'] });
      subjectIds = rows.map((r) => r.subjectId);
      if (subjectIds.length === 0) problems.push('No subject is offered to these classes');
    }
    const names = new Map((await client.subject.findMany({ where: { schoolId, id: { in: [...subjectIds, ...exam.components.flatMap((c) => c.subjects.map((x) => x.subjectId))] } }, select: { id: true, name: true } })).map((x) => [x.id, x.name]));
    for (const c of exam.components) {
      for (const link of c.subjects) if (!subjectIds.includes(link.subjectId)) problems.push(`${c.name} is limited to ${names.get(link.subjectId) ?? 'a subject'}, which is not in this examination`);
    }
    if (exam.components.length > 0) {
      for (const subjectId of subjectIds) {
        const applicable = exam.components.filter((c) => c.subjects.length === 0 || c.subjects.some((x) => x.subjectId === subjectId));
        const total = applicable.reduce((sum, c) => sum.plus(c.weight), new Prisma.Decimal(0));
        const label = names.get(subjectId) ?? 'A subject';
        if (applicable.length === 0) problems.push(`${label} has no assessment component`);
        else if (!total.eq(100)) problems.push(`${label}: component weights total ${total.toFixed(2)}, they must total 100`);
      }
    }
    return [...new Set(problems)];
  }

  private async checkScope(tx: Tx, schoolId: string, yearId: string, unitIds: string[], subjectIds: string[]) {
    if (new Set(unitIds).size !== unitIds.length) throw invalid('unitIds', 'A class is listed twice');
    if (new Set(subjectIds).size !== subjectIds.length) throw invalid('subjectIds', 'A subject is listed twice');
    if (unitIds.length > 0) {
      const units = await tx.structureUnit.findMany({ where: { schoolId, id: { in: unitIds } } });
      if (units.length !== unitIds.length) throw invalid('unitIds', 'Choose classes and units of this school');
      for (const u of units) {
        if (u.academicYearId && u.academicYearId !== yearId) throw invalid('unitIds', `${u.name} belongs to another academic year`);
        if (u.status !== 'ACTIVE') throw invalid('unitIds', `${u.name} is archived`);
      }
    }
    if (subjectIds.length > 0 && (await tx.subject.count({ where: { schoolId, id: { in: subjectIds }, status: 'ACTIVE' } })) !== subjectIds.length) {
      throw invalid('subjectIds', 'Choose active subjects of this school');
    }
  }

  private async checkGrading(tx: Tx, schoolId: string, id: string | null | undefined) {
    if (!id) return;
    const system = await tx.gradingSystem.findFirst({ where: { id, schoolId } });
    if (!system || !system.active) throw invalid('gradingSystemId', 'Choose one of the school\'s active grading systems');
  }

  async create(schoolId: string, actorUserId: string, input: ExamInput) {
    let id = '';
    try {
      await this.s.write(schoolId, async (tx) => {
        const year = await tx.academicYear.findFirst({ where: { id: input.academicYearId, schoolId } });
        if (!year) throw invalid('academicYearId', 'Choose an academic year of this school');
        if ((FROZEN_YEAR_STATUSES as readonly string[]).includes(year.status)) throw conflict('ACADEMIC_YEAR_LOCKED', `${year.name} is ${year.status.toLowerCase()}`);
        const period = input.academicPeriodId ? await tx.academicPeriod.findFirst({ where: { id: input.academicPeriodId, schoolId, academicYearId: year.id } }) : null;
        if (input.academicPeriodId && !period) throw invalid('academicPeriodId', 'Choose a period of that academic year');
        const startsOn = input.startsOn ? toDate(input.startsOn) : (period?.startDate ?? year.startDate);
        const endsOn = input.endsOn ? toDate(input.endsOn) : (period?.endDate ?? year.endDate);
        if (endsOn < startsOn) throw invalid('endsOn', 'The end date cannot be before the start date');
        if (startsOn < year.startDate || endsOn > year.endDate) throw invalid('startsOn', `The dates must fall within ${year.name}`);
        await this.checkScope(tx, schoolId, year.id, input.unitIds, input.subjectIds);
        await this.checkGrading(tx, schoolId, input.gradingSystemId);
        const type = input.examTypeId ? await tx.examType.findFirst({ where: { id: input.examTypeId, schoolId, active: true }, include: { components: { orderBy: { sortOrder: 'asc' } } } }) : null;
        if (input.examTypeId && !type) throw invalid('examTypeId', 'Choose one of the school\'s exam types');
        const name = input.name ?? `${type!.name}, ${period?.name ?? year.name}`;
        const row = await tx.examination.create({
          data: {
            schoolId, academicYearId: year.id, academicPeriodId: period?.id ?? null, examTypeId: type?.id ?? null, name, nameKey: this.s.nameKey(name), description: input.description ?? null,
            startsOn, endsOn, gradingSystemId: input.gradingSystemId ?? (await this.standardGrades(tx, schoolId)), absentPolicy: input.absentPolicy ?? type?.absentPolicy ?? 'INCOMPLETE', createdByUserId: actorUserId,
          },
        });
        id = row.id;
        await tx.examinationUnit.createMany({ data: input.unitIds.map((unitId) => ({ schoolId, examinationId: row.id, unitId })) });
        await tx.examinationSubject.createMany({ data: input.subjectIds.map((subjectId) => ({ schoolId, examinationId: row.id, subjectId })) });
        let copied = 0;
        if (type && !input.copyComponentsFrom) {
          await tx.examComponent.createMany({ data: type.components.map((c) => ({ schoolId, examinationId: row.id, name: c.name, nameKey: this.s.nameKey(c.name), maxScore: c.maxScore, weight: c.weight, sortOrder: c.sortOrder })) });
          copied = type.components.length;
        } else if (input.copyComponentsFrom) {
          const source = await tx.examComponent.findMany({ where: { schoolId, examinationId: input.copyComponentsFrom }, include: { subjects: true } });
          if (source.length === 0 && !(await tx.examination.findFirst({ where: { id: input.copyComponentsFrom, schoolId } }))) throw invalid('copyComponentsFrom', 'Choose an examination of this school');
          for (const c of source) {
            const made = await tx.examComponent.create({ data: { schoolId, examinationId: row.id, categoryId: c.categoryId, name: c.name, nameKey: c.nameKey, maxScore: c.maxScore, weight: c.weight, sortOrder: c.sortOrder } });
            if (c.subjects.length) await tx.examComponentSubject.createMany({ data: c.subjects.map((x) => ({ schoolId, componentId: made.id, subjectId: x.subjectId })) });
            copied++;
          }
        }
        await this.s.record(tx, 'EXAM_CONFIGURATION_CHANGED', schoolId, actorUserId, {
          action: 'examination_created', examinationId: row.id, name: row.name, academicYear: year.name, units: input.unitIds.length, subjects: input.subjectIds.length, componentsCopied: copied,
        });
      });
    } catch (error) {
      throw uniqueViolation(error, 'EXAM_EXISTS', 'An examination with that name already exists in this academic year');
    }
    return this.get(schoolId, id);
  }

  async update(schoolId: string, id: string, actorUserId: string, input: ExamUpdate) {
    try {
      await this.s.write(schoolId, async (tx) => {
        const exam = await tx.examination.findFirst({ where: { id, schoolId }, include: { academicYear: true } });
        if (!exam) throw notFound('Examination');
        const structural = ['startsOn', 'endsOn', 'gradingSystemId', 'absentPolicy', 'academicPeriodId', 'unitIds', 'subjectIds'].filter((k) => (input as Record<string, unknown>)[k] !== undefined);
        if (exam.status !== 'DRAFT' && structural.length > 0) throw conflict('EXAM_LOCKED', 'Only the name and description of an activated examination can change');
        const data: Prisma.ExaminationUncheckedUpdateInput = { name: input.name, nameKey: input.name ? this.s.nameKey(input.name) : undefined, description: input.description };
        if (exam.status === 'DRAFT') {
          if (input.academicPeriodId !== undefined) {
            if (input.academicPeriodId && !(await tx.academicPeriod.findFirst({ where: { id: input.academicPeriodId, schoolId, academicYearId: exam.academicYearId } }))) throw invalid('academicPeriodId', 'Choose a period of that academic year');
            data.academicPeriodId = input.academicPeriodId;
          }
          const startsOn = input.startsOn ? toDate(input.startsOn) : exam.startsOn;
          const endsOn = input.endsOn ? toDate(input.endsOn) : exam.endsOn;
          if (endsOn < startsOn) throw invalid('endsOn', 'The end date cannot be before the start date');
          if (startsOn < exam.academicYear.startDate || endsOn > exam.academicYear.endDate) throw invalid('startsOn', `The dates must fall within ${exam.academicYear.name}`);
          data.startsOn = startsOn;
          data.endsOn = endsOn;
          if (input.gradingSystemId !== undefined) {
            await this.checkGrading(tx, schoolId, input.gradingSystemId);
            data.gradingSystemId = input.gradingSystemId;
          }
          if (input.absentPolicy) data.absentPolicy = input.absentPolicy;
          await this.checkScope(tx, schoolId, exam.academicYearId, input.unitIds ?? [], input.subjectIds ?? []);
          if (input.unitIds) {
            await tx.examinationUnit.deleteMany({ where: { examinationId: id } });
            await tx.examinationUnit.createMany({ data: input.unitIds.map((unitId) => ({ schoolId, examinationId: id, unitId })) });
          }
          if (input.subjectIds) {
            await tx.examinationSubject.deleteMany({ where: { examinationId: id } });
            await tx.examinationSubject.createMany({ data: input.subjectIds.map((subjectId) => ({ schoolId, examinationId: id, subjectId })) });
          }
        }
        await tx.examination.update({ where: { id }, data });
        await this.s.record(tx, 'EXAM_CONFIGURATION_CHANGED', schoolId, actorUserId, {
          action: 'examination_updated', examinationId: id, changed: Object.keys(input).filter((k) => (input as Record<string, unknown>)[k] !== undefined),
        });
      });
    } catch (error) {
      throw uniqueViolation(error, 'EXAM_EXISTS', 'An examination with that name already exists in this academic year');
    }
    return this.get(schoolId, id);
  }

  async remove(schoolId: string, id: string, actorUserId: string) {
    await this.s.write(schoolId, async (tx) => {
      const exam = await tx.examination.findFirst({ where: { id, schoolId } });
      if (!exam) throw notFound('Examination');
      if (exam.status !== 'DRAFT') throw conflict('EXAM_IN_USE', 'Only a draft examination can be deleted. Close an examination to keep its history.');
      await tx.examComponent.deleteMany({ where: { examinationId: id } });
      await tx.examination.delete({ where: { id } });
      await this.s.record(tx, 'EXAM_CONFIGURATION_CHANGED', schoolId, actorUserId, { action: 'examination_deleted', examinationId: id, name: exam.name });
    });
    return { removed: true };
  }

  async setStatus(schoolId: string, id: string, actorUserId: string, to: 'ACTIVE' | 'CLOSED') {
    await this.s.write(schoolId, async (tx) => {
      const exam = await tx.examination.findFirst({ where: { id, schoolId }, include: { academicYear: true } });
      if (!exam) throw notFound('Examination');
      if (to === 'ACTIVE') {
        if (exam.status === 'ACTIVE') throw conflict('EXAM_ALREADY_ACTIVE', 'This examination is already active');
        if ((FROZEN_YEAR_STATUSES as readonly string[]).includes(exam.academicYear.status)) throw conflict('ACADEMIC_YEAR_LOCKED', `${exam.academicYear.name} is ${exam.academicYear.status.toLowerCase()}`);
        if (exam.status === 'DRAFT') {
          // Made before the school had grades: it takes them now.
          if (!exam.gradingSystemId) await tx.examination.update({ where: { id }, data: { gradingSystemId: await this.standardGrades(tx, schoolId) } });
          const problems = await this.structureProblems(tx, schoolId, id);
          if (problems.length > 0) throw new BadRequestException({ statusCode: 400, error: 'Bad Request', code: 'EXAM_STRUCTURE_INVALID', message: problems.map((p) => `examination: ${p}`), problems });
        }
        await tx.examination.update({ where: { id }, data: { status: 'ACTIVE', activatedAt: exam.activatedAt ?? new Date(), closedAt: null } });
      } else {
        if (exam.status !== 'ACTIVE') throw conflict('EXAM_NOT_ACTIVE', 'Only an active examination can be closed');
        await tx.examination.update({ where: { id }, data: { status: 'CLOSED', closedAt: new Date() } });
      }
      await this.s.record(tx, 'EXAM_CONFIGURATION_CHANGED', schoolId, actorUserId, { action: to === 'ACTIVE' ? (exam.status === 'DRAFT' ? 'examination_activated' : 'examination_reopened') : 'examination_closed', examinationId: id });
    });
    return this.get(schoolId, id);
  }

  // --- Components ---

  private async draftExam(tx: Tx, schoolId: string, id: string) {
    const exam = await tx.examination.findFirst({ where: { id, schoolId } });
    if (!exam) throw notFound('Examination');
    if (exam.status !== 'DRAFT') throw conflict('EXAM_LOCKED', 'The structure of an activated examination cannot change');
    return exam;
  }

  private async checkComponent(tx: Tx, schoolId: string, input: { categoryId?: string | null; subjectIds?: string[] }) {
    if (input.categoryId) {
      const category = await tx.assessmentCategory.findFirst({ where: { id: input.categoryId, schoolId } });
      if (!category || !category.active) throw invalid('categoryId', 'Choose one of the school\'s active assessment categories');
    }
    if (input.subjectIds?.length) {
      if (new Set(input.subjectIds).size !== input.subjectIds.length) throw invalid('subjectIds', 'A subject is listed twice');
      if ((await tx.subject.count({ where: { schoolId, id: { in: input.subjectIds } } })) !== input.subjectIds.length) throw invalid('subjectIds', 'Choose subjects of this school');
    }
  }

  private async checkUnrestrictedTotal(tx: Tx, examId: string) {
    const rows = await tx.examComponent.findMany({ where: { examinationId: examId, subjects: { none: {} } }, select: { weight: true } });
    const total = rows.reduce((sum, c) => sum.plus(c.weight), new Prisma.Decimal(0));
    if (total.gt(100)) throw invalid('weight', `The weights of components that apply to every subject total ${total.toFixed(2)}; they cannot exceed 100`);
  }

  async addComponent(schoolId: string, id: string, actorUserId: string, input: ComponentInput) {
    try {
      await this.s.write(schoolId, async (tx) => {
        await this.draftExam(tx, schoolId, id);
        await this.checkComponent(tx, schoolId, input);
        const count = await tx.examComponent.count({ where: { examinationId: id } });
        const row = await tx.examComponent.create({
          data: { schoolId, examinationId: id, categoryId: input.categoryId ?? null, name: input.name, nameKey: this.s.nameKey(input.name), maxScore: input.maxScore, weight: input.weight, sortOrder: input.sortOrder ?? count + 1 },
        });
        if (input.subjectIds.length) await tx.examComponentSubject.createMany({ data: input.subjectIds.map((subjectId) => ({ schoolId, componentId: row.id, subjectId })) });
        await this.checkUnrestrictedTotal(tx, id);
        await this.s.record(tx, 'EXAM_CONFIGURATION_CHANGED', schoolId, actorUserId, { action: 'component_added', examinationId: id, componentId: row.id, name: row.name, maxScore: input.maxScore, weight: input.weight });
      });
    } catch (error) {
      throw uniqueViolation(error, 'COMPONENT_EXISTS', 'A component with that name already exists in this examination');
    }
    return this.get(schoolId, id);
  }

  async updateComponent(schoolId: string, id: string, componentId: string, actorUserId: string, input: Partial<ComponentInput>) {
    try {
      await this.s.write(schoolId, async (tx) => {
        await this.draftExam(tx, schoolId, id);
        if (!(await tx.examComponent.findFirst({ where: { id: componentId, schoolId, examinationId: id } }))) throw notFound('Component');
        await this.checkComponent(tx, schoolId, input);
        await tx.examComponent.update({
          where: { id: componentId },
          data: { name: input.name, nameKey: input.name ? this.s.nameKey(input.name) : undefined, categoryId: input.categoryId, maxScore: input.maxScore, weight: input.weight, sortOrder: input.sortOrder },
        });
        if (input.subjectIds) {
          await tx.examComponentSubject.deleteMany({ where: { componentId } });
          if (input.subjectIds.length) await tx.examComponentSubject.createMany({ data: input.subjectIds.map((subjectId) => ({ schoolId, componentId, subjectId })) });
        }
        await this.checkUnrestrictedTotal(tx, id);
        await this.s.record(tx, 'EXAM_CONFIGURATION_CHANGED', schoolId, actorUserId, {
          action: 'component_updated', examinationId: id, componentId, changed: Object.keys(input).filter((k) => (input as Record<string, unknown>)[k] !== undefined),
        });
      });
    } catch (error) {
      throw uniqueViolation(error, 'COMPONENT_EXISTS', 'A component with that name already exists in this examination');
    }
    return this.get(schoolId, id);
  }

  async removeComponent(schoolId: string, id: string, componentId: string, actorUserId: string) {
    await this.s.write(schoolId, async (tx) => {
      await this.draftExam(tx, schoolId, id);
      const row = await tx.examComponent.findFirst({ where: { id: componentId, schoolId, examinationId: id } });
      if (!row) throw notFound('Component');
      await tx.examComponent.delete({ where: { id: componentId } });
      await this.s.record(tx, 'EXAM_CONFIGURATION_CHANGED', schoolId, actorUserId, { action: 'component_removed', examinationId: id, componentId, name: row.name });
    });
    return this.get(schoolId, id);
  }
}
